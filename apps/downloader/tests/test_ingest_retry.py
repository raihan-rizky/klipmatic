from dataclasses import replace
from datetime import UTC, datetime, timedelta

import psycopg
import pytest

from app.errors import JobDeferred, JobError, StaleAttempt
from app.handlers.ingest import handle_ingest
from app.job_execution import record_egress
from app.providers.transcription import TranscriptResult, Word
from app.queue import claim_job, fail_job
from app.ytdlp import SourceMeta
from tests.pipeline_fakes import MemoryStorage, SessionFactory, claimed_job

META = SourceMeta('Real metadata', 'Creator', 60, None, 'unlisted')
CAPTION = TranscriptResult('id', ' '.join(['kata']*40),
    [Word('kata', float(i), float(i+1)) for i in range(40)],
    'youtube_transcript_api', 'whisper-large-v3-turbo', 0.0, 'estimated')


@pytest.fixture
def scenario(conn, tmp_path, monkeypatch):
    monkeypatch.setenv('YOUTUBE_CAPTION_FIRST', 'true')
    monkeypatch.setenv('TRANSCRIBE_CACHE_MODEL', 'whisper-large-v3-turbo')
    uid = conn.execute("insert into auth.users(email) values ('retry@test.id') returning id").fetchone()[0]
    conn.execute('insert into profiles(user_id) values (%s)', (uid,))
    sid = conn.execute("""insert into sources(kind,external_id,url_original,owner_user_id,is_public,status)
        values ('youtube','srREmJr8BwI','https://youtu.be/srREmJr8BwI',%s,false,'pending') returning id""", (uid,)).fetchone()[0]
    pid = conn.execute("insert into projects(user_id,source_id,title) values (%s,%s,'retry') returning id", (uid, sid)).fetchone()[0]
    conn.commit()
    uid, sid, pid = map(str, (uid, sid, pid))
    job = claimed_job(conn, 'ingest', {'source_id': sid, 'project_id': pid}, project_id=pid, user_id=uid)
    storage, factory, calls = MemoryStorage(), SessionFactory(tmp_path), []

    def probe(url, *, session):
        assert not session.source_closed
        calls.append('probe')
        return META

    def captions(url, duration, path, *, session):
        assert not session.source_closed
        calls.append('caption')

    def transcript(url, duration, *, session):
        assert not session.source_closed
        calls.append('transcript')

    def resolve(url, *, kind, session):
        assert kind == 'audio' and not session.source_closed
        calls.append('resolve')
        return object()

    def download(url, dest, progress, *, session, media):
        assert session.source_closed and media is not None
        calls.append('audio')
        dest.write_bytes(b'raw audio fixture')
        progress(100)
        return dest

    def extract(src, dest, *, session):
        assert session is factory.sessions[-1]
        assert all(s.source_closed for s in factory.sessions)
        dest.write_bytes(b'encoded audio fixture')
        return dest

    return job, {'storage': storage, 'session_factory': factory, 'probe': probe,
        'caption_fn': captions, 'transcript_fallback_fn': transcript, 'resolve_media': resolve,
        'download_audio': download, 'extract_audio': extract}, calls


def children(conn, job):
    return conn.execute('select type,payload from jobs where continuation_of=%s', (job.id,)).fetchall()


@pytest.mark.parametrize('provider', ['caption_fn', 'transcript_fallback_fn'])
def test_caption_cooldown_allows_one_audio_claim_after_final_attempt(conn, scenario, provider):
    job, deps, calls = scenario
    conn.execute('update jobs set attempts=3 where id=%s', (job.id,))
    conn.commit()
    job = replace(job, attempts=3)
    retry_after = datetime.now(UTC) + timedelta(minutes=10)

    def throttled(*args, **kwargs):
        raise JobError('SOURCE_BLOCKED', reason='RATE_LIMIT', http_status=429, retry_after=retry_after)

    deps[provider] = throttled
    with pytest.raises(JobDeferred):
        handle_ingest(conn, job, **deps)
    assert all(session.closed for session in deps['session_factory'].sessions)
    assert conn.execute('''select status, attempts, run_after, locked_by, execution_meta->>'reason'
        from jobs where id=%s''', (job.id,)).fetchone() == ('queued', 3, retry_after, None, 'CAPTION_RATE_LIMIT')
    assert claim_job(conn, 'other-worker', ('ingest',)) is None
    assert children(conn, job) == []
    conn.execute('update jobs set run_after=now() where id=%s', (job.id,))
    conn.commit()

    recovery = claim_job(conn, 'other-worker', ('ingest',))
    assert recovery.id == job.id and recovery.attempts == 4
    calls.clear()
    handle_ingest(conn, recovery, **deps)
    assert calls == ['probe', 'resolve', 'audio']
    assert children(conn, job) == [('transcribe', job.payload)]


