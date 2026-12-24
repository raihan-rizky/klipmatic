from dataclasses import dataclass
from datetime import datetime, timedelta

RETRY_DELAY_SECONDS = 15


@dataclass(frozen=True)
class RetryDecision:
    status: str
    run_after: datetime | None
    next_attempt: int | None


def retry_decision(attempt: int, max_attempts: int, *, terminal: bool,
                   now: datetime, retry_after: datetime | None = None) -> RetryDecision:
    if attempt < 1 or max_attempts < 1:
        raise ValueError('Attempts must be positive')
    if terminal:
        return RetryDecision('failed', None, None)
    if attempt >= min(max_attempts, 3):
        return RetryDecision('dead', None, None)
    run_after = now + timedelta(seconds=RETRY_DELAY_SECONDS)
    if retry_after is not None:
        run_after = max(run_after, retry_after)
    return RetryDecision('queued', run_after, attempt + 1)
