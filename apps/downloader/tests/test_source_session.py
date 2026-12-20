import itertools
import logging
import subprocess
import sys
import threading
import time
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import pytest
from app.browser_protocol import SessionRequest
from app.errors import JobError, StaleAttempt
from app.observability import bind_context, reset_context
from app.session_resources import SessionLimits, SessionMemorySample, process_identity, resource_error
from app.source_session import DownloadContext, source_session

from tests.browser_fakes import FakeRunner


def limits(tmp_path, **kwargs):
    return SessionLimits(root=tmp_path / 'sessions', disk_path=Path('/work'), min_memory_bytes=0,
                         heartbeat_sec=.05, poll_sec=.01, **kwargs)


def request():
    return SessionRequest('job', 1, 'worker', 'https://youtu.be/example', ())


def test_heartbeat_during_bootstrap_and_direct_transfer(tmp_path):
    bootstrapping = threading.Event()
    bootstrap_heartbeat = threading.Event()
    transfer_heartbeat = threading.Event()
    beats = []

    class WaitingRunner(FakeRunner):
        def start(self, request, profile_dir, *, timeout_sec, on_event):
            def wait_for_heartbeat(name, data):
                on_event(name, data)
                bootstrapping.set()
                assert bootstrap_heartbeat.wait(3)

            return super().start(request, profile_dir, timeout_sec=timeout_sec, on_event=wait_for_heartbeat)

    runner = WaitingRunner()

    def beat():
        beats.append(time.monotonic())
        if bootstrapping.is_set():
            bootstrap_heartbeat.set()
        if runner.handles and runner.all_closed:
            transfer_heartbeat.set()

    with source_session(request(), runner=runner, limits=limits(tmp_path),
                        heartbeat=beat, observe=lambda *_: None) as session:
        assert session.metadata_fetch(request().url)['duration'] == 120
        session.close_source()
        assert runner.all_closed
        assert transfer_heartbeat.wait(3)
        session.check_active()
        with pytest.raises(JobError):
            session.metadata_fetch(request().url)
    assert len(beats) >= 3
    assert max(b-a for a,b in itertools.pairwise(beats)) < 15
    assert not session.staging_dir.exists()


def test_bootstrap_deadline_closes_every_owned_process(tmp_path):
    runner = FakeRunner(delay=10)
    started = time.monotonic()
    with (
        pytest.raises(JobError) as error,
        source_session(request(), runner=runner, limits=limits(tmp_path, bootstrap_sec=.15),
                       heartbeat=lambda: None, observe=lambda *_: None),
    ):
        pytest.fail('Timed-out bootstrap yielded a session')
    assert error.value.reason == 'BROWSER_TIMEOUT'
    assert time.monotonic() - started < 2 and runner.all_closed


@pytest.mark.parametrize('helper_reason', ['SESSION_CANCELLED', 'BROWSER_CLEANUP', None])
def test_bootstrap_capacity_stop_keeps_supervisor_reason(tmp_path, monkeypatch, helper_reason):
    class CancelledRunner(FakeRunner):
        def start(self, *args, **kwargs):
            try:
                return super().start(*args, **kwargs)
            except JobError:
                if helper_reason is None:
                    raise subprocess.TimeoutExpired('fixture-helper', 1) from None
                raise JobError('INTERNAL', 'Helper stopped.', reason=helper_reason) from None

    runner = CancelledRunner(delay=10)

    def exhaust_capacity(*_, **__):
        if runner.requests:
            raise resource_error('MEMORY_LIMIT')
        return SessionMemorySample(0, True)

    monkeypatch.setattr('app.source_session.check_resources', exhaust_capacity)
    with (
        pytest.raises(JobError) as error,
        source_session(request(), runner=runner, limits=limits(tmp_path),
                       heartbeat=lambda: None, observe=lambda *_: None),
    ):
        pytest.fail('Resource-stopped bootstrap yielded a session')
    assert (error.value.code, error.value.reason, error.value.phase) == ('RESOURCE_LIMIT', 'MEMORY_LIMIT', 'bootstrap')
    assert not error.value.waits_for_capacity
    assert runner.all_closed
    assert not list((tmp_path/'sessions').glob('session-*'))

    monkeypatch.undo()
    with source_session(request(), runner=FakeRunner(), limits=limits(tmp_path),
                        heartbeat=lambda: None, observe=lambda *_: None):
        pass


