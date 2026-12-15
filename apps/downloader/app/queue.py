from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import psycopg
from psycopg.types.json import Jsonb

from app.job_execution import safe_phase
from app.observability import emit_progress_milestones
from app.retry_policy import RetryDecision, retry_decision

log = logging.getLogger(__name__)

# Backoff eksponensial: percobaan ke-1 → 1 menit, ke-2 → 5 menit, ke-3 → 25 menit.
BACKOFF_BASE_SEC = 60
BACKOFF_FACTOR = 5
LEGACY_JOB_TYPES = ("ingest", "transcribe", "analyze", "prepare_thumbnails", "fetch_segments", "probe_asset", "render_previews")
PYTHON_JOB_TYPES = LEGACY_JOB_TYPES + ("hyperframes_generate", "hyperframes_layers")
RENDER_JOB_TYPES = ("hyperframes_validate", "hyperframes_render", "hyperframes_export")


@dataclass(frozen=True)
class Job:
    id: str
    type: str
    payload: dict[str, Any]
    attempts: int
    max_attempts: int
    project_id: str | None
    user_id: str | None
    worker_id: str | None = None
    remaining_seconds: float = 0
    timeout_seconds: int = 0
    queue_wait_ms: int = 0
    deadline_at: datetime | None = None
    supervisor_renews: bool = False


def enqueue(
    conn: psycopg.Connection,
    type: str,
    payload: dict[str, Any],
    *,
    user_id: str | None = None,
    project_id: str | None = None,
    priority: int = 0,
) -> str:
    row = conn.execute(
        """
        insert into jobs (type, payload, user_id, project_id, priority)
        values (%s, %s::jsonb, %s, %s, %s)
        returning id
        """,
        (type, json.dumps(payload), user_id, project_id, priority),
    ).fetchone()
    conn.commit()
    return str(row[0])


def claim_job(conn: psycopg.Connection, worker_id: str, supported_types: tuple[str, ...] | None = None) -> Job | None:
    """Claim one job and its share of feature capacity in the same transaction."""
    row = conn.execute(
        """
        select id,type,payload,attempts,max_attempts,project_id,user_id,
          extract(epoch from worker_deadline_at-clock_timestamp()), worker_deadline_seconds(type), worker_wait_ms,
          worker_deadline_at
        from claim_worker_job(%s,%s::text[])
        """,
        (worker_id, list(LEGACY_JOB_TYPES if supported_types is None else supported_types)),
    ).fetchone()
    conn.commit()
    if row is None:
        return None
    return Job(
        id=str(row[0]),
        type=row[1],
        payload=row[2],
        attempts=row[3],
        max_attempts=row[4],
        project_id=str(row[5]) if row[5] else None,
        user_id=str(row[6]) if row[6] else None,
        worker_id=worker_id,
        remaining_seconds=float(row[7]),
        timeout_seconds=row[8],
        queue_wait_ms=row[9],
        deadline_at=row[10],
    )


def defer_job(conn: psycopg.Connection, job: Job) -> bool:
    row = conn.execute("select * from defer_worker_job(%s,%s,%s)",
                       (job.id, job.worker_id, job.attempts)).fetchone()
    conn.commit()
    return row is not None


def complete_job(conn: psycopg.Connection, job_id: str, *, worker_id: str | None = None, attempt: int | None = None) -> bool:
    row = conn.execute(
        """
        update jobs
           set status = 'done', progress = 100, locked_at = null,
               locked_by = case when status = 'done' then locked_by else null end, updated_at = now()
         where id = %s
           and (%s::text is null or (locked_by = %s and attempts = %s and status in ('running','done')))
           and (status='done' or worker_deadline_at is null or worker_deadline_at > clock_timestamp())
        returning id
        """,
        (job_id, worker_id, worker_id, attempt),
    ).fetchone()
    conn.commit()
    return row is not None


