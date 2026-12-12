"""Resume selected segments using one private resolution and direct VPS transfer."""
from __future__ import annotations

import hashlib
import json
import logging
import tempfile
from datetime import datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from pathlib import Path

from app.errors import JobError, StaleAttempt
from app.ffmpeg import extract_audio as _extract_audio
from app.ffmpeg import sha256_file
from app.job_execution import (
    lock_project_attempt,
    pipeline_progress,
    start_pipeline_job,
)
from app.media_batch import (
    MediaItem,
    MediaOutput,
    batch_limits,
    run_media_batch,
    validate_range,
    verify_local_media,
)
from app.pipeline_queue import finish_pipeline_job
from app.providers.transcription import transcribe as _transcribe
from app.session_resources import ensure_capacity, resource_error
from app.source_session import job_source_session
from app.storage import storage_from_env
from app.transcripts import serialize_transcript
from app.ytdlp import download_section as _download_section
from app.ytdlp import resolve_media as _resolve_media

log = logging.getLogger(__name__)
SEGMENT_TTL_DAYS = 7
_SKALA = Decimal('0.001')


def _validate(ranges, duration):
    if not isinstance(ranges, list) or not ranges:
        raise JobError('INTERNAL', 'The media range is invalid.', True, reason='INVALID_RANGE')
    result = []
    for item in ranges:
        try:
            start, end = validate_range(item['start_sec'], item['end_sec'], duration)
            # Match numeric(10,3) before both the cache lookup and download.
            start, end = (Decimal(str(value)).quantize(_SKALA, rounding=ROUND_HALF_UP) for value in (start, end))
            validate_range(start, end, duration)
        except (KeyError, TypeError, InvalidOperation):
            raise JobError('INTERNAL', 'The media range is invalid.', True, reason='INVALID_RANGE') from None
        if (start, end) not in result:
            result.append((start, end))
    return result


def _precision_target(conn, job, ranges):
    clip_id = job.payload.get('clip_id')
    if not clip_id:
        return None
    row = conn.execute('''select c.start_sec,c.end_sec,cl.precision_transcript_key,
        (select t.r2_key from transcripts t where t.source_id=p.source_id order by t.created_at desc limit 1)
        from clips cl join projects p on p.id=cl.project_id
        join clip_candidates c on c.id=cl.candidate_id and c.project_id=p.id
        where cl.id=%s and p.id=%s and p.user_id=%s and p.source_id=%s''',
        (clip_id, job.project_id, job.user_id, job.payload['source_id'])).fetchone()
    conn.commit()
    if not row or ranges != [(row[0], row[1])]:
        raise JobError('INTERNAL', 'The clip does not match this media request.', True, reason='CLIP_MISMATCH')
    return clip_id, row[2], row[3]


def _precision_needed(storage, target):
    if not target or not target[2]:
        return False
    clip_id, pointer, transcript_key = target
    existing = pointer or f'clip-transcripts/{clip_id}.json'
    if storage.exists(existing):
        return False
    try:
        return json.loads(storage.get_bytes(transcript_key)).get('timing_precision') == 'estimated'
    except (ValueError, OSError, KeyError):
        return False


def _refine_caption(conn, job, storage, target, segment, duration, *, transcribe, extract_audio, session=None):
    audio = segment.with_suffix('.caption.opus')
    try:
        pipeline_progress(conn, job, 65)
        if session:
            session.check_active()
        extract_audio(segment, audio, session=session)
        result = transcribe(audio, max(1, round(duration)))
        if session:
            session.check_active()
        pipeline_progress(conn, job, 70)
        body = serialize_transcript(result)
        key = f'clip-transcripts/{target[0]}/{hashlib.sha256(body).hexdigest()}.json'
        storage.put_bytes(key, body, 'application/json')
        return key
    except StaleAttempt:
        raise
    except Exception as error:
        if isinstance(error, JobError) and (error.code == 'RESOURCE_LIMIT' or error.reason in {
                'SESSION_EXPIRED', 'SESSION_CANCELLED', 'STATE_UNAVAILABLE'}):
            raise
        log.warning('Optional precision caption unavailable: %s', type(error).__name__)
        return None
    finally:
        audio.unlink(missing_ok=True)


