from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import psycopg

from app.job_execution import safe_phase
from app.observability import emit_progress_milestones
from app.retry_policy import RetryDecision, retry_decision

log = logging.getLogger(__name__)

# Backoff eksponensial: percobaan ke-1 → 1 menit, ke-2 → 5 menit, ke-3 → 25 menit.
BACKOFF_BASE_SEC = 60
BACKOFF_FACTOR = 5
LEGACY_JOB_TYPES = ("ingest", "transcribe", "analyze", "prepare_thumbnails", "fetch_segments", "probe_asset", "render_previews")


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
    """Mengambil satu job secara atomik.

    Penguncian baris di subquery adalah syarat kebenaran: tanpa itu lima
    worker yang berebut dua puluh job menghasilkan sekitar 55 klaim, artinya
    job yang sama diproses berkali-kali dan biayanya ditagih berkali-kali.

    `skip locked` sendiri bukan syarat kebenaran — `for update` polos pun aman
    karena Postgres mengevaluasi ulang predikat `status = 'queued'` setelah
    lock dilepas, sehingga baris yang sudah diambil terlewat. Yang diberikan
    `skip locked` adalah throughput: worker tidak saling memblokir menunggu
    giliran, yang penting ketika job berjalan lama.
    """
    row = conn.execute(
        """
        update jobs
           set status = 'running',
               locked_at = now(),
               locked_by = %s,
               attempts = attempts + 1,
               updated_at = now()
         where id = (
             select id from jobs
              where status = 'queued' and run_after <= now()
                and type = any(%s::text[])
              order by priority desc, id
              for update skip locked
              limit 1
         )
        returning id, type, payload, attempts, max_attempts, project_id, user_id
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
    )


def complete_job(conn: psycopg.Connection, job_id: str, *, worker_id: str | None = None, attempt: int | None = None) -> bool:
    row = conn.execute(
        """
        update jobs
           set status = 'done', progress = 100, locked_at = null,
               locked_by = case when status = 'done' then locked_by else null end, updated_at = now()
         where id = %s
           and (%s::text is null or (locked_by = %s and attempts = %s and status in ('running','done')))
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
            (locked_by=%s and attempts=%s and status='running')) for update''',
            (job_id, worker_id, worker_id, attempt)).fetchone()
        if row is None:
            conn.commit()
            return None
        decision = retry_decision(row[0], row[1], terminal=terminal, now=row[4], retry_after=retry_after)
        meta = safe_phase('retry_wait' if decision.status == 'queued' else 'failed', reason, http_status)
        conn.execute('''update jobs set status=%s,run_after=coalesce(%s,run_after),error_code=%s,error_msg=%s,
            locked_at=null,locked_by=null,updated_at=now(),
            execution_meta=%s::jsonb || jsonb_build_object('updated_at',clock_timestamp()) where id=%s''',
            (decision.status, decision.run_after, code, msg[:2000], json.dumps(meta), job_id))
        if row[2] in ('hyperframes_generate', 'hyperframes_render') and decision.status in ('failed', 'dead'):
            settle_hyperframe_failure(conn, row[3]['revision_id'], code, msg)
        conn.commit()
        return decision
    except BaseException:
        conn.rollback()
        raise


def heartbeat(conn: psycopg.Connection, job_id: str, progress: int, *, worker_id: str | None = None, attempt: int | None = None) -> None:
    """Memperbarui progress sekaligus memperpanjang lock.

    Reaper memakai umur lock untuk mendeteksi worker mati, jadi heartbeat
    harus menyegarkannya. Perubahan kolom inilah yang didorong Supabase
    Realtime ke browser.
    """
    conn.execute(
        """
        update jobs
           set progress = greatest(0, least(100, %s)),
               locked_at = now(),
               updated_at = now()
         where id = %s
           and (%s::text is null or (locked_by = %s and attempts = %s and status = 'running'))
        """,
        (progress, job_id, worker_id, worker_id, attempt),
    )
    conn.commit()
    emit_progress_milestones(log, progress)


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
