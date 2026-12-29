from uuid import uuid4

import psycopg
import pytest
from psycopg.types.json import Jsonb

from app import transcription_checkpoints
from app.errors import StaleAttempt
from app.providers.transcription import WhisperWindowResult, Word
from app.queue import claim_job
from app.transcription_checkpoints import (
    TranscriptionCheckpoints,
    delete_source_checkpoints,
    reap_expired_transcription_checkpoints,
)
from tests.conftest import new_conn
from tests.pipeline_fakes import claimed_job

FIRST = (0, 0, 2_880_000)
SECOND = (1, 2_880_000, 5_760_000)
SILENCE = WhisperWindowResult((), "", None)
SPEECH = WhisperWindowResult((Word("halo", 180.4, 180.8),), "halo", "id")


@pytest.fixture
def source(conn):
    owner = conn.execute("insert into auth.users (email) values ('checkpoint@test.id') returning id").fetchone()[0]
    conn.execute("insert into profiles (user_id) values (%s)", (owner,))
    source_id = conn.execute("""insert into sources (kind, external_id, is_public, url_original, status, duration_sec)
        values ('youtube', 'checkpoint', true, 'https://youtu.be/checkpoint', 'ready', 425) returning id""").fetchone()[0]
    conn.commit()
    return str(owner), str(source_id)


def claim(conn, source):
    owner, source_id = source
    project_id = str(conn.execute("""insert into projects (user_id, source_id, title)
        values (%s, %s, 'Checkpoint test') returning id""", source).fetchone()[0])
    conn.commit()
    return claimed_job(conn, "transcribe", {"source_id": source_id, "project_id": project_id},
                       project_id=project_id, user_id=owner)


def open_run(conn, job, *, audio_digest="a" * 64, profile_key="b" * 64,
             primary_artifact_id="base-revision", fallback_artifact_id="tiny-revision"):
    return TranscriptionCheckpoints.open(
        conn, job, job.payload["source_id"], audio_digest, 425, profile_key,
        primary_artifact_id=primary_artifact_id, fallback_artifact_id=fallback_artifact_id,
    )


def test_completed_silence_survives_manual_retry_once(conn, source):
    initial = claim(conn, source)
    checkpoints = open_run(conn, initial)
    checkpoints.save(*FIRST, SILENCE)
    checkpoints.save(*FIRST, SILENCE)
    assert conn.execute("select count(*) from transcription_checkpoint_windows").fetchone() == (1,)
    assert conn.execute("select progress from jobs where id=%s", (initial.id,)).fetchone() == (52,)
    conn.execute("update jobs set status='dead', locked_by=null, locked_at=null where id=%s", (initial.id,))
    replacement = conn.execute("""insert into jobs (type, payload, user_id, project_id, retry_of)
        values ('transcribe', %s, %s, %s, %s) returning id""",
        (Jsonb(initial.payload), initial.user_id, initial.project_id, initial.id)).fetchone()[0]
    conn.commit()

    retry = claim_job(conn, "replacement", ("transcribe",))
    assert retry.id == str(replacement)
    assert open_run(conn, retry).restore(*FIRST) == SILENCE
    assert conn.execute("select progress from jobs where id=%s", (retry.id,)).fetchone() == (52,)


def test_checkpoints_are_scoped_to_project_audio_and_profile(conn, source):
    first = claim(conn, source)
    open_run(conn, first).save(*FIRST, SILENCE)

    assert open_run(conn, claim(conn, source)).restore(*FIRST) is None
    assert open_run(conn, first, audio_digest="c" * 64).restore(*FIRST) is None
    assert open_run(conn, first, profile_key="d" * 64).restore(*FIRST) is None
    assert open_run(conn, first).restore(*FIRST) == SILENCE


@pytest.mark.parametrize("fallback", [False, True])
def test_only_the_active_model_artifact_controls_artifact_compatibility(conn, source, fallback):
    job = claim(conn, source)
    active_artifact, inactive_artifact = ("fallback", "primary") if fallback else ("primary", "fallback")
    checkpoints = open_run(conn, job)
    if fallback:
        checkpoints.select_fallback("tiny-revision")
    checkpoints.save(*FIRST, SILENCE)

    assert open_run(conn, job, **{f"{inactive_artifact}_artifact_id": "unavailable"}).restore(*FIRST) == SILENCE
    replacement = open_run(conn, job, **{f"{active_artifact}_artifact_id": "new-revision"})
    assert replacement.run_id != checkpoints.run_id
    assert replacement.active_profile == "primary"
    assert replacement.restore(*FIRST) is None


