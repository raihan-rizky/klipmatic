import json
from dataclasses import replace
from hashlib import sha256
from types import SimpleNamespace
from unittest.mock import MagicMock

import numpy as np
import psycopg
import pytest
from psycopg.types.json import Jsonb

from app.errors import JobDeferred, JobError, StaleAttempt
from app.handlers.transcribe import handle_transcribe
from app.providers.transcription import TranscriptResult, Word
from app.queue import Job, claim_job
from app.reaper import reap_stale_jobs
from app.transcripts import serialize_transcript
from tests.conftest import new_conn
from tests.pipeline_fakes import claimed_job

RESULT = TranscriptResult(
    language="id",
    text="halo semuanya selamat datang",
    words=[
        Word("halo", 0.0, 0.4),
        Word("semuanya", 0.4, 1.0),
        Word("selamat", 1.0, 1.5),
        Word("datang", 1.5, 2.0),
    ],
    provider="deepinfra",
    model="whisper-large-v3-turbo",
    cost_usd=0.012,
)
AUDIO = b"saved audio fixture"


def _user(conn, email: str = "t@test.id") -> str:
    uid = conn.execute(
        "insert into auth.users (email) values (%s) returning id", (email,)
    ).fetchone()[0]
    conn.execute("insert into profiles (user_id) values (%s)", (uid,))
    conn.commit()
    return str(uid)


def _ready_source(conn, external_id: str = "dQw4w9WgXcQ", *, duration_sec: int = 3600) -> str:
    sid = conn.execute(
        """
        insert into sources (kind, external_id, is_public, url_original, status,
                             duration_sec, audio_r2_key, audio_sha256)
        values ('youtube', %s, true, 'https://youtu.be/x', 'ready', %s,
                'audio/abc.opus', %s)
        returning id
        """,
        (external_id, duration_sec, sha256(AUDIO).hexdigest()),
    ).fetchone()[0]
    conn.commit()
    return str(sid)


def _project(conn, user_id: str, source_id: str) -> str:
    pid = conn.execute(
        "insert into projects (user_id, source_id, title) values (%s, %s, 'p') returning id",
        (user_id, source_id),
    ).fetchone()[0]
    conn.commit()
    return str(pid)


def _job(conn, source_id: str, project_id: str, user_id: str) -> Job:
    """Job sungguhan: handler memanggil heartbeat() yang menulis ke jobs.id
    bertipe uuid, jadi id rekaan ditolak database."""
    payload = {"source_id": source_id, "project_id": project_id}
    return claimed_job(conn, 'transcribe', payload, user_id=user_id, project_id=project_id)


@pytest.mark.parametrize(("duration_sec", "expected_budget"), [(30, 1800), (3010, 9330), (14401, 43500)])
def test_transcription_claim_budget_accounts_for_source_duration(conn, duration_sec, expected_budget):
    user_id = _user(conn)
    source_id = _ready_source(conn)
    project_id = _project(conn, user_id, source_id)
    conn.execute("update sources set duration_sec=%s where id=%s", (duration_sec, source_id))
    conn.commit()

    job = _job(conn, source_id, project_id, user_id)

    assert job.timeout_seconds == expected_budget
    assert 0 < job.remaining_seconds <= expected_budget


@pytest.fixture
def deps(tmp_path, monkeypatch):
    monkeypatch.setenv("TRANSCRIBE_CACHE_MODEL", "whisper-large-v3-turbo")
    storage = MagicMock()
    objects = {"transcripts/c.json": serialize_transcript(RESULT)}

    def get_bytes(key):
        if key not in objects:
            raise FileNotFoundError(key)
        return objects[key]

    storage.get_bytes.side_effect = get_bytes
    storage.put_bytes.side_effect = lambda key, data, content_type: objects.update({key: data})
    storage.download_to.side_effect = lambda key, dest: dest.write_bytes(AUDIO)
    return {
        "storage": storage,
        "transcribe_fn": lambda audio, dur: RESULT,
        "workdir": tmp_path,
    }


