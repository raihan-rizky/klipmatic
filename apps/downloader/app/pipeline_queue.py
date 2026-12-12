"""Commit saved results, parent completion and its continuation together."""
import json

import psycopg

from app.job_execution import lock_attempt
from app.queue import Job


def finish_pipeline_job(conn: psycopg.Connection, job: Job, *, next_type: str | None = None,
                        next_payload: dict | None = None) -> str | None:
    try:
        status = lock_attempt(conn, job, allow_done=True)
        child = conn.execute('select id from jobs where continuation_of=%s order by id limit 1', (job.id,)).fetchone()
        if status == 'done':
            conn.commit()
            return str(child[0]) if child else None
        if next_type is not None and child is None:
            child = conn.execute('''insert into jobs(type,payload,project_id,user_id,continuation_of)
                values (%s,%s::jsonb,%s,%s,%s) returning id''',
                (next_type, json.dumps(next_payload or {}), job.project_id, job.user_id, job.id)).fetchone()
        # Keep the finishing owner/attempt for idempotent acknowledgement. A done row
        # has no live lock and is never reclaimed by the reaper.
        conn.execute("""update jobs set status='done',progress=100,locked_at=null,
            error_code=null,error_msg=null,execution_meta=jsonb_build_object('phase','completed','updated_at',clock_timestamp()),
            updated_at=now() where id=%s""", (job.id,))
        conn.commit()
        return str(child[0]) if child else None
    except BaseException:
        conn.rollback()
        raise