@pytest.mark.parametrize('helper_reason', ['BROWSER_UNAVAILABLE', 'SESSION_CANCELLED', 'SOURCE_HTTP'])
def test_metadata_request_preserves_supervisor_failure_over_helper_shutdown(monkeypatch, helper_reason):
    monkeypatch.setattr('app.source_session.stop_owned', lambda _: None)
    req = request()
    session = DownloadContext(req, FakeRunner(), SimpleNamespace(owned=[]))
    exhausted = resource_error('MEMORY_LIMIT', phase='source')
    helper_error = JobError('INTERNAL', reason=helper_reason, phase='metadata')

    def finish_metadata(_url):
        session._cancel(exhausted)
        raise helper_error

    session._handle = SimpleNamespace(metadata=finish_metadata)
    with pytest.raises(JobError) as failure:
        session.metadata_fetch(req.url)

    assert failure.value is (helper_error if helper_reason == 'SOURCE_HTTP' else exhausted)


def test_successful_exit_waits_for_the_in_flight_memory_guard(tmp_path, monkeypatch):
    guard_started = threading.Event()
    closing_source = threading.Event()

    class ClosingRunner(FakeRunner):
        def cancel(self):
            closing_source.set()
            super().cancel()

    def check(*_, phase=None):
        if phase != 'source':
            return SessionMemorySample(0, True)
        guard_started.set()
        assert closing_source.wait(3)
        raise resource_error('MEMORY_LIMIT', phase=phase)

    monkeypatch.setattr('app.source_session.check_resources', check)
    runner = ClosingRunner()
    with (
        pytest.raises(JobError) as failure,
        source_session(request(), runner=runner, limits=limits(tmp_path),
                       heartbeat=lambda: None, observe=lambda *_: None),
    ):
        assert guard_started.wait(3)

    assert (failure.value.reason, failure.value.phase, failure.value.terminal) == ('MEMORY_LIMIT', 'source', True)
    assert runner.all_closed
    assert not list((tmp_path/'sessions').glob('session-*'))


def test_complete_sample_resets_partial_sample_count(tmp_path, monkeypatch, caplog):
    caplog.set_level(logging.INFO)
    runner = FakeRunner()
    complete = SessionMemorySample(1024, True)
    partial = SessionMemorySample(512, False)
    readings = iter([partial, partial, complete, partial, partial, complete])
    recovered = threading.Event()

    def check(*_args, **_kwargs):
        if not runner.requests:
            return complete
        sample = next(readings, None)
        if sample is None:
            recovered.set()
            return complete
        return sample

    monkeypatch.setattr('app.source_session.check_resources', check)
    token = bind_context(job_id='test-memory-recovery', job_type='ingest', attempt=2)
    try:
        with source_session(request(), runner=runner, limits=limits(tmp_path),
                            heartbeat=lambda: None, observe=lambda *_: None) as session:
            assert recovered.wait(2)
            session.check_active()
    finally:
        reset_context(token)

    events = [record.event_fields for record in caplog.records if record.getMessage() == 'source.memory.sample']
    assert [fields['status'] for fields in events] == ['partial', 'complete', 'partial', 'complete']
    assert all(fields['job_id'] == 'test-memory-recovery' and fields['attempt'] == 2 for fields in events)
    assert all(fields['session_pss_limit_bytes'] == 1_610_612_736 for fields in events)
    assert all(fields['reason'] == 'PSS_SAMPLE_UNAVAILABLE' for fields in events if fields['status'] == 'partial')


