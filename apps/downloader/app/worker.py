from __future__ import annotations

import logging
import os
import signal
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import datetime, timezone
from functools import partial
from uuid import uuid4

import psycopg

from app.attempt_supervision import supervise_attempt
from app.errors import JobDeferred, JobError, StaleAttempt
from app.observability import (
    bind_context,
    configure_logging,
    elapsed_ms,
    emit,
    reset_context,
    reset_progress_milestones,
)
from app.queue import (
    Job,
    PYTHON_JOB_TYPES,
    claim_job,
    complete_job,
    defer_job,
    fail_job,
)
from app.reaper import reap_expired_media_assets, reap_stale_jobs, recover_queue_waits
from app.retry_policy import RETRY_DELAY_SECONDS
from app.session_resources import available_memory, ensure_capacity
from app.source_runtime import source_limits, validate_source_runtime
from app.transcription_checkpoints import reap_expired_transcription_checkpoints

log = logging.getLogger(__name__)

Handler = Callable[[psycopg.Connection, Job], None]
SOURCE_JOBS = {"ingest", "prepare_thumbnails", "fetch_segments", "render_previews", "render_candidate_preview"}


def run_once(
    conn: psycopg.Connection, worker_id: str, handlers: dict[str, Handler]
) -> bool:
    """Memproses paling banyak satu job. True bila ada job yang diproses."""
    job = claim_job(conn, worker_id, tuple(handlers))
    if job is None:
        return False
    return run_claimed(conn, job, handlers)


def run_claimed(conn: psycopg.Connection, job: Job, handlers: dict[str, Handler]) -> bool:
    worker_id = job.worker_id
    started = time.monotonic()
    token = bind_context(
        service="media-worker",
        worker_id=worker_id,
        job_id=job.id,
        job_type=job.type,
        project_id=job.project_id,
        attempt=job.attempts,
    )
    reset_progress_milestones()
    try:
        emit(log, "job.claimed", queue_wait_ms=job.queue_wait_ms, timeout_sec=job.timeout_seconds)
        handler = handlers.get(job.type)
        if handler is None:
            fail_job(
                conn,
                job.id,
                "INTERNAL",
                f"handler tidak terdaftar: {job.type}",
                terminal=True,
            )
            emit(
                log,
                "job.failed",
                level=logging.ERROR,
                error_code="INTERNAL",
                duration_ms=elapsed_ms(started),
            )
            return True

        emit(log, "job.handler.started", timeout_sec=job.timeout_seconds)
        handler(conn, job)
        completed = complete_job(conn, job.id, worker_id=worker_id, attempt=job.attempts)
        emit(log, 'job.completed' if completed else 'job.lease_lost', duration_ms=elapsed_ms(started))
    except JobDeferred:
        emit(log, 'job.deferred', duration_ms=elapsed_ms(started))
    except StaleAttempt:
        conn.rollback()
        emit(log, 'job.lease_lost', duration_ms=elapsed_ms(started))
    except JobError as error:
        conn.rollback()
        failure_fields = {key: value for key, value in {
            "error_code": error.code, "reason": error.reason, "phase": error.phase,
            "http_status": error.http_status, "response_from": error.response_from,
        }.items() if value is not None}
        if error.waits_for_capacity:
            deferred = defer_job(conn, job, retry_after=error.retry_after)
            emit(log, 'job.capacity_wait' if deferred else 'job.lease_lost',
                 duration_ms=elapsed_ms(started), **failure_fields)
            return True
        decision = fail_job(
            conn,
            job.id,
            error.code,
            str(error),
            terminal=error.terminal,
            worker_id=worker_id,
            attempt=job.attempts,
            reason=error.reason,
            http_status=error.http_status,
            retry_after=error.retry_after,
        )
        if decision is None:
            emit(log, 'job.lease_lost', duration_ms=elapsed_ms(started))
            return True
        terminal = decision.status != 'queued'
        if terminal:
            emit(
                log,
                "job.failed",
                level=logging.WARNING,
                duration_ms=elapsed_ms(started),
                **failure_fields,
            )
        else:
            emit(
                log,
                "job.retry_scheduled",
                level=logging.WARNING,
                next_attempt=job.attempts + 1,
                retry_delay_sec=max(RETRY_DELAY_SECONDS, round((decision.run_after - datetime.now(timezone.utc)).total_seconds())),
                retry_at=decision.run_after.isoformat(),
                duration_ms=elapsed_ms(started),
                **failure_fields,
            )
    except Exception as error:  # noqa: BLE001 - last-resort worker boundary
        conn.rollback()
        decision = fail_job(conn, job.id, "INTERNAL", "The worker could not complete this job.", terminal=False, worker_id=worker_id, attempt=job.attempts)
        if decision is None:
            emit(log, 'job.lease_lost', duration_ms=elapsed_ms(started))
            return True
        terminal = decision.status != 'queued'
        fields: dict[str, object] = {
            "error_code": "INTERNAL",
            "error_class": type(error).__name__,
            "duration_ms": elapsed_ms(started),
        }
        if not terminal:
            fields["next_attempt"] = job.attempts + 1
            fields["retry_delay_sec"] = RETRY_DELAY_SECONDS
            fields["retry_at"] = decision.run_after.isoformat()
        emit(
            log,
            "job.failed" if terminal else "job.retry_scheduled",
            level=logging.ERROR,
            exception=error,
            **fields,
        )
    finally:
        reset_context(token)
    return True