def test_menyimpan_transkrip_dan_mencatat_biaya(conn, deps):
    u = _user(conn)
    s = _ready_source(conn)
    p = _project(conn, u, s)

    handle_transcribe(conn, _job(conn, s, p, u), **deps)

    row = conn.execute(
        "select provider, model, language, r2_key, word_count, cost_usd "
        "from transcripts where source_id = %s",
        (s,),
    ).fetchone()
    assert row[0] == "deepinfra"
    assert row[1] == "whisper-large-v3-turbo"
    assert row[2] == "id"
    assert row[3].startswith(f"transcripts/{s}/whisper-large-v3-turbo/")
    assert len(row[3].rsplit('/', 1)[1].removesuffix('.json')) == 64
    assert row[4] == 4
    assert float(row[5]) == pytest.approx(0.012)


def test_json_yang_diunggah_memuat_word_timestamp(conn, deps):
    u = _user(conn)
    s = _ready_source(conn)
    p = _project(conn, u, s)
    handle_transcribe(conn, _job(conn, s, p, u), **deps)

    put = deps["storage"].put_bytes.call_args
    body = json.loads(put.args[1].decode("utf-8"))
    assert body["language"] == "id"
    assert len(body["words"]) == 4
    assert body["words"][0] == {"text": "halo", "start": 0.0, "end": 0.4}


def test_transkrip_yang_sudah_ada_tidak_dipanggil_ulang(conn, deps):
    u = _user(conn)
    s = _ready_source(conn)
    p = _project(conn, u, s)
    handle_transcribe(conn, _job(conn, s, p, u), **deps)

    calls = []
    deps["transcribe_fn"] = lambda audio, dur: calls.append(1) or RESULT
    handle_transcribe(conn, _job(conn, s, p, u), **deps)

    assert calls == []
    assert (
        conn.execute(
            "select count(*) from transcripts where source_id = %s", (s,)
        ).fetchone()[0]
        == 1
    )


@pytest.mark.parametrize("cached", [
    b"invalid JSON",
    b'{"words":[{"text":"halo","start":0,"end":3602}]}',
    b'{"local_fallback":true,"words":[{"text":"halo","start":3599.9,"end":3600.4}]}',
])
def test_invalid_saved_transcript_reuses_audio(conn, deps, cached):
    u, s = _user(conn), _ready_source(conn)
    deps['storage'].put_bytes('transcripts/c.json', cached, 'application/json')
    conn.execute("""insert into transcripts (source_id, provider, model, language, r2_key, word_count)
        values (%s, 'local_whisper', 'whisper-large-v3-turbo', 'id', 'transcripts/c.json', 1)""", (s,))
    conn.commit()
    job = _job(conn, s, _project(conn, u, s), u)

    handle_transcribe(conn, job, **deps)

    deps['storage'].download_to.assert_called_once()
    key = conn.execute('select r2_key from transcripts where source_id=%s', (s,)).fetchone()[0]
    assert key != 'transcripts/c.json'
    assert conn.execute('select count(*) from jobs where continuation_of=%s', (job.id,)).fetchone()[0] == 1


@pytest.mark.parametrize('legacy_audio', [False, True])
def test_fallback_publishes_actual_model_and_reuses_saved_transcript(conn, deps, monkeypatch, legacy_audio):
    calls = []

    def local(audio, duration, *, env, fallback=False):
        calls.append((audio, audio.read_bytes(), fallback))
        if not fallback:
            raise RuntimeError('primary model allocation failed')
        return replace(RESULT, provider='local_whisper', model='tiny', local_fallback=True, cost_usd=0)

    monkeypatch.delenv('TRANSCRIBE_PROVIDERS', raising=False)
    monkeypatch.setenv('LOCAL_WHISPER_MODEL', 'small')
    monkeypatch.setattr('app.providers.local_transcription.transcribe_local', local)
    deps.pop('transcribe_fn')
    u, s = _user(conn), _ready_source(conn, duration_sec=180)
    if legacy_audio:
        conn.execute('update sources set audio_sha256=null where id=%s', (s,))
        conn.commit()
    initial = _job(conn, s, _project(conn, u, s), u)
    retry = _job(conn, s, _project(conn, u, s), u)

    handle_transcribe(conn, initial, **deps)
    handle_transcribe(conn, retry, **deps)

    assert calls == [(deps['workdir'] / 'audio.opus', AUDIO, fallback) for fallback in (False, True)]
    deps['storage'].download_to.assert_called_once()
    deps['storage'].put_bytes.assert_called_once()
    key, contents, _ = deps['storage'].put_bytes.call_args.args
    body = json.loads(contents)
    assert (body['model'], body['local_fallback']) == ('tiny', True)
    assert conn.execute('select model,r2_key from transcripts where source_id=%s', (s,)).fetchone() == (
        'whisper-large-v3-turbo', key,
    )
    for job in (initial, retry):
        assert conn.execute('select count(*) from jobs where continuation_of=%s', (job.id,)).fetchone()[0] == 1