def test_third_partial_sample_cancels_bootstrap_and_cleans_owned_process(tmp_path, monkeypatch, caplog):
    child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'], start_new_session=True)
    runner = FakeRunner(delay=10)
    runner.identity = process_identity(child.pid)
    assert runner.identity is not None
    readings = []

    def check(*_args, **_kwargs):
        if not runner.requests:
            return SessionMemorySample(0, True)
        readings.append(False)
        return SessionMemorySample(0, False)

    monkeypatch.setattr('app.source_session.check_resources', check)
    token = bind_context(job_id='test-memory-interruption', job_type='ingest', attempt=1)
    try:
        with (
            pytest.raises(JobError) as failure,
            source_session(request(), runner=runner, limits=limits(tmp_path, bootstrap_sec=.5),
                           heartbeat=lambda: None, observe=lambda *_: None),
        ):
            pytest.fail('Bootstrap yielded a session while PSS stayed unreadable')

        error = failure.value
        assert (error.code, error.reason, error.phase, error.terminal) == (
            'INTERNAL', 'BROWSER_UNAVAILABLE', 'bootstrap', False,
        )
        assert len(readings) == 3
        assert child.wait(timeout=2) is not None and runner.all_closed
        assert not list((tmp_path/'sessions').glob('session-*'))
        events = [record.event_fields for record in caplog.records if record.getMessage() == 'source.memory.sample']
        assert len(events) == 1
        assert (events[0]['job_id'], events[0]['attempt'], events[0]['phase']) == (
            'test-memory-interruption', 1, 'bootstrap',
        )
    finally:
        reset_context(token)
        if child.poll() is None:
            child.terminate()
            child.wait(timeout=3)


def test_one_browser_slot_and_cleanup_on_exception(tmp_path):
    active, maximum = 0, 0
    guard = threading.Lock()
    failures = []

    def work(index):
        nonlocal active, maximum
        runner = FakeRunner()
        try:
            with source_session(replace(request(), job_id=str(index)), runner=runner, limits=limits(tmp_path),
                                heartbeat=lambda: None, observe=lambda *_: None):
                with guard:
                    active += 1
                    maximum = max(maximum, active)
                time.sleep(.1)
                with guard:
                    active -= 1
                raise ValueError('handler failure')
        except ValueError:
            pass
        except BaseException as error:  # noqa: BLE001 - propagate all thread failures to the assertion
            failures.append(error)
        assert runner.all_closed

    threads = [threading.Thread(target=work, args=(i,)) for i in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=5)
    assert not failures and maximum == 1 and all(not t.is_alive() for t in threads)
    assert not list((tmp_path/'sessions').glob('session-*'))


def test_expired_lease_terminates_direct_media_subprocess(tmp_path):
    runner = FakeRunner(lifetime=60.15)
    child = None
    try:
        with (
            pytest.raises(JobError) as error,
            source_session(request(), runner=runner, limits=limits(tmp_path), heartbeat=lambda: None,
                           observe=lambda *_: None) as session,
        ):
            session.close_source()
            child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'], start_new_session=True)
            session.register_process(child)
            child.wait(timeout=3)
            session.check_active()
        assert error.value.reason == 'SESSION_EXPIRED'
        assert child.poll() is not None
    finally:
        if child and child.poll() is None:
            child.kill()
            child.wait()


def test_stale_heartbeat_cancels_session(tmp_path):
    runner = FakeRunner()
    count = 0

    def beat():
        nonlocal count
        count += 1
        if count >= 2:
            raise StaleAttempt('Lease lost')

    with (
        pytest.raises(StaleAttempt),
        source_session(request(), runner=runner, limits=limits(tmp_path), heartbeat=beat,
                       observe=lambda *_: None),
    ):
        time.sleep(.2)
    assert runner.all_closed


def test_no_browser_starts_when_disk_reserve_is_unavailable(tmp_path, monkeypatch):
    import app.session_resources as resources
    monkeypatch.setattr(resources, 'available_disk', lambda _: 1)
    runner = FakeRunner()
    with (
        pytest.raises(JobError) as error,
        source_session(request(), runner=runner, limits=limits(tmp_path), heartbeat=lambda: None,
                       observe=lambda *_: None),
    ):
        pytest.fail('Started without reserve')
    assert error.value.code == 'RESOURCE_LIMIT' and not runner.requests


def test_profile_and_staging_quota_cancel_the_session(tmp_path):
    runner = FakeRunner()
    with (
        pytest.raises(JobError) as error,
        source_session(request(), runner=runner, limits=limits(tmp_path, staging_bytes=16),
                       heartbeat=lambda: None, observe=lambda *_: None) as session,
    ):
        (session.staging_dir/'oversized').write_bytes(b'x' * 17)
        time.sleep(.1)
        session.check_active()
    assert (error.value.code, error.value.reason) == ('RESOURCE_LIMIT', 'STAGING_LIMIT')
    assert runner.all_closed