def fail_job(
    conn: psycopg.Connection, job_id: str, code: str, msg: str, terminal: bool,
    *, worker_id: str | None = None, attempt: int | None = None,
    reason: str | None = None, http_status: int | None = None,
    retry_after: datetime | None = None,
) -> RetryDecision | None:
    """Job terminal langsung gagal.

    Job non-terminal dijadwalkan ulang dengan backoff sampai max_attempts
    terlampaui, lalu menjadi 'dead'.
    """
    try:
        row = conn.execute('''select attempts,max_attempts,type,payload,clock_timestamp()
            from jobs where id=%s and (%s::text is null or
            (locked_by=%s and attempts=%s and status='running'))
            and (worker_deadline_at is null or worker_deadline_at > clock_timestamp()) for update''',
            (job_id, worker_id, worker_id, attempt)).fetchone()
        if row is None:
            conn.commit()
            return None
        decision = retry_decision(row[0], row[1], terminal=terminal, now=row[4], retry_after=retry_after)
        meta = safe_phase('retry_wait' if decision.status == 'queued' else 'failed', reason, http_status)
        conn.execute('''update jobs set status=%s,run_after=coalesce(%s,run_after),error_code=%s,error_msg=%s,
            locked_at=null,locked_by=null,updated_at=clock_timestamp(),queue_checkpoint=0,worker_queue_ready_at=null,
            execution_meta=%s::jsonb || jsonb_build_object('updated_at',clock_timestamp()) where id=%s''',
            (decision.status, decision.run_after, code, msg[:2000], json.dumps(meta), job_id))
        if decision.status in ('failed', 'dead'):
            settle_hyperframe_job_failure(conn, row[2], row[3], code, msg)
        conn.commit()
        return decision
    except BaseException:
        conn.rollback()
        raise


def heartbeat(conn: psycopg.Connection, job_id: str, progress: int, *, worker_id: str | None = None, attempt: int | None = None) -> bool:
    """Memperbarui progress sekaligus memperpanjang lock.

    Reaper memakai umur lock untuk mendeteksi worker mati, jadi heartbeat
    harus menyegarkannya. Perubahan kolom inilah yang didorong Supabase
    Realtime ke browser.
    """
    row = conn.execute(
        """
        update jobs
           set progress = greatest(0, least(100, %s)),
               locked_at = now(),
               updated_at = now()
         where id = %s
           and (%s::text is null or (locked_by = %s and attempts = %s and status = 'running'))
           and (worker_deadline_at is null or worker_deadline_at > clock_timestamp())
        returning id
        """,
        (progress, job_id, worker_id, worker_id, attempt),
    ).fetchone()
    conn.commit()
    if row:
        emit_progress_milestones(log, progress)
    return row is not None


def settle_hyperframe_job_failure(conn: psycopg.Connection, job_type: str, payload: dict, code: str, message: str) -> None:
    if job_type in ("hyperframes_generate", "hyperframes_validate", "hyperframes_render"):
        settle_hyperframe_failure(conn, payload["revision_id"], code, message)
    elif job_type == "hyperframes_export":
        conn.execute("""update hyperframe_exports set status='failed',error_message=%s
            where id=%s and attempt=%s and status in ('queued','rendering')""",
                     (message[:1500], payload["export_id"], payload["attempt"]))
    elif job_type == "hyperframes_layers":
        from app.hyperframes.layer_state import release_prepared

        run_id = payload["run_id"]
        revision_id = payload["revision_id"]
        current = conn.execute("select project_id, request from hyperframe_layer_runs where id=%s", (run_id,)).fetchone()
        if not current:
            return
        scene_run = current[1]["mode"] == "scene"
        if scene_run:
            conn.execute("select project_id from hyperframe_projects where project_id=%s for update", (current[0],))
        run = conn.execute("""update hyperframe_layer_runs set status='failed',error_message=%s
            where id=%s and status in ('queued','running') returning id""", (message[:1500], run_id)).fetchone()
        if not run:
            return
        document, pending, touched = conn.execute("""select document,pending,touched_layers from hyperframe_layer_scenes
            where revision_id=%s for update""", (revision_id,)).fetchone()
        pending = [{**part, "status": "failed"} if part.get("runId") == run_id else part for part in pending]
        pending = release_prepared(document, pending, touched)
        conn.execute("""update hyperframe_layer_scenes set
            state=case when %s then 'failed' else state end, error_message=%s, sequence=sequence+1,
            document=%s,pending=%s,updated_at=now() where revision_id=%s""",
                     (scene_run, message[:1500], Jsonb(document), Jsonb(pending), revision_id))
        if scene_run:
            conn.execute("update hyperframe_projects set active_revision_id=null where active_revision_id=%s", (revision_id,))


def settle_hyperframe_failure(conn: psycopg.Connection, revision_id: str, code: str, message: str) -> None:
    conn.execute(
        """update hyperframe_revisions set
             source_status = case when source_status = 'ready' then 'ready' else 'failed' end,
             render_status = case when render_status = 'ready' then 'ready' else 'failed' end,
             error_code = %s, error_message = %s, updated_at = now()
           where id = %s and render_status <> 'ready'""",
        (code, message[:1500], revision_id),
    )
    conn.execute("update hyperframe_projects set active_revision_id = null, updated_at = now() where active_revision_id = %s", (revision_id,))
    conn.execute("update hyperframe_revision_inputs set hold_until = null where revision_id = %s", (revision_id,))
