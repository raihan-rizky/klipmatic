import logging
from pathlib import Path
from threading import Event

import pytest
from app import session_resources, worker
from app.browser_protocol import SessionRequest
from app.errors import JobError
from app.observability import emit
from app.queue import claim_job, enqueue, heartbeat
from app.session_resources import MiB, SessionLimits, SessionMemorySample
from app.source_session import source_session
from app.worker import run_once
from tests.browser_fakes import FakeRunner
from tests.conftest import new_conn


def _events(caplog):
    return [
        (record.event_name, record.event_fields, record)
        for record in caplog.records
        if hasattr(record, "event_name")
    ]


def test_run_once_mengembalikan_false_saat_antrian_kosong(conn):
    assert run_once(conn, "w1", {}) is False


def test_busy_source_leaves_job_and_checkpoint_in_the_same_queue_period(conn):
    job_id = enqueue(conn, 'ingest', {})
    original = conn.execute("""update jobs set updated_at=now()-interval '3 minutes',
        created_at=now()-interval '3 minutes',run_after=now()-interval '3 minutes',queue_checkpoint=3
        where id=%s returning updated_at""", (job_id,)).fetchone()[0]
    conn.commit()

    def handler(*_):
        raise JobError('RESOURCE_LIMIT', terminal=True, reason='CAPACITY')

    assert run_once(conn, 'worker', {'ingest': handler})
    assert conn.execute("""select status,attempts,queue_checkpoint,worker_ready_at(j),error_code,locked_by
        from jobs j where id=%s""", (job_id,)).fetchone() == ('queued', 0, 3, original, None, None)
    reclaimed = claim_job(conn, 'worker', ('ingest',))
    assert (reclaimed.id, reclaimed.attempts) == (job_id, 1)


def test_claim_loop_reports_ingest_unavailable_before_claiming_when_memory_is_low(conn, monkeypatch):
    job_id = enqueue(conn, 'ingest', {})
    stop = Event()
    selected_types = []

    def observe_claim(connection, owner, eligible):
        selected_types.extend(eligible)
        capacity = connection.execute("select available,state from worker_availability('ingest')").fetchone()
        assert capacity == (0, 'unavailable')
        stop.set()
        return claim_job(connection, owner, eligible)

    monkeypatch.setattr(worker, '_connect', new_conn)
    monkeypatch.setattr(worker, 'claim_job', observe_claim)
    monkeypatch.setattr(session_resources, 'available_memory', lambda: 128 * MiB)
    worker._claim_loop('fixture-worker', ('ingest', 'analyze'), stop, .1)

    assert selected_types == ['analyze']
    assert conn.execute('select status,attempts from jobs where id=%s', (job_id,)).fetchone() == ('queued', 0)


def test_persistent_pss_sampling_failure_respects_the_worker_retry_budget(conn, monkeypatch, tmp_path):
    job_id = enqueue(conn, 'ingest', {})
    limits = SessionLimits(root=tmp_path / 'sessions', disk_path=Path('/work'), min_memory_bytes=0,
                           heartbeat_sec=.05, poll_sec=.01, bootstrap_sec=.5)
    partial = SessionMemorySample(0, False)
    monkeypatch.setattr('app.source_session.check_resources', lambda *_args, **_kwargs: partial)

    def handle(_conn, job):
        request = SessionRequest(job.id, job.attempts, job.worker_id, 'https://youtu.be/example', ())
        with source_session(request, runner=FakeRunner(delay=10), limits=limits,
                            heartbeat=lambda: None, observe=lambda *_: None):
            pytest.fail('An unmeasured session ran the ingest handler')

    for attempt, expected_delay in enumerate([60, 300], start=1):
        assert run_once(conn, 'worker', {'ingest': handle})
        status, attempts, reason, delay = conn.execute("""select status,attempts,execution_meta->>'reason',
            extract(epoch from run_after-updated_at) from jobs where id=%s""", (job_id,)).fetchone()
        assert (status, attempts, reason) == ('queued', attempt, 'BROWSER_UNAVAILABLE')
        assert float(delay) == pytest.approx(expected_delay, abs=1)
        conn.execute('update jobs set run_after=now() where id=%s', (job_id,))
        conn.commit()

    assert run_once(conn, 'worker', {'ingest': handle})
    assert conn.execute("""select status,attempts,execution_meta->>'reason' from jobs where id=%s""",
                        (job_id,)).fetchone() == ('dead', 3, 'BROWSER_UNAVAILABLE')


