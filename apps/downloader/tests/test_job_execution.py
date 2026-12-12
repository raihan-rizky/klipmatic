from dataclasses import replace

import pytest

from app.errors import StaleAttempt
from app.job_execution import excluded_egress, record_egress, record_phase
from app.queue import claim_job, enqueue, fail_job
from tests.conftest import new_conn


def claimed(conn, worker='owner'):
    enqueue(conn, 'ingest', {})
    return claim_job(conn, worker)


def test_phase_contains_only_safe_public_fields(conn):
    job = claimed(conn)
    record_phase(conn, job, 'resolving', reason='HTTP_BLOCKED', http_status=403)
    meta = conn.execute('select execution_meta from jobs where id=%s', (job.id,)).fetchone()[0]
    assert set(meta) == {'phase', 'reason', 'http_status', 'updated_at'}
    assert (meta['phase'], meta['reason'], meta['http_status']) == ('resolving', 'HTTP_BLOCKED', 403)
    for kwargs in ({'phase': 'https://secret.invalid/?token=private'}, {'phase': 'resolving', 'reason': 'proxy-password'}):
        with pytest.raises(ValueError):
            record_phase(conn, job, **kwargs)


def test_private_history_survives_connection_and_worker_restart(conn):
    old = claimed(conn)
    record_egress(conn, old, 'a' * 64)
    record_egress(conn, old, 'b' * 64)
    fail_job(conn, old.id, 'SOURCE_BLOCKED', 'safe', False, worker_id=old.worker_id, attempt=old.attempts)
    conn.execute('update jobs set run_after=now()')
    conn.commit()
    job = claim_job(conn, 'restarted')
    with new_conn() as c:
        assert set(excluded_egress(c, job)) == {'a' * 64, 'b' * 64}
    record_egress(conn, job, 'c' * 64)
    other = claimed(conn, 'restarted')
    assert 'c' * 64 in excluded_egress(conn, other)
    public = conn.execute('select execution_meta from jobs where id=%s', (job.id,)).fetchone()[0]
    assert set(public) <= {'phase', 'reason', 'http_status', 'updated_at'}
    assert 'a' * 64 not in str(public) and 'c' * 64 not in str(public)


def test_stale_owner_cannot_write_public_or_private_state(conn):
    job = claimed(conn)
    stale = replace(job, attempts=job.attempts - 1)
    for action in (lambda: record_phase(conn, stale, 'resolving'), lambda: record_egress(conn, stale, 'a' * 64)):
        with pytest.raises(StaleAttempt):
            action()
    assert conn.execute('select count(*) from download_session_state').fetchone()[0] == 0


def test_egress_budget_cannot_be_reset_or_overflowed(conn):
    job = claimed(conn)
    for number in range(6):
        record_egress(conn, job, f'{number:064x}')
    record_egress(conn, job, f'{5:064x}')
    with pytest.raises(ValueError):
        record_egress(conn, job, f'{6:064x}')
    assert len(excluded_egress(conn, job)) == 6
    with pytest.raises(ValueError):
        record_egress(conn, job, '192.0.2.1')