def default_handlers() -> dict[str, Handler]:
    # Diimpor di dalam fungsi: handler menarik boto3, httpx, dan yt-dlp,
    # sementara run_once diuji dengan handler suntikan tanpa perlu semua itu.
    from app.handlers.analyze import handle_analyze
    from app.handlers.fetch_segments import handle_fetch_segments
    from app.handlers.generate_hyperframes import handle_generate_hyperframes
    from app.hyperframes.layer_generation import handle_layer_generation
    from app.handlers.ingest import handle_ingest
    from app.handlers.prepare_thumbnails import handle_prepare_thumbnails
    from app.handlers.probe_asset import handle_probe_asset
    from app.handlers.render_previews import handle_render_previews
    from app.handlers.transcribe import handle_transcribe

    return {
        "ingest": handle_ingest,
        "transcribe": handle_transcribe,
        "analyze": handle_analyze,
        "prepare_thumbnails": handle_prepare_thumbnails,
        "fetch_segments": handle_fetch_segments,
        "probe_asset": handle_probe_asset,
        "render_previews": handle_render_previews,
        "render_candidate_preview": handle_render_previews,
        "hyperframes_generate": handle_generate_hyperframes,
        "hyperframes_layers": handle_layer_generation,
    }


def _connect():
    return psycopg.connect(os.environ["DATABASE_URL"], prepare_threshold=None, connect_timeout=5,
                           keepalives_idle=5, keepalives_interval=3, keepalives_count=2,
                           options="-c statement_timeout=10000 -c lock_timeout=3000")

def _execute_job(job: Job) -> None:
    configure_logging()
    with _connect() as conn:
        run_claimed(conn, replace(job, supervisor_renews=True), default_handlers())

def _report_capacity(conn, owner, kinds, eligible, *, ready=True):
    blocked = [kind for kind in kinds if kind not in eligible]
    conn.execute("select report_worker_capacity(%s,%s::text[],null,%s,%s::text[])",
                 (owner, list(kinds), ready, blocked))
    conn.commit()


def _connect_for_renewal() -> psycopg.Connection:
    # Two short retries fit inside the supervisor's renewal acknowledgement deadline.
    for _ in range(2):
        try:
            return _connect()
        except psycopg.errors.ConnectionTimeout:
            time.sleep(1)
    return _connect()


def _renew_claim(job: Job, kinds: tuple[str, ...], eligible: tuple[str, ...]) -> bool:
    try:
        with _connect_for_renewal() as conn:
            row = conn.execute("""update jobs set locked_at=clock_timestamp(), updated_at=clock_timestamp()
                where id=%s and locked_by=%s and attempts=%s and status='running'
                  and worker_deadline_at=%s and worker_deadline_at > clock_timestamp() returning id""",
                (job.id, job.worker_id, job.attempts, job.deadline_at)).fetchone()
            if row is None:
                return False
            _report_capacity(conn, job.worker_id, kinds, eligible)
            return True
    except psycopg.Error as error:
        configure_logging()
        emit(log, "job.renewal.failed", level=logging.ERROR, service="media-worker",
             worker_id=job.worker_id, job_id=job.id, job_type=job.type, project_id=job.project_id,
             attempt=job.attempts, error_class=type(error).__name__)
        return False


