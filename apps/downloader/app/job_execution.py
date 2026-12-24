"""Fenced source state; only categorical execution metadata may be public."""
from __future__ import annotations

import json
import re
from typing import TYPE_CHECKING

from app.errors import JobError, StaleAttempt

if TYPE_CHECKING:
    import psycopg

    from app.queue import Job

PHASES = frozenset({'preparing', 'resolving', 'captions', 'downloading', 'transcribing',
                    'analyzing', 'previews', 'retry_wait', 'failed', 'completed'})


def safe_phase(phase: str, reason: str | None = None, http_status: int | None = None) -> dict:
    if phase not in PHASES or (reason is not None and not re.fullmatch(r'[A-Z][A-Z0-9_]{0,63}', reason)):
        raise ValueError('Invalid execution category')
    if http_status is not None and (type(http_status) is not int or not 100 <= http_status <= 599):
        raise ValueError('Invalid HTTP status')
    meta = {'phase': phase}
    if reason is not None:
        meta['reason'] = reason
    if http_status is not None:
        meta['http_status'] = http_status
    return meta


def lock_attempt(conn: psycopg.Connection, job: Job, *, allow_done: bool = False) -> str:
    row = conn.execute("""select status,locked_by,attempts from jobs where id=%s
        and (status='done' or worker_deadline_at is null or worker_deadline_at > clock_timestamp()) for update""", (job.id,)).fetchone()
    if (not job.worker_id or not row or row[1] != job.worker_id or row[2] != job.attempts
            or row[0] not in (('running', 'done') if allow_done else ('running',))):
        raise StaleAttempt('Job lease is no longer owned')
    return row[0]


def record_phase(conn: psycopg.Connection, job: Job, phase: str, *,
                 reason: str | None = None, http_status: int | None = None) -> None:
    meta = safe_phase(phase, reason, http_status)
    try:
        lock_attempt(conn, job)
        conn.execute("update jobs set execution_meta=%s::jsonb || jsonb_build_object('updated_at',clock_timestamp()), updated_at=now() where id=%s",
                     (json.dumps(meta), job.id))
        conn.commit()
    except BaseException:
        conn.rollback()
        raise


SOURCE_LEASE_LIMIT = 6


def record_egress(conn: psycopg.Connection, job: Job, fingerprint: str) -> None:
    if not re.fullmatch(r'[a-f0-9]{64}', fingerprint):
        raise ValueError('Invalid egress fingerprint')
    try:
        lock_attempt(conn, job)
        row = conn.execute('select fingerprints from download_session_state where job_id=%s', (job.id,)).fetchone()
        history = list(row[0]) if row else []
        if fingerprint not in history:
            if len(history) >= SOURCE_LEASE_LIMIT:
                raise ValueError('Egress allocation budget exhausted')
            history.append(fingerprint)
        conn.execute('''insert into download_session_state(job_id,worker_id,fingerprints) values (%s,%s,%s::jsonb)
            on conflict(job_id) do update set worker_id=excluded.worker_id,
            fingerprints=excluded.fingerprints,updated_at=clock_timestamp()''', (job.id, job.worker_id, json.dumps(history)))
        conn.execute('''insert into download_worker_state(worker_id,fingerprint) values (%s,%s)
            on conflict(worker_id) do update set fingerprint=excluded.fingerprint,updated_at=clock_timestamp()''',
            (job.worker_id, fingerprint))
        conn.commit()
    except BaseException:
        conn.rollback()
        raise


def excluded_egress(conn: psycopg.Connection, job: Job) -> tuple[str, ...]:
    # The current job history and last lease allocated by this worker survive restarts.
    rows = conn.execute('''select fingerprints from download_session_state where job_id=%s
        union all select jsonb_build_array(fingerprint) from download_worker_state where worker_id=%s''',
        (job.id, job.worker_id)).fetchall()
    return tuple(dict.fromkeys(fp for row in rows for fp in row[0]))


def remaining_source_leases(conn: psycopg.Connection, job: Job) -> int:
    row = conn.execute('select jsonb_array_length(fingerprints) from download_session_state where job_id=%s',
                       (job.id,)).fetchone()
    return SOURCE_LEASE_LIMIT - (row[0] if row else 0)


def lock_project_attempt(conn, job, *, source_id=None, allow_done=False):
    """Fence the attempt and its clipper project before reading or publishing results."""
    status = lock_attempt(conn, job, allow_done=allow_done)
    if status == 'done':
        return status
    if (not job.project_id or not job.user_id
            or str(job.payload.get('project_id', job.project_id)) != job.project_id):
        raise JobError('INTERNAL', 'Project does not match this job.', True, reason='PROJECT_MISMATCH')
    row = conn.execute('''select p.source_id from projects p join sources s on s.id=p.source_id
        where p.id=%s and p.user_id=%s and p.kind='clipper'
          and (s.is_public or s.owner_user_id=%s) for update of p''',
        (job.project_id, job.user_id, job.user_id)).fetchone()
    if not row or (source_id is not None and str(row[0]) != str(source_id)):
        raise JobError('INTERNAL', 'Project source is unavailable to this job.', True, reason='PROJECT_MISMATCH')
    return status


def start_pipeline_job(conn, job, *, source_id=None):
    """Release all locks before network work or the session's independent heartbeat."""
    try:
        status = lock_project_attempt(conn, job, source_id=source_id, allow_done=True)
        conn.commit()
        return status != 'done'
    except BaseException:
        conn.rollback()
        raise


def park_pipeline_job(conn, job, *, reason, retry_at):
    lock_project_attempt(conn, job, source_id=job.payload.get('source_id'))
    meta = safe_phase('retry_wait', reason)
    conn.execute('''update jobs set status='queued', attempts=attempts-1, run_after=%s,
        locked_by=null,locked_at=null,worker_deadline_at=null,worker_resource_key=null,
        worker_queue_ready_at=null,queue_checkpoint=0,error_code=null,error_msg=null,
        execution_meta=%s::jsonb || jsonb_build_object('updated_at',clock_timestamp()),
        updated_at=clock_timestamp() where id=%s''', (retry_at, json.dumps(meta), job.id))
    conn.commit()


def pipeline_progress(conn, job, progress, *, phase=None, reason=None):
    try:
        meta = safe_phase(phase, reason) if phase else None
        row = conn.execute('''update jobs set progress=%s,locked_at=clock_timestamp(),updated_at=now(),
            execution_meta=case when %s::jsonb is null then execution_meta else
                %s::jsonb || jsonb_build_object('updated_at',clock_timestamp()) end
            where id=%s and status='running' and locked_by=%s and attempts=%s
                and (worker_deadline_at is null or worker_deadline_at > clock_timestamp()) returning id''',
            (max(0, min(100, progress)), json.dumps(meta) if meta else None,
             json.dumps(meta) if meta else None, job.id, job.worker_id, job.attempts)).fetchone()
        if row is None or not job.worker_id:
            raise StaleAttempt('Pipeline job lease was reclaimed')
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
