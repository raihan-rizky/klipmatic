"""Fenced source state; only categorical execution metadata may be public."""
from __future__ import annotations

import json
import re
from typing import TYPE_CHECKING

from app.errors import StaleAttempt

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
    row = conn.execute('select status,locked_by,attempts from jobs where id=%s for update', (job.id,)).fetchone()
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


def record_egress(conn: psycopg.Connection, job: Job, fingerprint: str) -> None:
    if not re.fullmatch(r'[a-f0-9]{64}', fingerprint):
        raise ValueError('Invalid egress fingerprint')
    try:
        lock_attempt(conn, job)
        row = conn.execute('select fingerprints from download_session_state where job_id=%s', (job.id,)).fetchone()
        history = list(row[0]) if row else []
        if fingerprint not in history:
            if len(history) >= 6:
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