def test_corrupt_audio_never_reaches_transcription(conn, deps):
    u, s = _user(conn), _ready_source(conn)
    deps['storage'].download_to.side_effect = lambda key, dest: dest.write_bytes(b'truncated audio')
    deps['transcribe_fn'] = lambda *_: pytest.fail('corrupt audio reached the transcriber')
    job = _job(conn, s, _project(conn, u, s), u)

    with pytest.raises(JobError, match='Stored audio failed validation') as error:
        handle_transcribe(conn, job, **deps)

    assert error.value.code == 'TRANSCRIBE_FAILED'
    deps['storage'].put_bytes.assert_not_called()
    assert conn.execute('select audio_r2_key from sources where id=%s', (s,)).fetchone()[0] == 'audio/abc.opus'


def test_exhausted_local_fallback_preserves_audio_without_continuation(conn, deps, monkeypatch):
    calls = []

    def silence(audio, duration, *, env, fallback=False):
        calls.append(fallback)
        return TranscriptResult('id', '', [], 'local_whisper', 'tiny' if fallback else 'small', 0)

    monkeypatch.delenv('TRANSCRIBE_PROVIDERS', raising=False)
    monkeypatch.setenv('LOCAL_WHISPER_MODEL', 'small')
    monkeypatch.setattr('app.providers.local_transcription.transcribe_local', silence)
    deps.pop('transcribe_fn')
    u, s = _user(conn), _ready_source(conn, duration_sec=180)
    job = _job(conn, s, _project(conn, u, s), u)

    with pytest.raises(JobError) as error:
        handle_transcribe(conn, job, **deps)

    assert (error.value.code, error.value.terminal) == ('TRANSCRIBE_FAILED', True)
    assert calls == [False, True]
    deps['storage'].put_bytes.assert_not_called()
    assert conn.execute('select audio_r2_key from sources where id=%s', (s,)).fetchone()[0] == 'audio/abc.opus'
    assert conn.execute('select count(*) from jobs where continuation_of=%s', (job.id,)).fetchone()[0] == 0


def test_local_capacity_wait_leaves_the_model_attempt_available(conn, deps, monkeypatch):
    calls = []

    def local(audio, duration, *, env, fallback=False):
        calls.append(fallback)
        if not fallback:
            raise RuntimeError('primary model allocation failed')
        return replace(RESULT, provider='local_whisper', model='tiny', local_fallback=True, cost_usd=0)

    monkeypatch.delenv('TRANSCRIBE_PROVIDERS', raising=False)
    monkeypatch.setattr('app.providers.local_transcription.transcribe_local', local)
    deps.pop('transcribe_fn')
    u, s = _user(conn), _ready_source(conn, duration_sec=180)
    first_claim = _job(conn, s, _project(conn, u, s), u)
    worker = first_claim.worker_id.rsplit(':', 1)[0]
    with new_conn() as blocker:
        blocker.execute('select pg_advisory_lock(59204,hashtext(%s))', (worker,))
        with pytest.raises(JobDeferred):
            handle_transcribe(conn, first_claim, **deps)

    assert calls == []
    assert conn.execute("select status,attempts,execution_meta->>'reason' from jobs where id=%s",
                        (first_claim.id,)).fetchone() == ('queued', first_claim.attempts - 1, 'LOCAL_CAPACITY')
    conn.execute("update jobs set run_after=clock_timestamp() where id=%s", (first_claim.id,))
    conn.commit()
    resumed = claim_job(conn, first_claim.worker_id, ('transcribe',))
    assert (resumed.id, resumed.attempts) == (first_claim.id, first_claim.attempts)

    handle_transcribe(conn, resumed, **deps)

    assert calls == [False, True]
    assert conn.execute('select count(*) from jobs where continuation_of=%s', (resumed.id,)).fetchone()[0] == 1


