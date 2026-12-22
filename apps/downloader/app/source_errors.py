"""Categorical source failures; upstream text is never retained."""
from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime

from app.errors import JobError


def retry_after(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        if value.strip().isdigit():
            return datetime.now(timezone.utc) + timedelta(seconds=int(value))
        result = parsedate_to_datetime(value)
        return result if result.tzinfo else result.replace(tzinfo=timezone.utc)
    except (ValueError, TypeError, OverflowError):
        return None


def http_error(status: int, retry_after_value: str | None = None, *, phase: str | None = None,
               source_access: bool = False) -> JobError:
    if status == 407:
        return JobError('INTERNAL', 'Source proxy authentication failed.', True, reason='PROXY_AUTH',
                        http_status=status, phase=phase, response_from='proxy')
    if status in (404, 410):
        return JobError('SOURCE_UNAVAILABLE', 'The source is unavailable.', True, reason='SOURCE_UNAVAILABLE',
                        http_status=status, phase=phase, response_from='source')
    if source_access and status in (401, 403):
        return JobError('SOURCE_BLOCKED', 'Source access was refused.', True, reason='SOURCE_RESTRICTED',
                        http_status=status, retry_after=retry_after(retry_after_value), phase=phase, response_from='source')
    return JobError('SOURCE_BLOCKED', 'Source access did not complete.',
                    reason='RATE_LIMIT' if status == 429 else 'SOURCE_HTTP', http_status=status,
                    retry_after=retry_after(retry_after_value), phase=phase, response_from='source')


def classify_source_error(text: str) -> JobError:
    if re.search(r'\b407\s+Proxy Authentication Required\b', text, re.IGNORECASE):
        return http_error(407)
    for pattern, code, reason in (
        (r'not made this video available in your country|geo.?restrict', 'SOURCE_GEOBLOCKED', 'SOURCE_RESTRICTED'),
        (r'confirm your age|age.?restrict', 'SOURCE_AGE_RESTRICTED', 'SOURCE_RESTRICTED'),
        (r'private video|is private|removed by the uploader|does not exist', 'SOURCE_UNAVAILABLE', 'SOURCE_UNAVAILABLE'),
    ):
        if re.search(pattern, text, re.IGNORECASE):
            return JobError(code, 'The source is unavailable for this request.', True, reason=reason)
    match = re.search(r'(?:HTTP(?: Error)?|Server returned)\s*:?\s*([45]\d\d)|\b(403|429)\s+(?:Forbidden|Too Many)', text, re.IGNORECASE)
    after = re.search(r'^[ \t]*Retry-After:[ \t]*(.+)$', text, re.IGNORECASE | re.MULTILINE)
    directive = after[1].strip() if after else None
    if match:
        return http_error(int(match[1] or match[2]), directive)
    if re.search(r'too many requests', text, re.IGNORECASE):
        return JobError('SOURCE_BLOCKED', 'Source access was rate limited.', reason='RATE_LIMIT',
                        retry_after=retry_after(directive), response_from='source')
    if re.search(r'not a bot|sign in to confirm', text, re.IGNORECASE):
        return JobError('SOURCE_BLOCKED', 'Source access requires sign-in.', True, reason='SOURCE_RESTRICTED')
    if re.search(r'video unavailable', text, re.IGNORECASE):
        return JobError('SOURCE_UNAVAILABLE', 'The source is unavailable for this request.', True, reason='SOURCE_UNAVAILABLE')
    if re.search(r'unable to extract|player response|nsig|signature|po.?token|requested format', text, re.IGNORECASE):
        return JobError('INTERNAL', 'Source extraction did not complete.', reason='EXTRACTOR')
    return JobError('INTERNAL', 'Source transport did not complete.', reason='SOURCE_NETWORK')