def test_source_context_is_not_serializable_and_repr_has_no_secrets(tmp_path):
    import json
    runner = FakeRunner()
    with source_session(request(), runner=runner, limits=limits(tmp_path), heartbeat=lambda: None,
                        observe=lambda *_: None) as session:
        assert 'session-agent' not in repr(session) and '43210' not in repr(session)
        assert 'a' * 64 not in repr(session)
        with pytest.raises(TypeError):
            json.dumps(session)


def test_cancelled_session_reaps_child_spawned_during_cancellation(tmp_path):
    with source_session(request(), runner=FakeRunner(), limits=limits(tmp_path),
                        heartbeat=lambda: None, observe=lambda *_: None) as session:
        pass
    child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'], start_new_session=True)
    try:
        with pytest.raises(JobError):
            session.register_process(child)
        assert child.poll() is not None
    finally:
        if child.poll() is None:
            child.kill()
            child.wait()


def test_recreated_supervisor_remembers_last_worker_egress_after_reclaim(conn):
    from app.job_execution import excluded_egress, record_egress
    from app.queue import claim_job, enqueue

    from tests.conftest import new_conn

    enqueue(conn, 'ingest', {})
    first = claim_job(conn, 'worker-a')
    record_egress(conn, first, 'a'*64)
    conn.execute("update jobs set status='queued',locked_by=null where id=%s", (first.id,))
    conn.commit()
    reclaimed = claim_job(conn, 'worker-b')
    record_egress(conn, reclaimed, 'b'*64)
    enqueue(conn, 'ingest', {})
    second = claim_job(conn, 'worker-a')
    with new_conn() as restarted:
        restored = SessionRequest(second.id, second.attempts, second.worker_id, request().url, excluded_egress(restarted, second))
    assert 'a'*64 in restored.excluded_egress


def test_cleanup_failure_blocks_new_browser_until_owned_session_is_reaped(tmp_path, monkeypatch):
    import importlib
    module = importlib.import_module('app.source_session')
    cleanup = module.cleanup_owned_session

    def unavailable(*_):
        raise JobError('INTERNAL', 'Cleanup unavailable.', reason='BROWSER_CLEANUP')

    monkeypatch.setattr(module, 'cleanup_owned_session', unavailable)
    with (
        pytest.raises(JobError),
        source_session(request(), runner=FakeRunner(), limits=limits(tmp_path),
                       heartbeat=lambda: None, observe=lambda *_: None),
    ):
        pass

    next_runner = FakeRunner()
    with (
        pytest.raises(JobError),
        source_session(request(), runner=next_runner, limits=limits(tmp_path),
                       heartbeat=lambda: None, observe=lambda *_: None),
    ):
        pass
    try:
        assert not next_runner.requests
    finally:
        monkeypatch.setattr(module, 'cleanup_owned_session', cleanup)
        with source_session(request(), runner=FakeRunner(), limits=limits(tmp_path),
                            heartbeat=lambda: None, observe=lambda *_: None):
            pass


def test_job_bridge_heartbeats_without_committing_handler_transaction(conn, tmp_path):
    from app.queue import claim_job, enqueue
    from app.source_session import job_source_session

    enqueue(conn, 'ingest', {})
    job = claim_job(conn, 'owner')
    conn.execute("update jobs set locked_at=now()-interval '1 minute' where id=%s", (job.id,))
    conn.commit()
    conn.execute('create temp table session_sentinel(value int) on commit drop')
    runner = FakeRunner(delay=.12)
    runner.proxy_bytes = 1024
    with job_source_session(conn, job, request().url, runner=runner, limits=limits(tmp_path)) as session:
        session.close_source()
        session.record_transfer(body_bytes=4096)
        time.sleep(.12)
    assert conn.execute('select proxy_bytes from generation_periods where starts=generation_period()').fetchone() == (1024,)
    assert conn.execute("select to_regclass('pg_temp.session_sentinel')").fetchone()[0] is not None
    assert conn.execute("select locked_at>now()-interval '10 seconds' from jobs where id=%s", (job.id,)).fetchone()[0]
    assert conn.execute('select fingerprints from download_session_state where job_id=%s', (job.id,)).fetchone()[0] == ['a'*64]