def test_caption_cooldown_preserves_exhausted_lease_budget(conn, scenario):
    job, deps, calls = scenario
    for fingerprint in range(5):
        record_egress(conn, job, f'{fingerprint:064x}')

    def throttled(*args, **kwargs):
        raise JobError('SOURCE_BLOCKED', reason='RATE_LIMIT', http_status=429)

    deps['caption_fn'] = throttled
    with pytest.raises(JobError) as failed:
        handle_ingest(conn, job, **deps)
    assert failed.value.terminal and failed.value.http_status == 429
    assert calls == ['probe']
    assert children(conn, job) == []


def test_lost_caption_recovery_claim_cannot_start_another_session(conn, scenario):
    job, deps, calls = scenario

    def throttled(*args, **kwargs):
        raise JobError('SOURCE_BLOCKED', reason='RATE_LIMIT', http_status=429)

    deps['caption_fn'] = throttled
    before = datetime.now(UTC)
    with pytest.raises(JobDeferred):
        handle_ingest(conn, job, **deps)
    scheduled = conn.execute('select run_after from jobs where id=%s', (job.id,)).fetchone()[0]
    assert scheduled >= before + timedelta(minutes=5)
    conn.execute('update jobs set run_after=now() where id=%s', (job.id,))
    conn.commit()
    lost = claim_job(conn, 'lost-worker', ('ingest',))
    assert lost and lost.attempts == 2
    conn.execute("update jobs set status='queued',locked_by=null,locked_at=null where id=%s", (job.id,))
    conn.commit()
    reclaimed = claim_job(conn, 'reclaimed-worker', ('ingest',))
    assert reclaimed and reclaimed.attempts == 3

    with pytest.raises(StaleAttempt):
        handle_ingest(conn, lost, **deps)
    with pytest.raises(JobError) as failed:
        handle_ingest(conn, reclaimed, **deps)
    assert failed.value.terminal
    assert calls == ['probe']
    assert len(deps['session_factory'].sessions) == 1
    assert children(conn, job) == []


def test_audio_recovery_source_failure_has_no_automatic_retry(conn, scenario):
    job, deps, _ = scenario

    def throttled(*args, **kwargs):
        raise JobError('SOURCE_BLOCKED', reason='RATE_LIMIT', http_status=429)

    deps['caption_fn'] = throttled
    with pytest.raises(JobDeferred):
        handle_ingest(conn, job, **deps)
    conn.execute('update jobs set run_after=now() where id=%s', (job.id,))
    conn.commit()
    recovery = claim_job(conn, 'recovery-worker', ('ingest',))
    assert recovery and recovery.attempts == 2

    deps['resolve_media'] = throttled
    with pytest.raises(JobError) as failed:
        handle_ingest(conn, recovery, **deps)
    assert failed.value.terminal
    decision = fail_job(conn, recovery.id, failed.value.code, str(failed.value), False,
                       worker_id=recovery.worker_id, attempt=recovery.attempts,
                       reason=failed.value.reason, http_status=failed.value.http_status)
    assert decision.status == 'failed'
    assert claim_job(conn, 'other-worker', ('ingest',)) is None
    assert children(conn, job) == []


def test_audio_403_then_fresh_session_success_same_project(conn, scenario):
    job, deps, calls = scenario
    download = deps['download_audio']

    def blocked(url, dest, progress, **kwargs):
        assert kwargs['session'].source_closed
        calls.append('audio')
        raise JobError('SOURCE_BLOCKED', reason='SOURCE_HTTP', http_status=403)

    deps['download_audio'] = blocked
    with pytest.raises(JobError) as error:
        handle_ingest(conn, job, **deps)
    assert children(conn, job) == []
    fail_job(conn, job.id, error.value.code, 'blocked', False, worker_id=job.worker_id,
        attempt=job.attempts, reason=error.value.reason, http_status=403)
    conn.execute('update jobs set run_after=now() where id=%s', (job.id,))
    conn.commit()
    second = claim_job(conn, job.worker_id, ('ingest',))
    deps['download_audio'] = download
    handle_ingest(conn, second, **deps)
    sessions = deps['session_factory'].sessions
    assert [s.attempt for s in sessions] == [1, 2]
    assert len({s.profile for s in sessions}) == len({s.egress_fingerprint for s in sessions}) == 2
    assert sessions[0].egress_fingerprint in sessions[1].exclusions
    assert all(s.closed and not s.profile.exists() for s in sessions)
    assert calls == ['probe', 'caption', 'transcript', 'resolve', 'audio']*2
    assert children(conn, job) == [('transcribe', job.payload)]
    assert conn.execute('select status from jobs where id=%s', (job.id,)).fetchone() == ('done',)


