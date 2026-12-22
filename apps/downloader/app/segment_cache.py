"""Coalesce source transfers by their exact, reusable video range."""

from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal

from app.errors import JobError
from app.ffmpeg import sha256_file
from app.job_execution import lock_project_attempt
from app.media_batch import validate_range

SEGMENT_TTL_DAYS = 7
RANGE_LOCK_NAMESPACE = 59205
MILLISECOND = Decimal('0.001')


@dataclass(frozen=True)
class CachedSegment:
    key: str
    bytes: int


def segment_range(start, end, duration):
    bounds = tuple(Decimal(str(value)).quantize(MILLISECOND, rounding=ROUND_HALF_UP)
                   for value in validate_range(start, end, duration))
    validate_range(*bounds, duration)
    return (bounds[0].copy_abs() if bounds[0].is_zero() else bounds[0], bounds[1])


def lookup_segment(conn, storage, source_id, bounds):
    row = conn.execute('''select r2_key,bytes from media_segments
        where source_id=%s and start_sec=%s and end_sec=%s and expires_at>now()
          and not is_fixture and bytes>0''', (source_id, *bounds)).fetchone()
    conn.commit()
    return CachedSegment(row[0], row[1]) if row and storage.exists(row[0]) else None


@contextmanager
def claim_segment_ranges(conn, source_id, ranges):
    # Session locks survive the short progress commits and die with the worker connection.
    held = {}

    def unlock(bounds):
        key = held.pop(bounds, None)
        if key:
            conn.execute('select pg_advisory_unlock(%s,hashtext(%s))', (RANGE_LOCK_NAMESPACE, key))
            conn.commit()

    try:
        for bounds in sorted(set(ranges)):
            key = f'{source_id}:{bounds[0]:.3f}:{bounds[1]:.3f}'
            locked = conn.execute('select pg_try_advisory_lock(%s,hashtext(%s))',
                                  (RANGE_LOCK_NAMESPACE, key)).fetchone()[0]
            if not locked:
                raise JobError('RESOURCE_LIMIT', 'Another worker is preparing this video range.',
                               reason='CAPACITY', retry_after=datetime.now(UTC)+timedelta(seconds=2))
            held[bounds] = key
        conn.commit()
        yield unlock
    finally:
        if held and not conn.closed:
            conn.rollback()
            for bounds in tuple(held):
                unlock(bounds)


def publish_segment(conn, job, storage, source_id, bounds, path, *, validate_owner=None):
    key = f'segments/{sha256_file(path)}.mp4'
    size = path.stat().st_size
    expires = conn.execute('''select max(expires_at) from media_segments
        where r2_key=%s and expires_at>now() and not is_fixture''', (key,)).fetchone()[0]
    conn.commit()
    if expires is None or not storage.exists(key):
        storage.put_file(key, path, 'video/mp4')
        expires = datetime.now(UTC)+timedelta(days=SEGMENT_TTL_DAYS)
    lock_project_attempt(conn, job, source_id=source_id)
    if validate_owner:
        validate_owner()
    conn.execute('''insert into media_segments(source_id,start_sec,end_sec,r2_key,bytes,expires_at,is_fixture)
        values (%s,%s,%s,%s,%s,%s,false)
        on conflict(source_id,start_sec,end_sec) do update set r2_key=excluded.r2_key,
            bytes=excluded.bytes,expires_at=excluded.expires_at,is_fixture=false''',
        (source_id, *bounds, key, size, expires))
    conn.commit()
