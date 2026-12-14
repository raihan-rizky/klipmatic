import time
from dataclasses import replace
from threading import Event

from app.attempt_supervision import supervise_attempt
from app import worker
from app.errors import StaleAttempt
from app.job_execution import lock_attempt
from app.queue import claim_job, enqueue
from app.reaper import reap_stale_jobs


def _blocked():
    time.sleep(60)


def _blocked_job(_job):
    _blocked()


def _completed():
    pass


def test_blocked_process_stops_and_next_attempt_can_run():
    started = time.monotonic()
    result = supervise_attempt(_blocked, (), 0.3)
    assert result.reason == "timed_out"
    assert result.stopped
    assert time.monotonic() - started < 8
    assert supervise_attempt(_completed, (), 5).reason == "finished"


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