def _publish_precision(conn, job, target, key):
    if key:
        changed = conn.execute('''update clips set precision_transcript_key=%s,updated_at=now()
            where id=%s and project_id=%s returning id''', (key, target[0], job.project_id)).fetchone()
        if not changed:
            raise JobError('INTERNAL', 'The clip changed during processing.', True, reason='STATE_CHANGED')


def handle_fetch_segments(conn, job, *, storage=None, download=_download_section,
        transcribe=_transcribe, extract_audio=_extract_audio, workdir=None,
        session_factory=job_source_session, resolve_media=_resolve_media, verify=verify_local_media, limits=None):
    source_id = job.payload.get('source_id')
    if not start_pipeline_job(conn, job, source_id=source_id):
        return
    storage = storage or storage_from_env()
    limits = limits or batch_limits(workdir)
    source_id, url, duration = conn.execute('''select s.id,s.url_original,s.duration_sec
        from projects p join sources s on s.id=p.source_id where p.id=%s''', (job.project_id,)).fetchone()
    source_id = str(source_id)
    conn.commit()
    ranges = _validate(job.payload.get('ranges'), duration)
    target = _precision_target(conn, job, ranges)
    precision_needed = _precision_needed(storage, target)
    items, cached, bounds, precision_keys = [], [], {}, {}
    for start, end in ranges:
        item = MediaItem(f'{start}-{end}', float(start), float(end))
        bounds[item.key] = start, end
        row = conn.execute('''select r2_key,bytes from media_segments
            where source_id=%s and start_sec=%s and end_sec=%s and expires_at>now()
              and not is_fixture and bytes>0''', (source_id, start, end)).fetchone()
        conn.commit()
        if row and storage.exists(row[0]):
            cached.append((item, row[0], row[1]))
        else:
            items.append(item)

    def refine(item, path, session=None):
        if precision_needed:
            precision_keys[item.key] = _refine_caption(conn, job, storage, target, path, item.end-item.start,
                transcribe=transcribe, extract_audio=extract_audio, session=session)

    def process(item, path, session):
        refine(item, path, session)
        return MediaOutput(path, 'video', item.end-item.start)

    def publish(item, output, session):
        key = f'segments/{sha256_file(output.path)}.mp4'
        inherited = conn.execute('''select max(expires_at) from media_segments
            where r2_key=%s and expires_at>now() and not is_fixture''', (key,)).fetchone()[0]
        conn.commit()
        if inherited is not None and storage.exists(key):
            expires = inherited
        else:
            storage.put_file(key, output.path, 'video/mp4')
            expires = datetime.now(timezone.utc)+timedelta(days=SEGMENT_TTL_DAYS)
        lock_project_attempt(conn, job, source_id=source_id)
        _publish_precision(conn, job, target, precision_keys.get(item.key))
        start, end = bounds[item.key]
        conn.execute('''insert into media_segments(source_id,start_sec,end_sec,r2_key,bytes,expires_at,is_fixture)
            values (%s,%s,%s,%s,%s,%s,false)
            on conflict(source_id,start_sec,end_sec) do update set r2_key=excluded.r2_key,
                bytes=excluded.bytes,expires_at=excluded.expires_at,is_fixture=false''',
            (source_id, start, end, key, output.path.stat().st_size, expires))
        conn.commit()

    def failed(item, error, original):
        # No ready segment row exists for failed items. Queue owns aggregate status.
        pipeline_progress(conn, job, 50)

    try:
        if precision_needed:
            for item, key, size in cached:
                ensure_capacity(limits)
                if size*2 > limits.staging_bytes:
                    raise resource_error('STAGING_LIMIT')
                with tempfile.TemporaryDirectory(dir=workdir, prefix='clip-caption-') as directory:
                    path = Path(directory)/'segment.mp4'
                    storage.download_to(key, path)
                    verify(path, kind='video', expected_duration=item.end-item.start)
                    refine(item, path)
                    lock_project_attempt(conn, job, source_id=source_id)
                    _publish_precision(conn, job, target, precision_keys.get(item.key))
                    conn.commit()
        run_media_batch(conn, job, url, items, limits=limits, session_factory=session_factory,
            resolve_media=resolve_media, download=download, verify=verify, process=process,
            publish=publish, failed=failed)
        lock_project_attempt(conn, job, source_id=source_id)
        finish_pipeline_job(conn, job)
    except BaseException:
        conn.rollback()
        raise
