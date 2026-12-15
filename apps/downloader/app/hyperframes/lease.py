from __future__ import annotations

import threading

import psycopg

from app.errors import JobError
from app.queue import Job


def assert_lease(conn: psycopg.Connection, job: Job) -> None:
    row = conn.execute("""select id from jobs where id = %s and status = 'running' and locked_by = %s and attempts = %s
        and (worker_deadline_at is null or worker_deadline_at > clock_timestamp()) for update""", (job.id, job.worker_id, job.attempts)).fetchone()
    if row is None:
        conn.rollback()
        raise JobError("WORKER_LOST", "This worker no longer owns the job.", terminal=False)


class LeaseHeartbeat:
    def __init__(self, conn: psycopg.Connection, job: Job):
        self.dsn = conn.info.dsn
        self.job = job
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._run, daemon=True)

    def _run(self):
        try:
            with psycopg.connect(self.dsn, autocommit=True, connect_timeout=10) as heartbeat:
                while not self.stop.wait(20):
                    row = heartbeat.execute("""update jobs set locked_at = now(), updated_at = now()
                        where id = %s and locked_by = %s and attempts = %s and status = 'running'
                          and (worker_deadline_at is null or worker_deadline_at > clock_timestamp()) returning id""",
                        (self.job.id, self.job.worker_id, self.job.attempts)).fetchone()
                    if row is None:
                        return
        except Exception:
            return

    def __enter__(self):
        if not self.job.supervisor_renews:
            self.thread.start()
        return self

    def __exit__(self, *_args):
        if self.thread.ident is not None:
            self.stop.set()
            self.thread.join(timeout=5)