def test_stale_handler_never_completes_or_fails_new_owner(conn, caplog):
    from app.errors import StaleAttempt

    caplog.set_level(logging.INFO)
    job_id = enqueue(conn, 'ingest', {})

    def handler(c, job):
        c.execute("update jobs set locked_by='new-owner', attempts=2 where id=%s", (job.id,))
        c.commit()
        raise StaleAttempt('Lease lost')

    run_once(conn, 'owner', {'ingest': handler})
    assert conn.execute('select status,locked_by,attempts,error_code from jobs where id=%s', (job_id,)).fetchone() == ('running', 'new-owner', 2, None)
    names = [name for name, _, _ in _events(caplog)]
    assert 'job.completed' not in names and 'job.retry_scheduled' not in names and 'job.failed' not in names


@pytest.mark.parametrize('unexpected', [False, True])
def test_lost_owner_without_stale_exception_never_reports_completion_or_retry(conn, caplog, unexpected):
    caplog.set_level(logging.INFO)
    job_id = enqueue(conn, 'ingest', {})

    def handler(c, job):
        c.execute("update jobs set locked_by='new-owner',attempts=2 where id=%s", (job.id,))
        c.commit()
        if unexpected:
            raise RuntimeError('late external error')

    run_once(conn, 'owner', {'ingest': handler})
    assert conn.execute('select status,locked_by,attempts from jobs where id=%s', (job_id,)).fetchone() == ('running', 'new-owner', 2)
    names = [name for name, _, _ in _events(caplog)]
    assert not {'job.completed','job.failed','job.retry_scheduled'}.intersection(names)


def test_handler_sukses_menandai_job_selesai(conn):
    seen = []
    job_id = enqueue(conn, "ingest", {"a": 1})

    def handler(c, job):
        seen.append(job.payload)

    assert run_once(conn, "w1", {"ingest": handler}) is True
    assert seen == [{"a": 1}]
    assert (
        conn.execute("select status from jobs where id = %s", (job_id,)).fetchone()[0]
        == "done"
    )


def test_job_error_terminal_menggagalkan_tanpa_retry(conn):
    job_id = enqueue(conn, "ingest", {})

    def handler(c, job):
        raise JobError("SOURCE_UNAVAILABLE", "video privat", terminal=True)

    run_once(conn, "w1", {"ingest": handler})
    row = conn.execute(
        "select status, error_code from jobs where id = %s", (job_id,)
    ).fetchone()
    assert row == ("failed", "SOURCE_UNAVAILABLE")


def test_exception_tak_terduga_menjadi_INTERNAL_dan_dicoba_ulang(conn):
    job_id = enqueue(conn, "ingest", {})

    def handler(c, job):
        raise ValueError("bug tak terduga")

    run_once(conn, "w1", {"ingest": handler})
    row = conn.execute(
        "select status, error_code from jobs where id = %s", (job_id,)
    ).fetchone()
    assert row == ("queued", "INTERNAL")


def test_type_without_registered_handler_stays_queued(conn):
    job_id = enqueue(conn, "ingest", {})
    run_once(conn, "w1", {})
    row = conn.execute(
        "select status, error_code from jobs where id = %s", (job_id,)
    ).fetchone()
    assert row == ("queued", None)


def test_default_handlers_register_thumbnail_preparation():
    assert "prepare_thumbnails" in worker.default_handlers()