def test_caption_cache_tanpa_audio_tetap_merantai_ke_analyze(conn, deps):
    u = _user(conn, "caption-cache@test.id")
    sid = conn.execute(
        """
        insert into sources (kind, external_id, is_public, url_original, status, duration_sec)
        values ('youtube', 'caption-cache', true, 'https://youtu.be/x', 'ready', 3600)
        returning id
        """
    ).fetchone()[0]
    p = _project(conn, u, str(sid))
    conn.execute(
        """
        insert into transcripts (source_id, provider, model, language, r2_key, word_count, cost_usd)
        values (%s, 'youtube_caption', 'whisper-large-v3-turbo', 'id', 'transcripts/c.json', 10, 0)
        """,
        (sid,),
    )
    conn.commit()
    deps['storage'].put_bytes('transcripts/c.json',
                              b'{"provider":"youtube_caption","words":[{"text":"halo","start":3599.9,"end":3600.4}]}',
                              'application/json')
    deps["transcribe_fn"] = lambda *args: pytest.fail("provider tidak boleh dipanggil")

    handle_transcribe(conn, _job(conn, str(sid), p, u), **deps)

    deps["storage"].download_to.assert_not_called()
    assert (
        conn.execute(
            "select count(*) from jobs where type = 'analyze' and project_id = %s", (p,)
        ).fetchone()[0]
        == 1
    )


def test_cache_hit_tetap_merantai_ke_analyze(conn, deps):
    """User kedua pada video yang sama harus tetap maju ke tahap analisis,
    bukan berhenti diam-diam karena transkripnya sudah ada."""
    u = _user(conn)
    s = _ready_source(conn)
    p = _project(conn, u, s)
    handle_transcribe(conn, _job(conn, s, p, u), **deps)

    p2 = _project(conn, u, s)
    handle_transcribe(conn, _job(conn, s, p2, u), **deps)

    analyze = conn.execute(
        "select count(*) from jobs where type = 'analyze' and project_id = %s", (p2,)
    ).fetchone()[0]
    assert analyze == 1


def test_merantai_ke_analyze_setelah_transkrip_baru(conn, deps):
    u = _user(conn)
    s = _ready_source(conn)
    p = _project(conn, u, s)
    handle_transcribe(conn, _job(conn, s, p, u), **deps)

    row = conn.execute(
        "select payload->>'source_id', payload->>'project_id', user_id "
        "from jobs where type = 'analyze'"
    ).fetchone()
    assert row[0] == s
    assert row[1] == p
    assert str(row[2]) == u


def test_sumber_belum_ready_ditolak_terminal(conn, deps):
    u = _user(conn)
    sid = conn.execute(
        """
        insert into sources (kind, external_id, is_public, url_original, status)
        values ('youtube', 'belumsiap1', true, 'https://youtu.be/x', 'pending')
        returning id
        """
    ).fetchone()[0]
    conn.commit()
    p = _project(conn, u, str(sid))

    with pytest.raises(JobError) as e:
        handle_transcribe(conn, _job(conn, str(sid), p, u), **deps)
    assert e.value.terminal is True