@pytest.mark.parametrize("body", [
    {"words": [{"text": "halo", "start": "180.4", "end": 181}], "text": "halo", "language": "id"},
    {"words": [{"text": "halo", "start": 179.3, "end": 179.9}], "text": "halo", "language": "id"},
    {"words": [], "text": "invented speech", "language": None},
])
def test_invalid_checkpoint_is_recomputed_and_replaced(conn, source, body):
    job = claim(conn, source)
    checkpoints = open_run(conn, job)
    checkpoints.save(*SECOND, SPEECH)
    conn.execute("update transcription_checkpoint_windows set result=%s", (Jsonb(body),))
    conn.commit()

    checkpoints = open_run(conn, job)
    assert checkpoints.restore(*SECOND) is None
    checkpoints.save(*SECOND, SPEECH)
    assert open_run(conn, job).restore(*SECOND) == SPEECH
    assert conn.execute("select count(*) from transcription_checkpoint_windows").fetchone() == (1,)


def test_fallback_selection_survives_before_its_first_window(conn, source):
    job = claim(conn, source)
    primary = open_run(conn, job)
    primary.save(*FIRST, SILENCE)
    primary.select_fallback("tiny-revision")

    resumed = open_run(conn, job)
    assert resumed.active_profile == "fallback"
    assert resumed.restore(*FIRST) is None
    assert conn.execute("select progress from jobs where id=%s", (job.id,)).fetchone() == (30,)
    resumed.save(*FIRST, SILENCE)
    assert open_run(conn, job).restore(*FIRST) == SILENCE
    resumed.close()
    assert open_run(conn, job).active_profile == "primary"


def test_worker_without_current_project_claim_cannot_save(conn, source):
    job = claim(conn, source)
    checkpoints = open_run(conn, job)
    with new_conn() as other:
        other.execute("update jobs set locked_by='new-owner' where id=%s", (job.id,))
    with pytest.raises(StaleAttempt):
        checkpoints.save(*FIRST, SILENCE)

    assert conn.execute("select count(*) from transcription_checkpoint_windows").fetchone() == (0,)


def test_window_rolls_back_when_its_progress_cannot_commit(conn, source, monkeypatch):
    job = claim(conn, source)
    checkpoints = open_run(conn, job)

    def reject_progress(*args):
        raise psycopg.OperationalError("simulated progress write failure")

    monkeypatch.setattr(transcription_checkpoints, "pipeline_progress", reject_progress)
    with pytest.raises(psycopg.OperationalError, match="progress write failure"):
        checkpoints.save(*FIRST, SILENCE)

    with new_conn() as other:
        assert other.execute("select count(*) from transcription_checkpoint_windows").fetchone() == (0,)
        assert other.execute("select progress from jobs where id=%s", (job.id,)).fetchone() == (0,)


def test_expiry_preserves_queued_retry_and_cascades_windows(conn, source):
    old, queued, recent = (claim(conn, source) for _ in range(3))
    for job in (old, queued, recent):
        open_run(conn, job).save(*FIRST, SILENCE)
    conn.execute("""update transcription_checkpoint_runs set touched_at=now()-interval '8 days'
        where project_id in (%s, %s)""", (old.project_id, queued.project_id))
    conn.execute("update jobs set status='dead' where id=%s", (old.id,))
    conn.execute("update jobs set status='queued' where id=%s", (queued.id,))
    conn.execute("update jobs set status='done' where id=%s", (recent.id,))
    conn.commit()

    assert reap_expired_transcription_checkpoints(conn, limit=1) == 1
    assert {str(row[0]) for row in conn.execute("select project_id from transcription_checkpoint_runs")} == {
        queued.project_id, recent.project_id,
    }
    assert conn.execute("select count(*) from transcription_checkpoint_windows").fetchone() == (2,)
    delete_source_checkpoints(conn, recent.project_id, source[1])
    conn.commit()
    conn.execute("delete from projects where id=%s", (queued.project_id,))
    assert conn.execute("select count(*) from transcription_checkpoint_windows").fetchone() == (0,)


def test_window_tables_are_private(conn):
    from psycopg import sql

    role = f"checkpoint_guest_{uuid4().hex[:8]}"
    conn.execute(sql.SQL("create role {}").format(sql.Identifier(role)))
    for name in ("transcription_checkpoint_runs", "transcription_checkpoint_windows"):
        assert conn.execute("""select relrowsecurity, relforcerowsecurity from pg_class
            where oid=%s::regclass""", (name,)).fetchone() == (True, True)
        assert not conn.execute("select has_table_privilege(%s, %s, 'SELECT')",
                                (role, name)).fetchone()[0]
    conn.rollback()


def test_project_relinked_during_inference_cannot_keep_old_checkpoint(conn, source):
    from app.errors import JobError

    job = claim(conn, source)
    checkpoints = open_run(conn, job)
    with new_conn() as other:
        new_source = other.execute("""insert into sources
            (kind, external_id, is_public, url_original, status, duration_sec)
            values ('youtube', 'replacement-source', true, 'https://youtu.be/replaced', 'ready', 425)
            returning id""").fetchone()[0]
        other.execute("update projects set source_id=%s where id=%s", (new_source, job.project_id))
    with pytest.raises(JobError) as error:
        checkpoints.save(*FIRST, SILENCE)
    assert error.value.reason == "PROJECT_MISMATCH"
    assert conn.execute("select count(*) from transcription_checkpoint_windows").fetchone() == (0,)