def _supervise_job(conn, job, kinds, eligible, stop):
    started = time.monotonic()
    renew = partial(_renew_claim, job, kinds, eligible)
    result = supervise_attempt(_execute_job, (job,), job.remaining_seconds, renew=renew, cancelled=stop.is_set)
    if result.reason == "finished" and result.stopped:
        return
    token = bind_context(service="media-worker", worker_id=job.worker_id, job_id=job.id,
                         job_type=job.type, project_id=job.project_id, attempt=job.attempts)
    try:
        if not result.stopped:
            emit(log, "worker.cleanup.failed", level=logging.ERROR, error_code="BROWSER_CLEANUP",
                 reason=result.reason, duration_ms=elapsed_ms(started))
            os._exit(1)
        if result.reason == "lease_lost":
            emit(log, "job.lease_lost", duration_ms=elapsed_ms(started))
            return
        if result.reason == "timed_out":
            emit(log, "job.execution_timed_out", level=logging.WARNING, error_code="JOB_EXECUTION_TIMEOUT",
                 timeout_sec=job.timeout_seconds, duration_ms=elapsed_ms(started))
        exit_row = conn.execute("""select status,run_after from settle_worker_job(%s,'JOB_EXECUTION_TIMEOUT',%s,%s,%s)""",
            (job.id, job.worker_id, job.attempts, result.reason == "timed_out")).fetchone()
        conn.commit()
        if exit_row:
            emit(log, "job.timeout_settled", level=logging.WARNING, error_code="JOB_EXECUTION_TIMEOUT",
                 timeout_sec=job.timeout_seconds, duration_ms=elapsed_ms(started), status=exit_row[0],
                 retry_at=exit_row[1].isoformat() if exit_row[0] == "queued" else None)
        elif result.reason in ("cancelled", "crashed"):
            decision = fail_job(conn, job.id, "WORKER_LOST", "Proses terputus sebelum selesai.", terminal=False,
                                worker_id=job.worker_id, attempt=job.attempts)
            emit(log, "job.worker_lost", level=logging.WARNING, error_code="WORKER_LOST",
                 status=decision.status if decision else None, duration_ms=elapsed_ms(started))
        else:
            emit(log, "job.lease_lost", duration_ms=elapsed_ms(started))
    except psycopg.Error as error:
        emit(log, "job.settlement.failed", level=logging.ERROR, reason=result.reason,
             error_class=type(error).__name__, duration_ms=elapsed_ms(started))
        raise
    finally:
        reset_context(token)

def _claim_loop(owner, kinds, stop, poll):
    next_error = 0.0
    while not stop.is_set():
        try:
            with _connect() as conn:
                last_report = 0.0
                last_eligible = None
                while not stop.is_set():
                    eligible = kinds
                    if SOURCE_JOBS.intersection(kinds):
                        try:
                            ensure_capacity(source_limits())
                        except JobError:
                            eligible = tuple(kind for kind in kinds if kind not in SOURCE_JOBS)
                    now = time.monotonic()
                    if eligible != last_eligible or now >= last_report + 10:
                        _report_capacity(conn, owner, kinds, eligible)
                        last_report = now
                        last_eligible = eligible
                    job = claim_job(conn, owner, eligible)
                    if job:
                        _supervise_job(conn, job, kinds, eligible, stop)
                    else:
                        stop.wait(poll)
                _report_capacity(conn, owner, kinds, (), ready=False)
        except psycopg.Error as error:
            now = time.monotonic()
            if now >= next_error:
                emit(log, "worker.claim.failed", level=logging.ERROR, service="media-worker",
                     worker_id=owner, error_class=type(error).__name__)
                next_error = now + 30
            stop.wait(poll)

def main() -> None:
    from app.storage import storage_from_env

    configure_logging()
    try:
        validate_source_runtime(check_capacity=False)
    except JobError as error:
        emit(log, "worker.startup.failed", service="media-worker", level=logging.ERROR,
             error_code=error.code, reason=error.reason)
        raise
    worker_id = os.environ.get("WORKER_ID", "worker-1") + "-" + uuid4().hex[:12]
    poll = float(os.environ.get("WORKER_POLL_INTERVAL_SEC", "2"))
    lanes = max(1, min(3, int(os.environ.get("WORKER_CONCURRENCY", "3"))))
    media_lanes = max(1, min(lanes, available_memory() // source_limits().pss_bytes))
    light_jobs = tuple(kind for kind in PYTHON_JOB_TYPES if kind not in SOURCE_JOBS)
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    emit(log, "worker.started", service="media-worker", worker_id=worker_id, available_slots=lanes)

    storage = storage_from_env()
    next_assets = 0.0
    with ThreadPoolExecutor(max_workers=lanes) as pool:
        running = [pool.submit(_claim_loop, f"{worker_id}:{lane}", PYTHON_JOB_TYPES if lane < media_lanes else light_jobs, stop, poll)
                   for lane in range(lanes)]
        try:
            while not stop.is_set():
                for lane in running:
                    if lane.done():
                        lane.result()
                try:
                    with _connect() as conn:
                        reap_stale_jobs(conn, supported_types=PYTHON_JOB_TYPES)
                        recover_queue_waits(conn, PYTHON_JOB_TYPES)
                        if time.monotonic() >= next_assets:
                            reap_expired_media_assets(conn, storage)
                            reap_expired_transcription_checkpoints(conn)
                            next_assets = time.monotonic() + 3600
                except Exception as error:
                    emit(log, "worker.recovery.failed", service="media-worker", worker_id=worker_id,
                         level=logging.ERROR, error_class=type(error).__name__)
                stop.wait(15)
        finally:
            stop.set()


if __name__ == "__main__":
    main()
