import subprocess
import sys
import time
from dataclasses import replace
from functools import partial
from threading import Event

import psycopg
import pytest

from app.attempt_supervision import AttemptResult, supervise_attempt
from app import worker
from app import attempt_supervision
from app.errors import StaleAttempt
from app.job_execution import lock_attempt
from app.queue import claim_job, enqueue
from app.reaper import reap_stale_jobs
from app.session_resources import process_identity
from tests.conftest import new_conn


def _blocked():
    time.sleep(60)


def _blocked_job(_job):
    _blocked()


def test_blocked_process_stops_and_next_attempt_can_run():
    started = time.monotonic()
    result = supervise_attempt(_blocked, (), 0.3)
    assert result.reason == "timed_out"
    assert result.stopped
    assert time.monotonic() - started < 8
    assert supervise_attempt(time.sleep, (0,), 8).reason == "finished"


def _block_heartbeat(marker):
    marker.write_text("started", encoding="utf-8")
    time.sleep(19)
    return True


def test_stalled_renewal_preserves_cleanup_deadline(tmp_path):
    marker = tmp_path / "renewal-started"
    started = time.monotonic()
    result = supervise_attempt(_blocked, (), 11, renew=partial(_block_heartbeat, marker))
    elapsed = time.monotonic() - started

    assert marker.is_file(), "the heartbeat must stall during the active job"
    assert result.reason == "timed_out"
    assert result.stopped
    assert elapsed <= 26
    assert supervise_attempt(time.sleep, (0,), 8).reason == "finished"


def test_unacknowledged_renewal_stops_job_before_the_lease_can_be_reclaimed(tmp_path, monkeypatch):
    marker = tmp_path / "unacknowledged"
    monkeypatch.setattr(attempt_supervision, "RENEWAL_INTERVAL_SECONDS", 3)
    monkeypatch.setattr(attempt_supervision, "RENEWAL_ACK_TIMEOUT_SECONDS", 2, raising=False)
    started = time.monotonic()

    result = supervise_attempt(time.sleep, (60,), 12, renew=partial(_block_heartbeat, marker))

    assert marker.is_file()
    assert result == AttemptResult("lease_lost", True)
    assert time.monotonic() - started < 10


def _run_detached_child(marker):
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"], start_new_session=True)
    marker.write_text(str(child.pid), encoding="utf-8")
    _blocked()


@pytest.mark.skipif(sys.platform != "linux", reason="Linux process groups")
def test_cancellation_stops_detached_descendant(tmp_path):
    marker = tmp_path / "descendant"
    result = supervise_attempt(_run_detached_child, (marker,), 8, cancelled=marker.is_file)
    assert result == AttemptResult("cancelled", True)
    assert process_identity(int(marker.read_text(encoding="utf-8"))) is None


def test_supervisor_settles_timeout_and_claims_the_next_waiting_job(conn, monkeypatch):
    first = enqueue(conn, 'analyze', {})
    second = enqueue(conn, 'analyze', {})
    job = claim_job(conn, 'worker')
    assert job.id == first
    monkeypatch.setattr(worker, '_execute_job', _blocked_job)
    worker._supervise_job(conn, replace(job, remaining_seconds=0.3), ('analyze',), ('analyze',), Event())
    assert conn.execute("select status,error_code from jobs where id=%s", (first,)).fetchone() == (
        'queued', 'JOB_EXECUTION_TIMEOUT',
    )
    assert claim_job(conn, 'worker').id == second


def test_expired_lease_fences_python_publication_even_with_fresh_heartbeat(conn):
    job_id = enqueue(conn, "ingest", {})
    original = claim_job(conn, "worker-1")
    conn.execute("update jobs set worker_deadline_at=now()-interval '1 second' where id=%s", (job_id,))
    conn.commit()
    try:
        lock_attempt(conn, original)
    except StaleAttempt:
        conn.rollback()
    else:
        raise AssertionError("A worker published after its deadline")
    assert reap_stale_jobs(conn, supported_types=("ingest",)) == 1
    assert conn.execute("select status,error_code from jobs where id=%s", (job_id,)).fetchone() == (
        "queued", "JOB_EXECUTION_TIMEOUT",
    )