def test_run_once_logs_correlated_success(conn, caplog):
    caplog.set_level(logging.INFO)
    job_id = enqueue(conn, "ingest", {})

    assert run_once(conn, "w1", {"ingest": lambda _conn, _job: None}) is True

    events = _events(caplog)
    assert [name for name, _fields, _record in events] == [
        "job.claimed",
        "job.handler.started",
        "job.completed",
    ]
    assert all(fields["job_id"] == job_id for _name, fields, _record in events)
    assert all(fields["worker_id"] == "w1" for _name, fields, _record in events)
    assert events[-1][1]["duration_ms"] >= 0


def test_job_error_logs_retry_schedule(conn, caplog):
    caplog.set_level(logging.INFO)
    enqueue(conn, "ingest", {})

    def handler(_conn, _job):
        raise JobError("INTERNAL", "sensitive detail", reason="PROXY_UNAVAILABLE", http_status=404,
                       phase="browser_egress", response_from="proxy")

    run_once(conn, "w1", {"ingest": handler})

    event = next(item for item in _events(caplog) if item[0] == "job.retry_scheduled")
    assert event[1]["error_code"] == "INTERNAL"
    assert event[1]["reason"] == "PROXY_UNAVAILABLE"
    assert (event[1]["phase"], event[1]["response_from"], event[1]["http_status"]) == ("browser_egress", "proxy", 404)
    assert event[1]["next_attempt"] == 2
    assert event[1]["retry_delay_sec"] == 60
    assert "sensitive detail" not in caplog.text


def test_terminal_error_logs_failed(conn, caplog):
    caplog.set_level(logging.INFO)
    enqueue(conn, "ingest", {})

    def handler(_conn, _job):
        raise JobError("SOURCE_UNAVAILABLE", "private title", terminal=True, reason="SOURCE_UNAVAILABLE",
                       http_status=404, phase="resolve_media", response_from="source")

    run_once(conn, "w1", {"ingest": handler})

    event = next(item for item in _events(caplog) if item[0] == "job.failed")
    assert event[1]["error_code"] == "SOURCE_UNAVAILABLE"
    assert (event[1]["phase"], event[1]["response_from"], event[1]["http_status"]) == ("resolve_media", "source", 404)
    assert "private title" not in caplog.text


def test_unexpected_exception_logs_safe_trace(conn, caplog):
    caplog.set_level(logging.INFO)
    enqueue(conn, "ingest", {})

    def handler(_conn, _job):
        raise ValueError("secret payload")

    run_once(conn, "w1", {"ingest": handler})

    event = next(item for item in _events(caplog) if item[0] == "job.retry_scheduled")
    assert event[1]["error_code"] == "INTERNAL"
    assert event[1]["error_class"] == "ValueError"
    assert event[2].exc_info is None
    assert event[2].safe_trace[-1]["function"] == "handler"
    assert "secret payload" not in caplog.text


def test_heartbeat_logs_only_crossed_milestones(conn, caplog):
    caplog.set_level(logging.INFO)
    enqueue(conn, "ingest", {})

    def handler(c, job):
        for progress in (5, 25, 26, 75, 100, 100):
            heartbeat(c, job.id, progress)

    run_once(conn, "w1", {"ingest": handler})

    progress = [
        fields["progress"]
        for name, fields, _record in _events(caplog)
        if name == "job.progress"
    ]
    assert progress == [0, 25, 50, 75, 100]


def test_job_context_is_cleared_after_run(conn, caplog):
    caplog.set_level(logging.INFO)
    enqueue(conn, "ingest", {})
    run_once(conn, "w1", {"ingest": lambda _conn, _job: None})

    emit(logging.getLogger("test.worker"), "worker.started", worker_id="outside")
    outside = _events(caplog)[-1]
    assert outside[0] == "worker.started"
    assert outside[1] == {"worker_id": "outside"}
