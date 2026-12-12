from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace

import psycopg
import pytest

from app.errors import StaleAttempt
from app.pipeline_queue import finish_pipeline_job
from app.queue import claim_job, enqueue
from tests.conftest import new_conn


def claimed(conn):
    enqueue(conn, 'ingest', {'source_id': 'example'})
    return claim_job(conn, 'owner')


def test_concurrent_completion_creates_one_child(conn):
    job = claimed(conn)

    def finish(_):
        with new_conn() as c:
            return finish_pipeline_job(c, job, next_type='transcribe', next_payload={'source_id': 'example'})

    with ThreadPoolExecutor(max_workers=5) as pool:
        child_ids = set(pool.map(finish, range(5)))
    assert len(child_ids) == 1
    assert conn.execute('select count(*) from jobs where continuation_of = %s', (job.id,)).fetchone()[0] == 1
    assert conn.execute('select status,progress from jobs where id = %s', (job.id,)).fetchone() == ('done', 100)
    assert finish_pipeline_job(conn, job, next_type='analyze', next_payload={}) == next(iter(child_ids))


def test_reclaimed_job_rejects_old_worker_completion(conn):
    old = claimed(conn)
    conn.execute("update jobs set status='queued', locked_by=null where id=%s", (old.id,))
    conn.commit()
    new = claim_job(conn, 'new-owner')
    with pytest.raises(StaleAttempt):
        finish_pipeline_job(conn, old, next_type='transcribe', next_payload={})
    assert conn.execute('select status,locked_by,attempts from jobs where id=%s', (old.id,)).fetchone() == ('running', 'new-owner', 2)
    assert conn.execute('select count(*) from jobs where continuation_of=%s', (old.id,)).fetchone()[0] == 0
    conn.rollback()
    finish_pipeline_job(conn, new)
    with pytest.raises(StaleAttempt):
        finish_pipeline_job(conn, old, next_type='transcribe', next_payload={})


def test_unclaimed_job_cannot_complete(conn):
    job = claimed(conn)
    with pytest.raises(StaleAttempt):
        finish_pipeline_job(conn, replace(job, worker_id=None))


def test_failure_before_commit_rolls_back_parent_child_and_results(conn):
    job = claimed(conn)
    # A real PostgreSQL deferred trigger fails at COMMIT, after both writes.
    conn.execute("""create function interrupt_commit() returns trigger language plpgsql as $$
        begin raise exception 'simulated commit failure'; end $$;
        create constraint trigger interrupt_commit after insert on jobs
        deferrable initially deferred for each row execute function interrupt_commit();""")
    conn.commit()
    conn.execute('update jobs set progress=70 where id=%s', (job.id,))
    with pytest.raises(psycopg.Error, match='simulated commit failure'):
        finish_pipeline_job(conn, job, next_type='transcribe', next_payload={})
    assert conn.execute('select status,progress from jobs where id=%s', (job.id,)).fetchone() == ('running', 0)
    assert conn.execute('select count(*) from jobs where continuation_of=%s', (job.id,)).fetchone()[0] == 0


def test_retry_after_lost_ack_returns_committed_child(conn):
    job = claimed(conn)
    child = finish_pipeline_job(conn, job, next_type='analyze', next_payload={'source_id': 'example'})
    with new_conn() as restarted:
        assert finish_pipeline_job(restarted, job, next_type='analyze', next_payload={}) == child
    assert conn.execute('select count(*) from jobs').fetchone()[0] == 2