def test_kegagalan_provider_diteruskan_sebagai_non_terminal(conn, deps):
    u = _user(conn)
    s = _ready_source(conn)
    p = _project(conn, u, s)

    def boom(audio, dur):
        raise JobError("TRANSCRIBE_FAILED", "semua provider down", terminal=False)

    deps["transcribe_fn"] = boom
    with pytest.raises(JobError) as e:
        handle_transcribe(conn, _job(conn, s, p, u), **deps)
    assert e.value.code == "TRANSCRIBE_FAILED"
    assert e.value.terminal is False
    assert (
        conn.execute(
            "select count(*) from transcripts where source_id = %s", (s,)
        ).fetchone()[0]
        == 0
    )
    assert conn.execute("select count(*) from jobs where type = 'analyze'").fetchone()[0] == 0


def test_stale_transcriber_cannot_publish_result(conn, deps):
    u, s = _user(conn), _ready_source(conn)
    job = _job(conn, s, _project(conn, u, s), u)

    def reclaimed(audio, duration):
        conn.execute("update jobs set locked_by='new-owner',attempts=2 where id=%s", (job.id,))
        conn.commit()
        return RESULT

    deps['transcribe_fn'] = reclaimed
    with pytest.raises(StaleAttempt):
        handle_transcribe(conn, job, **deps)
    conn.rollback()
    assert conn.execute('select count(*) from transcripts').fetchone()[0] == 0
    assert conn.execute('select count(*) from jobs where continuation_of=%s', (job.id,)).fetchone()[0] == 0


def test_transcribe_lost_ack_returns_one_atomic_continuation(conn, deps):
    u, s = _user(conn), _ready_source(conn)
    job = _job(conn, s, _project(conn, u, s), u)
    handle_transcribe(conn, job, **deps)
    handle_transcribe(conn, job, **deps)
    assert conn.execute('select status from jobs where id=%s', (job.id,)).fetchone() == ('done',)
    assert conn.execute('select count(*) from jobs where continuation_of=%s', (job.id,)).fetchone()[0] == 1
    deps['storage'].put_bytes.assert_called_once()


def test_transcribe_commit_failure_rolls_back_transcript(conn, deps):
    u, s = _user(conn), _ready_source(conn)
    job = _job(conn, s, _project(conn, u, s), u)
    conn.execute("""create function fail_transcribe_commit() returns trigger language plpgsql as $$
        begin raise exception 'interrupted finalization'; end $$;
        create constraint trigger fail_transcribe_commit after insert on jobs
        deferrable initially deferred for each row execute function fail_transcribe_commit();""")
    conn.commit()
    with pytest.raises(psycopg.Error, match='interrupted finalization'):
        handle_transcribe(conn, job, **deps)
    conn.rollback()
    assert conn.execute('select count(*) from transcripts').fetchone()[0] == 0
    assert conn.execute('select status from jobs where id=%s', (job.id,)).fetchone() == ('running',)



class WorkerInterrupted(BaseException):
    pass


@pytest.fixture
def windowed_whisper(monkeypatch):
    from app.providers import local_transcription

    monkeypatch.delenv("TRANSCRIBE_PROVIDERS", raising=False)
    monkeypatch.setenv("LOCAL_WHISPER_MODEL", "base")
    state = SimpleNamespace(ordinal=0, calls=[], interrupt=None, fail_base=False, fail_tiny=False,
                            unavailable_artifact=None)

    def windows(audio):
        for index, (start, end) in enumerate(((0, 180), (180, 360), (360, 425))):
            state.ordinal = index
            yield np.zeros(32_000, dtype=np.float32), start, start, end

    def load(model, *args):
        def infer(samples, **kwargs):
            state.calls.append((model, state.ordinal))
            if state.interrupt == (model, state.ordinal):
                raise WorkerInterrupted()
            if (state.fail_base and model == "base") or (state.fail_tiny and model == "tiny"):
                raise RuntimeError("fixture model failed")
            text = "utama" if model == "base" else "cadangan"
            word = SimpleNamespace(word=text, start=0.2, end=0.5)
            segment = SimpleNamespace(text=text, start=0.2, end=0.5, words=[word])
            return iter([segment]), SimpleNamespace(language="id")
        return SimpleNamespace(transcribe=infer)

    def artifact(source, fallback):
        if source == state.unavailable_artifact:
            raise OSError("fixture artifact temporarily unavailable")
        return local_transcription.Path(source), f"fixture-artifact:{source}"

    monkeypatch.setattr(local_transcription, "_audio_windows", windows)
    monkeypatch.setattr(local_transcription, "_resolve_model_artifact", artifact)
    monkeypatch.setattr(local_transcription, "_load_model", load)
    monkeypatch.setattr(local_transcription, "release_local_model", lambda: None)
    return state