def test_ready_source_after_crash_skips_network_and_enqueues_once(conn, scenario):
    job, deps, calls = scenario
    deps['storage'].objects['audio/valid.opus'] = b'previously validated audio'
    conn.execute("update sources set status='ready',duration_sec=60,audio_r2_key='audio/valid.opus' where id=%s", (job.payload['source_id'],))
    conn.commit()
    handle_ingest(conn, job, **deps)
    handle_ingest(conn, job, **deps)
    assert calls == [] and deps['session_factory'].sessions == []
    assert children(conn, job) == [('transcribe', job.payload)]


@pytest.mark.parametrize('valid', [True, False])
def test_caption_then_transcript_then_audio_fallback(conn, scenario, valid):
    job, deps, calls = scenario

    def transcript(url, duration, *, session):
        calls.append('transcript')
        return CAPTION if valid else replace(CAPTION, words=[Word('invalid', float('nan'), 4)])

    deps['transcript_fallback_fn'] = transcript
    handle_ingest(conn, job, **deps)
    assert calls == (['probe', 'caption', 'transcript'] if valid else ['probe', 'caption', 'transcript', 'resolve', 'audio'])
    source = conn.execute('select is_public,is_fixture,duration_sec from sources where id=%s', (job.payload['source_id'],)).fetchone()
    assert source == (False, False, 60)
    assert all(s.closed for s in deps['session_factory'].sessions)


@pytest.mark.parametrize('error', [JobError('SOURCE_UNAVAILABLE', terminal=True),
    JobError('SOURCE_BLOCKED', reason='RATE_LIMIT', http_status=429)])
def test_metadata_rejection_never_becomes_fake_success(conn, scenario, monkeypatch, error):
    job, deps, calls = scenario
    monkeypatch.setenv('GUEST_FALLBACK_ON_SOURCE_BLOCKED', 'true')

    def rejected(*args, **kwargs):
        raise error

    deps['probe'] = rejected
    with pytest.raises(JobError) as raised:
        handle_ingest(conn, job, **deps)
    assert raised.value is error
    assert calls == [] and children(conn, job) == []
    assert conn.execute('select is_fixture,duration_sec,is_public from sources where id=%s', (job.payload['source_id'],)).fetchone() == (False, None, False)


@pytest.mark.parametrize('valid_metadata', [True, False])
def test_invalid_source_cache_is_rebuilt(conn, scenario, valid_metadata):
    job, deps, calls = scenario
    if not valid_metadata:
        deps['storage'].objects['cached.opus'] = b'cached audio without metadata'
    conn.execute("update sources set status='ready',duration_sec=%s,audio_r2_key='cached.opus' where id=%s",
        (60 if valid_metadata else None, job.payload['source_id']))
    conn.commit()
    handle_ingest(conn, job, **deps)
    assert calls[-1] == 'audio'


def test_foreign_project_rejected_before_browser(conn, scenario):
    job, deps, calls = scenario
    with pytest.raises(JobError):
        handle_ingest(conn, replace(job, user_id='00000000-0000-0000-0000-000000000000'), **deps)
    assert deps['session_factory'].sessions == [] and calls == []


def test_stale_upload_cannot_publish_source_or_child(conn, scenario):
    job, deps, _ = scenario
    original = deps['storage'].put_file

    def reclaimed(key, path, content_type):
        original(key, path, content_type)
        conn.execute("update jobs set locked_by='replacement',attempts=2 where id=%s", (job.id,))
        conn.commit()

    deps['storage'].put_file = reclaimed
    with pytest.raises(StaleAttempt):
        handle_ingest(conn, job, **deps)
    conn.rollback()
    assert children(conn, job) == []
    assert conn.execute('select status,audio_r2_key from sources where id=%s', (job.payload['source_id'],)).fetchone() == ('pending', None)


def test_failure_at_final_commit_rolls_back_results_and_continuation(conn, scenario):
    job, deps, _ = scenario
    conn.execute("""create function interrupt_pipeline() returns trigger language plpgsql as $$
        begin raise exception 'interrupted finalization'; end $$;
        create constraint trigger interrupt_pipeline after insert on jobs
        deferrable initially deferred for each row execute function interrupt_pipeline();""")
    conn.commit()
    with pytest.raises(psycopg.Error, match='interrupted finalization'):
        handle_ingest(conn, job, **deps)
    conn.rollback()
    assert children(conn, job) == []
    assert conn.execute('select status,audio_r2_key from sources where id=%s', (job.payload['source_id'],)).fetchone() == ('pending', None)
