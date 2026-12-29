from __future__ import annotations

from dataclasses import asdict, dataclass
from uuid import UUID

from psycopg import Connection
from psycopg.types.json import Jsonb

from app.errors import StaleAttempt
from app.job_execution import lock_project_attempt, pipeline_progress
from app.providers.local_transcription import OVERLAP_SECONDS, SAMPLE_RATE
from app.providers.transcription import WhisperWindowResult, Word
from app.queue import Job


def _decode_result(value: object, start_sample: int, end_sample: int, duration_sec: int) -> WhisperWindowResult | None:
    if not isinstance(value, dict):
        return None
    raw_words, text, language = value.get("words"), value.get("text"), value.get("language")
    if (not isinstance(raw_words, (list, tuple)) or not isinstance(text, str)
            or (language is not None and not isinstance(language, str))
            or bool(raw_words) != bool(text.strip())):
        return None
    start, end = start_sample / SAMPLE_RATE, end_sample / SAMPLE_RATE
    previous_start = max(0.0, start - OVERLAP_SECONDS)
    latest_end = min(end + OVERLAP_SECONDS, duration_sec + 1)
    words = []
    for raw in raw_words:
        if not isinstance(raw, dict):
            return None
        word, word_start, word_end = raw.get("text"), raw.get("start"), raw.get("end")
        if (not isinstance(word, str) or not word.strip() or type(word_start) not in (int, float)
                or type(word_end) not in (int, float) or not previous_start <= word_start < word_end <= latest_end
                or not start <= (word_start + word_end) / 2 < end):
            return None
        words.append(Word(word, word_start, word_end))
        previous_start = word_start
    return WhisperWindowResult(tuple(words), text, language)


@dataclass
class TranscriptionCheckpoints:
    conn: Connection
    job: Job
    source_id: str
    duration_sec: int
    run_id: UUID
    active_profile: str
    _windows: dict[int, tuple[int, int, object]]
    _covered_until: int = 0

    @classmethod
    def open(cls, conn: Connection, job: Job, source_id: str, audio_digest: str,
             duration_sec: int, profile_key: str, *, primary_artifact_id: str,
             fallback_artifact_id: str | None) -> TranscriptionCheckpoints:
        try:
            lock_project_attempt(conn, job, source_id=source_id)
            scope = (job.project_id, source_id, audio_digest, duration_sec, profile_key)
            row = conn.execute("""select id, active_profile, artifact_id from transcription_checkpoint_runs
                where project_id=%s and source_id=%s and audio_digest=%s and duration_sec=%s and profile_key=%s""",
                scope).fetchone()
            if row:
                run_id, active, artifact_id = row
                expected_artifact = fallback_artifact_id if active == "fallback" else primary_artifact_id
                if artifact_id != expected_artifact:
                    conn.execute("delete from transcription_checkpoint_runs where id=%s", (run_id,))
                    row = None
            if row:
                conn.execute("update transcription_checkpoint_runs set touched_at=clock_timestamp() where id=%s",
                             (run_id,))
            else:
                run_id, active = conn.execute("""insert into transcription_checkpoint_runs
                    (project_id, source_id, audio_digest, duration_sec, profile_key, artifact_id)
                    values (%s, %s, %s, %s, %s, %s) returning id, active_profile""",
                    (*scope, primary_artifact_id)).fetchone()
            rows = conn.execute("""select ordinal, start_sample, end_sample, result
                from transcription_checkpoint_windows where run_id=%s and profile=%s""",
                (run_id, active)).fetchall()
            conn.commit()
        except BaseException:
            conn.rollback()
            raise
        return cls(conn, job, source_id, duration_sec, run_id, active,
                   {ordinal: (start, end, result) for ordinal, start, end, result in rows})

    def _fence(self) -> None:
        lock_project_attempt(self.conn, self.job, source_id=self.source_id)
        touched = self.conn.execute("""update transcription_checkpoint_runs set touched_at=clock_timestamp()
            where id=%s and active_profile=%s returning id""", (self.run_id, self.active_profile)).fetchone()
        if not touched:
            raise StaleAttempt("The transcription checkpoint run changed.")

    def _advance(self, start_sample: int, end_sample: int) -> None:
        covered = self._covered_until
        if start_sample <= covered:
            covered = max(covered, end_sample)
        total_samples = self.duration_sec * SAMPLE_RATE
        progress = 30 + 54 * min(covered, total_samples) // total_samples
        pipeline_progress(self.conn, self.job, progress)
        self._covered_until = covered

    def restore(self, ordinal: int, start_sample: int, end_sample: int) -> WhisperWindowResult | None:
        row = self._windows.get(ordinal)
        if row is None or row[:2] != (start_sample, end_sample):
            return None
        result = _decode_result(row[2], start_sample, end_sample, self.duration_sec)
        if result is not None:
            try:
                self._fence()
                self._advance(start_sample, end_sample)
            except BaseException:
                self.conn.rollback()
                raise
        return result

    def save(self, ordinal: int, start_sample: int, end_sample: int, result: WhisperWindowResult) -> None:
        body = asdict(result)
        if _decode_result(body, start_sample, end_sample, self.duration_sec) is None:
            raise ValueError("Local Whisper produced an invalid transcription window.")
        try:
            self._fence()
            self.conn.execute("""insert into transcription_checkpoint_windows
                (run_id, profile, ordinal, start_sample, end_sample, result) values (%s, %s, %s, %s, %s, %s)
                on conflict (run_id, profile, ordinal) do update
                set start_sample=excluded.start_sample, end_sample=excluded.end_sample, result=excluded.result""",
                (self.run_id, self.active_profile, ordinal, start_sample, end_sample, Jsonb(body)))
            self._advance(start_sample, end_sample)
        except BaseException:
            self.conn.rollback()
            raise
        self._windows[ordinal] = start_sample, end_sample, body

    def select_fallback(self, artifact_id: str) -> None:
        try:
            self._fence()
            self.conn.execute("""update transcription_checkpoint_runs set active_profile='fallback', artifact_id=%s
                where id=%s""", (artifact_id, self.run_id))
            pipeline_progress(self.conn, self.job, 30)
        except BaseException:
            self.conn.rollback()
            raise
        self.active_profile = "fallback"
        self._covered_until = 0
        self._windows.clear()

    def close(self) -> None:
        try:
            self._fence()
            self.conn.execute("delete from transcription_checkpoint_runs where id=%s", (self.run_id,))
            self.conn.commit()
        except BaseException:
            self.conn.rollback()
            raise


def delete_source_checkpoints(conn: Connection, project_id: str, source_id: str) -> None:
    conn.execute("delete from transcription_checkpoint_runs where project_id=%s and source_id=%s",
                 (project_id, source_id))


_ABANDONED_RUN = """r.touched_at <= clock_timestamp() - interval '7 days'
    and not exists (select 1 from jobs j where j.project_id=r.project_id and j.type='transcribe'
        and j.payload->>'source_id'=r.source_id::text and j.status in ('queued','running'))"""


def reap_expired_transcription_checkpoints(conn: Connection, *, limit: int = 100) -> int:
    try:
        rows = conn.execute(f"""select r.id from transcription_checkpoint_runs r
            join projects p on p.id=r.project_id where {_ABANDONED_RUN}
            order by r.touched_at, r.id limit %s for update of p skip locked""", (limit,)).fetchall()
        removed = conn.execute(f"""delete from transcription_checkpoint_runs r
            where r.id=any(%s::uuid[]) and {_ABANDONED_RUN}""", ([row[0] for row in rows],)).rowcount
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
    return removed