@pytest.fixture
def long_transcription(conn, deps, windowed_whisper):
    deps.pop("transcribe_fn")
    owner = _user(conn)
    source_id = _ready_source(conn, duration_sec=425)
    job = _job(conn, source_id, _project(conn, owner, source_id), owner)
    return job, deps, windowed_whisper


def _resume_transcription(conn, job, *, manual=False):
    if manual:
        conn.execute("update jobs set status='dead', locked_by=null, locked_at=null where id=%s", (job.id,))
        job_id = str(conn.execute("""insert into jobs (type, payload, user_id, project_id, retry_of)
            values ('transcribe', %s, %s, %s, %s) returning id""",
            (Jsonb(job.payload), job.user_id, job.project_id, job.id)).fetchone()[0])
    else:
        conn.execute("update jobs set locked_at=now()-interval '10 minutes' where id=%s", (job.id,))
        conn.commit()
        assert reap_stale_jobs(conn) == 1
        conn.execute("update jobs set worker_cleanup_until=now()-interval '1 second' where id=%s", (job.id,))
        job_id = job.id
    conn.commit()
    resumed = claim_job(conn, "fixture-replacement", ("transcribe",))
    assert resumed and resumed.id == job_id
    return resumed


def _checkpoints(conn):
    return conn.execute("""select profile, ordinal from transcription_checkpoint_windows
        order by profile, ordinal""").fetchall()


def _assert_final_transcription(conn, job, options, *, fallback=False):
    assert conn.execute("select status from jobs where id=%s", (job.id,)).fetchone() == ("done",)
    assert conn.execute("""select count(*) from jobs where continuation_of=%s and type='analyze'""",
                        (job.id,)).fetchone() == (1,)
    assert conn.execute("select count(*) from transcription_checkpoint_runs").fetchone() == (0,)
    assert _checkpoints(conn) == []
    key, count = conn.execute("select r2_key, word_count from transcripts").fetchone()
    assert count == 3
    transcript = json.loads(options["storage"].get_bytes(key))
    assert (transcript["model"], transcript["local_fallback"]) == ("tiny" if fallback else "base", fallback)
    assert [word["start"] for word in transcript["words"]] == pytest.approx([0.2, 180.2, 360.2])
    assert {word["text"] for word in transcript["words"]} == {"cadangan" if fallback else "utama"}


@pytest.mark.parametrize("manual", [False, True])
def test_transcription_checkpoint_resumes_through_job_handler(conn, long_transcription, manual):
    job, options, whisper = long_transcription
    whisper.interrupt = ("base", 1)
    with pytest.raises(WorkerInterrupted):
        handle_transcribe(conn, job, **options)

    assert _checkpoints(conn) == [("primary", 0)]
    assert conn.execute("select count(*) from transcripts").fetchone() == (0,)
    assert conn.execute("select count(*) from jobs where continuation_of=%s", (job.id,)).fetchone() == (0,)
    resumed = _resume_transcription(conn, job, manual=manual)
    assert resumed.attempts == (1 if manual else 2)
    whisper.calls.clear()
    whisper.interrupt = None

    handle_transcribe(conn, resumed, **options)
    handle_transcribe(conn, resumed, **options)

    assert whisper.calls == [("base", 1), ("base", 2)]
    _assert_final_transcription(conn, resumed, options)


