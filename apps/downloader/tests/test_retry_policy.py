from datetime import datetime, timedelta, timezone

import pytest

from app.errors import JobError
from app.retry_policy import retry_decision


def test_three_attempt_budget_and_retry_after():
    now = datetime(2026, 12, 12, tzinfo=timezone.utc)
    decisions = [retry_decision(i, 3, terminal=False, now=now) for i in (1, 2, 3)]
    assert [d.status for d in decisions] == ['queued', 'queued', 'dead']
    assert [d.next_attempt for d in decisions] == [2, 3, None]
    assert decisions[0].run_after == now + timedelta(seconds=60)
    assert decisions[1].run_after == now + timedelta(seconds=300)
    assert decisions[2].run_after is None
    assert retry_decision(1, 3, terminal=False, now=now, retry_after=now + timedelta(seconds=900)).run_after == now + timedelta(seconds=900)
    assert retry_decision(1, 3, terminal=False, now=now, retry_after=now - timedelta(seconds=1)).run_after == now + timedelta(seconds=60)
    assert retry_decision(1, 3, terminal=True, now=now).status == 'failed'


@pytest.mark.parametrize('attempt,maximum', [(0, 3), (-1, 3), (1, 0)])
def test_invalid_attempt_cannot_schedule_unbounded_work(attempt, maximum):
    with pytest.raises(ValueError):
        retry_decision(attempt, maximum, terminal=False, now=datetime.now(timezone.utc))


def test_job_error_preserves_legacy_arguments_and_structured_retry():
    assert JobError('SOURCE_BLOCKED', 'safe', False).terminal is False
    when = datetime.now(timezone.utc) + timedelta(minutes=15)
    error = JobError('SOURCE_BLOCKED', 'safe', False, reason='HTTP_RATE_LIMIT', http_status=429, retry_after=when)
    assert (error.reason, error.http_status, error.retry_after) == ('HTTP_RATE_LIMIT', 429, when)