def test_renewal_requires_the_original_claim_and_only_refreshes_its_lane(conn, monkeypatch):
    monkeypatch.setattr(worker, "_connect", new_conn)
    job_id = enqueue(conn, "analyze", {})
    job = claim_job(conn, "worker")
    assert job.id == job_id
    assert not worker._renew_claim(replace(job, deadline_at=None), ("analyze",), ("analyze",))
    assert not worker._renew_claim(replace(job, attempts=job.attempts + 1), ("analyze",), ("analyze",))
    assert not worker._renew_claim(replace(job, worker_id="other"), ("analyze",), ("analyze",))
    assert conn.execute("select count(*) from worker_capacity").fetchone() == (0,)
    assert worker._renew_claim(job, ("analyze",), ("analyze",))
    row = conn.execute("""select j.worker_deadline_at, c.reported_at >= j.locked_at
        from jobs j join worker_capacity c on c.worker_id=j.locked_by where j.id=%s""", (job_id,)).fetchone()
    assert row == (job.deadline_at, True)


@pytest.mark.parametrize(("timeouts", "connections", "renewed"), [(1, 2, True), (3, 3, False)])
def test_renewal_retries_transient_connection_timeouts_within_budget(conn, monkeypatch, timeouts, connections, renewed):
    job_id = enqueue(conn, "transcribe", {})
    job = claim_job(conn, "worker")
    assert job.id == job_id
    attempts = []

    def delayed_connect():
        attempts.append(None)
        if len(attempts) <= timeouts:
            raise psycopg.errors.ConnectionTimeout("temporary database connection timeout")
        return new_conn()

    monkeypatch.setattr(worker, "_connect", delayed_connect)
    monkeypatch.setattr(worker.time, "sleep", lambda _: None)

    assert worker._renew_claim(job, ("transcribe",), ("transcribe",)) is renewed
    assert len(attempts) == connections
    actual = conn.execute("select worker_deadline_at from jobs where id=%s", (job_id,)).fetchone()
    assert actual == (job.deadline_at,)


def test_reaper_schedules_one_retry_after_supervisor_loses_database(conn, monkeypatch):
    first = enqueue(conn, "analyze", {})
    second = enqueue(conn, "analyze", {})
    job = claim_job(conn, "worker")
    assert job.id == first
    conn.execute("update jobs set worker_deadline_at=now()-interval '1 second' where id=%s", (first,))
    conn.commit()
    monkeypatch.setattr(worker, "_execute_job", _blocked_job)
    disconnected = new_conn()
    disconnected.close()

    with pytest.raises(psycopg.Error):
        worker._supervise_job(disconnected, replace(job, remaining_seconds=0.3), ("analyze",), ("analyze",), Event())

    assert reap_stale_jobs(conn, supported_types=("analyze",)) == 1
    status = conn.execute("select status,attempts,run_after from jobs where id=%s", (first,)).fetchone()
    assert status[:2] == ("queued", 1)
    assert reap_stale_jobs(conn, supported_types=("analyze",)) == 0
    assert conn.execute("select status,attempts,run_after from jobs where id=%s", (first,)).fetchone() == status
    assert claim_job(conn, "worker").id == second


def test_worker_recycles_before_settlement_if_cleanup_is_unconfirmed(conn, monkeypatch):
    enqueue(conn, "analyze", {})
    job = claim_job(conn, "worker")
    monkeypatch.setattr(worker, "supervise_attempt", lambda *args, **kwargs: AttemptResult("timed_out", False))
    monkeypatch.setattr(worker.os, "_exit", pytest.exit)
    with pytest.raises(pytest.exit.Exception):
        worker._supervise_job(None, job, ("analyze",), ("analyze",), Event())
