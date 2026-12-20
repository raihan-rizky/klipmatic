from __future__ import annotations

import logging
import time

import psycopg

from app.observability import elapsed_ms, emit
from app.storage import Storage
from app.queue import PYTHON_JOB_TYPES, RENDER_JOB_TYPES

log = logging.getLogger(__name__)


def reap_stale_jobs(conn: psycopg.Connection, older_than_sec: int = 300, *,
                    supported_types: tuple[str, ...] = PYTHON_JOB_TYPES + RENDER_JOB_TYPES) -> int:
    started = time.monotonic()
    try:
        from app.hyperframes.personal_stream import sweep_handoffs
        sweep_handoffs(conn)
        rows = conn.execute(
            "select * from recover_worker_jobs(%s::text[],%s)",
            (list(supported_types), older_than_sec),
        ).fetchall()
        # Only terminal evidence can settle a stranded reservation. The
        # same trigger handles ordinary completions, failures and recovery.
        conn.execute("""
            update hyperframe_layer_runs r set status=r.status from generation_usage u
            where u.run_id=r.id and u.status='held' and r.status in ('done','failed')
        """)
        conn.commit()
    except Exception as error:
        conn.rollback()
        emit(
            log,
            "reaper.jobs.failed",
            level=logging.ERROR,
            operation="stale_jobs",
            error_class=type(error).__name__,
            duration_ms=elapsed_ms(started),
        )
        raise
    for job_id, project_id, kind, owner, attempt, code, status, retry_at in rows:
        emit(log, "job.execution_timed_out" if code == "JOB_EXECUTION_TIMEOUT" else "job.worker_lost",
             level=logging.WARNING, service="media-worker", job_id=str(job_id), project_id=project_id and str(project_id),
             job_type=kind, worker_id=owner, attempt=attempt, error_code=code, status=status,
             retry_at=retry_at.isoformat() if retry_at else None)
    count = len(rows)
    emit(
        log,
        "reaper.jobs.completed",
        operation="stale_jobs",
        reaped_count=count,
        duration_ms=elapsed_ms(started),
    )
    return count


def recover_queue_waits(conn: psycopg.Connection, supported_types: tuple[str, ...]) -> None:
    rows = conn.execute("""select q.*, a.available, a.state, a.active_count
        from worker_queue_checkpoint(%s::text[]) q cross join lateral worker_availability(q.job_type) a""",
        (list(supported_types),)).fetchall()
    conn.commit()
    for job_id, project_id, kind, minute, available, state, active in rows:
        emit(log, "job.queue_checkpoint", service="media-worker", job_id=str(job_id),
             project_id=project_id and str(project_id), job_type=kind, wait_minute=minute,
             available_slots=available, active_count=active, feature_limit=3, status=state)


def reap_expired_media_assets(
    conn: psycopg.Connection, storage: Storage, *, limit: int = 100
) -> int:
    """Delete expired uploads and abandon uploads left incomplete for one hour."""
    started = time.monotonic()
    try:
        rows = conn.execute(
            """
            select id, storage_key
              from media_assets
             where source = 'upload'
               and not exists (
                 select 1 from hyperframe_revision_inputs hri
                  where hri.asset_id = media_assets.id and hri.snapshot_key is null and hri.hold_until > now()
               )
               and status <> 'expired'
               and (
                 expires_at <= now()
                 or (status = 'uploading' and created_at <= now() - interval '1 hour')
               )
             order by expires_at, created_at, id
             for update skip locked
             limit %s
            """,
            (limit,),
        ).fetchall()
        for asset_id, storage_key in rows:
            storage.delete(str(storage_key))
            conn.execute(
                """
                update media_assets
                   set status = 'expired', expires_at = now(), updated_at = now()
                 where id = %s and status <> 'expired'
                """,
                (asset_id,),
            )
        conn.commit()
    except Exception as error:
        emit(
            log,
            "reaper.assets.failed",
            level=logging.ERROR,
            operation="expired_assets",
            error_class=type(error).__name__,
            duration_ms=elapsed_ms(started),
        )
        raise
    count = len(rows)
    emit(
        log,
        "reaper.assets.completed",
        operation="expired_assets",
        reaped_count=count,
        duration_ms=elapsed_ms(started),
    )
    return count
