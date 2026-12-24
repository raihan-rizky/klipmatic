from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta

import psycopg

from app.job_execution import lock_project_attempt
from app.queue import Job

WAIT_SECONDS = 300
PUBLISH_SECONDS = 30
MAX_CALLS = 3
CALL_SECONDS = 180
RETRY_SECONDS = 30
FOLLOWER_POLL_SECONDS = 15


@dataclass(frozen=True)
class ProviderWindow:
    id: str
    now: datetime
    cutoff: datetime | None
    calls: int
    ineligible: list[str]
    lease_until: datetime | None
    live_owner: bool

    @property
    def expired(self) -> bool:
        return self.cutoff is not None and self.now >= self.cutoff


def _load(conn: psycopg.Connection, run_id: str) -> ProviderWindow:
    row = conn.execute("""
        select r.id, clock_timestamp(), r.cutoff_at, r.calls, r.ineligible_routes, r.lease_until,
               exists(select 1 from jobs j where j.id=r.lease_job_id
                      and j.status='running' and j.locked_by=r.lease_worker_id and j.attempts=r.lease_attempt
                      and (j.worker_deadline_at is null or j.worker_deadline_at > clock_timestamp()))
        from analysis_provider_runs r where r.id=%s for update of r
    """, (run_id,)).fetchone()
    return ProviderWindow(str(row[0]), *row[1:])


def open_window(conn: psycopg.Connection, job: Job, source_id: str, scope_key: str) -> ProviderWindow:
    lock_project_attempt(conn, job, source_id=source_id)
    current = conn.execute("""
        select r.id from jobs j join analysis_provider_runs r on r.id=j.analysis_provider_run_id
        where j.id=%s and r.scope_key=%s
    """, (job.id, scope_key)).fetchone()
    if current is None:
        conn.execute("select pg_advisory_xact_lock(hashtextextended(%s, 0))", (scope_key,))
        current = conn.execute("""
            select id from analysis_provider_runs
            where scope_key=%s and (cutoff_at is null or cutoff_at > clock_timestamp())
              and (lease_until is not null or first_failure_at is not null)
            order by created_at desc limit 1
        """, (scope_key,)).fetchone()
        if current is None:
            current = conn.execute("""
                insert into analysis_provider_runs (source_id, scope_key) values (%s,%s) returning id
            """, (source_id, scope_key)).fetchone()
        conn.execute("update jobs set analysis_provider_run_id=%s where id=%s", (current[0], job.id))
    window = _load(conn, str(current[0]))
    if window.lease_until is not None and (window.lease_until <= window.now or not window.live_owner):
        window = begin_wait(conn, job, window)
        conn.execute("""
            update analysis_provider_runs set lease_job_id=null,lease_worker_id=null,lease_attempt=null,lease_until=null where id=%s
        """, (window.id,))
        window = _load(conn, window.id)
    return window


def begin_wait(conn: psycopg.Connection, job: Job, window: ProviderWindow) -> ProviderWindow:
    if window.cutoff is not None:
        return _load(conn, window.id)
    cutoff = window.now + timedelta(seconds=WAIT_SECONDS)
    if job.deadline_at is not None:
        cutoff = min(cutoff, job.deadline_at - timedelta(seconds=PUBLISH_SECONDS))
    conn.execute("""
        update analysis_provider_runs set first_failure_at=%s,cutoff_at=%s where id=%s
    """, (window.now, cutoff, window.id))
    return _load(conn, window.id)


def cooldown(conn: psycopg.Connection, route_key: str, local_key: str) -> datetime | None:
    return conn.execute("""
        select max(retry_at) from analysis_provider_cooldowns
        where route_key in (%s,%s) and retry_at > clock_timestamp()
    """, (route_key, local_key)).fetchone()[0]


def reserve_dispatch(conn: psycopg.Connection, job: Job, window: ProviderWindow) -> float:
    now = conn.execute("select clock_timestamp()").fetchone()[0]
    end = now + timedelta(seconds=CALL_SECONDS)
    if job.deadline_at is not None:
        end = min(end, job.deadline_at - timedelta(seconds=PUBLISH_SECONDS))
    if window.cutoff is not None:
        end = min(end, window.cutoff)
    remaining = (end - now).total_seconds()
    if remaining <= 0:
        return 0
    conn.execute("""
        update analysis_provider_runs
        set calls=calls+1,lease_job_id=%s,lease_worker_id=%s,lease_attempt=%s,lease_until=%s where id=%s
    """, (job.id, job.worker_id, job.attempts, end, window.id))
    conn.commit()
    return remaining


def finish_dispatch(
    conn: psycopg.Connection,
    job: Job,
    source_id: str,
    run_id: str,
    *,
    ineligible_route: str | None = None,
    failed_route: str | None = None,
    retry_after: datetime | None = None,
) -> ProviderWindow | None:
    lock_project_attempt(conn, job, source_id=source_id)
    released = conn.execute("""
        update analysis_provider_runs set lease_job_id=null,lease_worker_id=null,lease_attempt=null,lease_until=null
        where id=%s and lease_job_id=%s and lease_worker_id=%s and lease_attempt=%s returning id
    """, (run_id, job.id, job.worker_id, job.attempts)).fetchone()
    if released is None:
        return None
    window = _load(conn, run_id)
    if ineligible_route is not None:
        conn.execute("""
            update analysis_provider_runs set ineligible_routes=array_append(ineligible_routes,%s) where id=%s
        """, (ineligible_route, run_id))
    if failed_route is not None:
        window = begin_wait(conn, job, window)
        retry_at = window.now + timedelta(seconds=RETRY_SECONDS)
        if retry_after is not None:
            retry_at = max(retry_at, retry_after)
        conn.execute("""
            insert into analysis_provider_cooldowns (route_key,retry_at) values (%s,%s)
            on conflict (route_key) do update set retry_at=greatest(
                analysis_provider_cooldowns.retry_at,excluded.retry_at)
        """, (failed_route, retry_at))
    return _load(conn, run_id)
