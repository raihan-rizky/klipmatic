"""Real queue, supervisor, extractor and direct HTTP; fake only browser bootstrap."""
# ruff: noqa: F811 - imported pytest fixture names are injection points
import time

import pytest
from app import ytdlp
from app.errors import JobError
from app.handlers.ingest import handle_ingest
from app.queue import enqueue
from app.worker import run_once

from tests.pipeline_fakes import MemoryStorage
from tests.source_http_fixture import media_origin  # noqa: F401
from tests.test_ingest import _project, _source, _user


@pytest.fixture
def pipeline(conn, media_origin):
    state = media_origin
    user = _user(conn, 'integration@test.id')
    source = _source(conn, user)
    project = _project(conn, user, source)
    conn.execute('update sources set url_original=%s where id=%s', (state.url, source))
    conn.commit()
    job_id = enqueue(conn, 'ingest', {'source_id': source, 'project_id': project}, user_id=user, project_id=project)
    store = MemoryStorage()
    state.resolve_media = ytdlp.resolve_media

    def handler(connection, job):
        handle_ingest(connection, job, storage=store, session_factory=state.session_factory, resolve_media=state.resolve_media,
            caption_fn=lambda *a, **k: None, transcript_fallback_fn=lambda *a, **k: None)

    def run():
        conn.execute("update jobs set run_after=now() where id=%s", (job_id,))
        conn.commit()
        return run_once(conn, 'integration-worker', {'ingest': handler})

    state.run, state.handler, state.job_id, state.project_id, state.store = run, handler, job_id, project, store
    return state


def status(conn, state):
    result = conn.execute('select status,attempts,error_code from jobs where id=%s', (state.job_id,)).fetchone()
    conn.commit()
    return result


def clean(state):
    assert all(runner.all_closed for runner in state.runners)
    assert not list(state.limits.root.glob('session-*'))
    media = [call for call in state.calls if call['path'].endswith(('.webm', '.mp4'))]
    assert all(call['egress'] is None and call['proxy_closed'] for call in media)


@pytest.mark.parametrize('media_origin', ['factory'], indirect=True)
def test_metadata_200_media_403_then_new_session_completes_same_job(conn, pipeline):
    state = pipeline
    state.media_status = 403
    assert state.run()
    assert status(conn, state)[:2] == ('queued', 1)
    assert any(call['path'].startswith('/watch/') for call in state.calls)
    clean(state)
    state.media_status = 200
    assert state.run()
    assert status(conn, state)[:2] == ('done', 2)
    requests = [runner.requests[0] for runner in state.runners]
    assert len(requests) == 2 and requests[0].job_id == requests[1].job_id
    assert state.runners[0].handles[0].ready.egress_fingerprint in requests[1].excluded_egress
    assert state.runners[0].handles[0].ready.egress_fingerprint != state.runners[1].handles[0].ready.egress_fingerprint
    assert conn.execute("select count(*) from jobs where project_id=%s and type='transcribe'", (state.project_id,)).fetchone()[0] == 1
    assert state.store.objects
    clean(state)


@pytest.mark.parametrize('media_origin', ['factory'], indirect=True)
def test_persistent_403_stops_at_exactly_three_attempts(conn, pipeline):
    pipeline.media_status = 403
    for attempt in range(1, 4):
        assert pipeline.run()
        assert status(conn, pipeline)[:2] == ('queued' if attempt < 3 else 'dead', attempt)
        clean(pipeline)
    assert not pipeline.run()
    assert len(pipeline.runners) == 3
    assert not pipeline.store.objects


@pytest.mark.parametrize('media_origin', ['factory'], indirect=True)
def test_proxy_407_stops_after_one_attempt(conn, pipeline):
    pipeline.bootstrap_error = JobError('INTERNAL', 'private diagnostic', True, reason='PROXY_AUTH', http_status=407)
    assert pipeline.run()
    assert status(conn, pipeline)[:2] == ('failed', 1)
    assert not pipeline.run()
    assert len(pipeline.runners) == 1
    assert not pipeline.calls
    clean(pipeline)


@pytest.mark.parametrize('media_origin', ['factory'], indirect=True)
def test_reclaimed_worker_interrupts_direct_transfer_and_cannot_publish(conn, pipeline):
    import threading

    from app.queue import claim_job

    from tests.conftest import new_conn
    state = pipeline
    state.stall_media = True
    results = []

    def process():
        with new_conn() as worker:
            results.append(run_once(worker, 'stale-worker', {'ingest': state.handler}))

    thread = threading.Thread(target=process)
    thread.start()
    try:
        assert state.media_started.wait(20)
        conn.execute("update jobs set status='queued',locked_by=null,locked_at=null,run_after=now() where id=%s", (state.job_id,))
        conn.commit()
        replacement = claim_job(conn, 'new-worker', ('ingest',))
        assert replacement.id == state.job_id and replacement.attempts == 2
        thread.join(timeout=10)
        assert not thread.is_alive() and results == [True]
        assert not state.store.objects
        assert conn.execute("select count(*) from jobs where project_id=%s and type='transcribe'", (state.project_id,)).fetchone()[0] == 0
        conn.commit()
        clean(state)
        state.stall_media = False
        state.release_media.set()
        state.handler(conn, replacement)
        assert status(conn, state)[:2] == ('done', 2)
        assert conn.execute("select count(*) from jobs where project_id=%s and type='transcribe'", (state.project_id,)).fetchone()[0] == 1
        clean(state)
    finally:
        state.release_media.set()
        thread.join(timeout=20)


@pytest.mark.parametrize('media_origin', ['factory'], indirect=True)
def test_expired_handoff_reextracts_on_next_attempt(conn, pipeline):
    original = ytdlp.resolve_media

    def resolve(*args, **kwargs):
        media = original(*args, **kwargs)
        if len(pipeline.runners) == 1:
            media._deadline = time.monotonic()-1
        return media

    pipeline.resolve_media = resolve
    assert pipeline.run()
    assert status(conn, pipeline)[:2] == ('queued', 1)
    assert pipeline.run()
    assert status(conn, pipeline)[:2] == ('done', 2)
    clean(pipeline)