@pytest.mark.parametrize("interrupt_window", [0, 1])
def test_transcription_checkpoint_resumes_selected_fallback(conn, long_transcription, interrupt_window):
    job, options, whisper = long_transcription
    whisper.fail_base = True
    whisper.interrupt = ("tiny", interrupt_window)
    with pytest.raises(WorkerInterrupted):
        handle_transcribe(conn, job, **options)
    assert conn.execute("select active_profile from transcription_checkpoint_runs").fetchone() == ("fallback",)
    assert _checkpoints(conn) == [("fallback", index) for index in range(interrupt_window)]
    resumed = _resume_transcription(conn, job)
    whisper.fail_base = False
    whisper.interrupt = None
    whisper.calls.clear()

    handle_transcribe(conn, resumed, **options)

    assert whisper.calls == [("tiny", index) for index in range(interrupt_window, 3)]
    _assert_final_transcription(conn, resumed, options, fallback=True)


@pytest.mark.parametrize("interrupt_window", [0, 1])
def test_transcription_checkpoint_resumes_fallback_after_primary_recovers(conn, long_transcription, interrupt_window):
    job, options, whisper = long_transcription
    whisper.unavailable_artifact = "base"
    whisper.interrupt = ("tiny", interrupt_window)
    with pytest.raises(WorkerInterrupted):
        handle_transcribe(conn, job, **options)

    assert _checkpoints(conn) == [("fallback", index) for index in range(interrupt_window)]
    resumed = _resume_transcription(conn, job)
    whisper.unavailable_artifact = None
    whisper.interrupt = None
    whisper.calls.clear()

    handle_transcribe(conn, resumed, **options)

    assert whisper.calls == [("tiny", index) for index in range(interrupt_window, 3)]
    _assert_final_transcription(conn, resumed, options, fallback=True)


def test_transcription_checkpoint_retries_upload_without_inference(conn, long_transcription):
    job, options, whisper = long_transcription
    upload = options["storage"].put_bytes
    put = upload.side_effect
    upload.side_effect = OSError("fixture upload interrupted")
    with pytest.raises(OSError, match="fixture upload interrupted"):
        handle_transcribe(conn, job, **options)
    assert _checkpoints(conn) == [("primary", 0), ("primary", 1), ("primary", 2)]
    resumed = _resume_transcription(conn, job)
    upload.side_effect = put
    whisper.calls.clear()

    handle_transcribe(conn, resumed, **options)

    assert whisper.calls == []
    _assert_final_transcription(conn, resumed, options)


def test_transcription_checkpoint_rejects_changed_source_on_publication(conn, long_transcription):
    job, options, _ = long_transcription
    upload = options["storage"].put_bytes
    put = upload.side_effect

    def replace_audio(key, data, content_type):
        with new_conn() as other:
            other.execute("update sources set audio_r2_key='audio/changed.opus' where id=%s",
                          (job.payload["source_id"],))
        put(key, data, content_type)

    upload.side_effect = replace_audio
    with pytest.raises(JobError) as error:
        handle_transcribe(conn, job, **options)

    assert (error.value.code, error.value.terminal) == ("TRANSCRIBE_FAILED", False)
    assert conn.execute("select count(*) from transcripts").fetchone() == (0,)
    assert conn.execute("select count(*) from jobs where continuation_of=%s", (job.id,)).fetchone() == (0,)
    assert _checkpoints(conn) == [("primary", 0), ("primary", 1), ("primary", 2)]


def test_terminal_transcription_closes_checkpoint_run_before_manual_retry(conn, long_transcription):
    job, options, whisper = long_transcription
    whisper.fail_base = whisper.fail_tiny = True
    with pytest.raises(JobError) as error:
        handle_transcribe(conn, job, **options)
    assert (error.value.code, error.value.terminal) == ("TRANSCRIBE_FAILED", True)
    assert conn.execute("select count(*) from transcription_checkpoint_runs").fetchone() == (0,)
    assert conn.execute("select count(*) from transcripts").fetchone() == (0,)
    assert conn.execute("select count(*) from jobs where continuation_of=%s", (job.id,)).fetchone() == (0,)
    resumed = _resume_transcription(conn, job, manual=True)
    whisper.calls.clear()
    whisper.fail_base = whisper.fail_tiny = False

    handle_transcribe(conn, resumed, **options)

    assert whisper.calls == [("base", index) for index in range(3)]
    _assert_final_transcription(conn, resumed, options)
