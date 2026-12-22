"""One private resolution, direct staged transfers, then local media processing."""
from __future__ import annotations

import math
import os
import shutil
from dataclasses import dataclass
from pathlib import Path

from app.errors import JobError, StaleAttempt
from app.ffmpeg import probe_media
from app.job_execution import pipeline_progress
from app.session_resources import SessionLimits, ensure_capacity, resource_error
from app.source_provider import direct_env
from app.source_urls import source_access_url
from app.subprocesses import run_command

_SESSION_STOP_REASONS = {'SESSION_EXPIRED', 'SESSION_CANCELLED', 'BROWSER_UNAVAILABLE'}


@dataclass(frozen=True)
class MediaItem:
    key: str
    start: float
    end: float


@dataclass(frozen=True)
class MediaOutput:
    path: Path
    kind: str
    duration: float | None = None


def batch_limits(workdir=None):
    root = Path(workdir)/'source-sessions' if workdir else Path(os.environ.get('SOURCE_SESSION_ROOT', '/tmp/klipmatic-source-sessions'))
    return SessionLimits(root=root, heartbeat_sec=5)


def validate_range(start, end, duration):
    try:
        start, end, duration = float(start), float(end), float(duration)
        if not all(math.isfinite(value) for value in (start, end, duration)):
            raise ValueError
        if start < 0 or end <= start or duration <= 0 or end > duration:
            raise ValueError
    except (TypeError, ValueError, OverflowError):
        raise JobError('INTERNAL', 'The media range is invalid.', True, reason='INVALID_RANGE') from None
    return start, end


def verify_local_media(path, *, kind, expected_duration=None, session=None):
    try:
        if not path.is_file() or path.stat().st_size == 0:
            raise ValueError
        info = probe_media(path, session=session)
        if not info.width or not info.height:
            raise ValueError
        if kind == 'image':
            if info.media_type != 'image' or abs(info.width/info.height-16/9) > .05:
                raise ValueError
        else:
            if info.media_type != 'video' or not info.duration_sec or not math.isfinite(info.duration_sec):
                raise ValueError
            duration = expected_duration if expected_duration is not None else info.duration_sec
            tolerance = max(.2, min(1, duration*.02))
            if abs(info.duration_sec-duration) > tolerance:
                raise ValueError
            if kind in ('preview', 'preview_with_audio') and abs(info.width/info.height-9/16) > .03:
                raise ValueError
            if kind == 'preview_with_audio':
                if not info.video_interval or not info.audio_interval:
                    raise ValueError
                video_start, video_end = info.video_interval
                audio_start, audio_end = info.audio_interval
                if (abs(video_end-video_start-duration) > tolerance
                        or audio_start > video_start+tolerance or audio_end < video_end-tolerance):
                    raise ValueError
        decoded = run_command(['ffmpeg', '-nostdin', '-v', 'error', '-xerror', '-err_detect', 'explode',
            '-protocol_whitelist', 'file,pipe', '-i', str(path), '-threads', '1', '-f', 'null', '-'],
            tool='ffmpeg', operation='verify_batch_media', timeout_sec=300,
            env=direct_env(os.environ), session=session)
        if decoded.returncode:
            raise ValueError
    except StaleAttempt:
        raise
    except JobError as error:
        if (error.reason in _SESSION_STOP_REASONS or error.reason == 'STATE_UNAVAILABLE'
                or error.code == 'RESOURCE_LIMIT'):
            raise
        raise JobError('INTERNAL', 'The downloaded media is invalid.', reason='MEDIA_INVALID') from None
    except (ValueError, OSError):
        raise JobError('INTERNAL', 'The downloaded media is invalid.', reason='MEDIA_INVALID') from None


def safe_media_error(error):
    if isinstance(error, JobError):
        return JobError(error.code, 'Media processing did not complete.', error.terminal,
            reason=error.reason or 'MEDIA_PROCESSING', http_status=error.http_status, retry_after=error.retry_after,
            phase=error.phase, response_from=error.response_from)
    return JobError('INTERNAL', 'Media processing did not complete.', reason='MEDIA_PROCESSING')


def batch_error(errors):
    terminal = next((error for error in errors if error.terminal), None)
    return terminal or max(errors, key=lambda error: (
        error.retry_after.timestamp() if error.retry_after else 0,
        error.reason == 'BROWSER_UNAVAILABLE',
    ))


def run_media_batch(conn, job, url, items, *, limits, session_factory, resolve_media, download,
                    verify, process, publish, failed):
    if not items:
        return
    # Reserve all raw ranges plus the largest rendered output and per-item
    # codec workspace. The session supervisor enforces the actual quotas.
    durations = [item.end-item.start for item in items]
    estimated = math.ceil((sum(durations)+max(durations))*512*1024)+len(items)*1024*1024
    recorded, errors = set(), []

    def failure(item, error):
        original = error
        error = safe_media_error(error)
        failed(item, error, original)
        recorded.add(item.key)
        errors.append(error)

    try:
        if estimated > limits.staging_bytes:
            raise resource_error('STAGING_LIMIT')
        ensure_capacity(limits)
        url = source_access_url(url)
        with session_factory(conn, job, url, limits=limits) as session:
            media = resolve_media(url, kind='video', session=session)
            session.close_source()
            pipeline_progress(conn, job, 10, phase='downloading')
            staged, stop_error = [], None
            for index, item in enumerate(items):
                if stop_error:
                    failure(item, stop_error)
                    continue
                directory = session.staging_dir/f'item-{index}'
                directory.mkdir()
                path = directory/'segment.mp4'
                try:
                    download(url, item.start, item.end, path, session=session, media=media)
                    verify(path, kind='video', expected_duration=item.end-item.start, session=session)
                    staged.append((item, path))
                except StaleAttempt:
                    raise
                except Exception as error:  # noqa: BLE001 - retain valid items and report aggregate failure
                    failure(item, error)
                    if isinstance(error, JobError) and (error.blocks_source_fallback
                            or error.reason in _SESSION_STOP_REASONS):
                        stop_error = error
                    shutil.rmtree(directory)
                pipeline_progress(conn, job, 10+(index+1)*40//len(items))

            # No provider or source request occurs during local processing.
            del media
            pipeline_progress(conn, job, 55, phase='previews')
            for index, (item, path) in enumerate(staged):
                try:
                    outputs = process(item, path, session)
                    if isinstance(outputs, MediaOutput):
                        outputs = (outputs,)
                    for output in outputs:
                        verify(output.path, kind=output.kind, expected_duration=output.duration, session=session)
                        publish(item, output, session)
                    pipeline_progress(conn, job, 55+(index+1)*40//max(1, len(staged)))
                    recorded.add(item.key)
                except StaleAttempt:
                    raise
                except Exception as error:  # noqa: BLE001 - failed local processing must reach the queue
                    failure(item, error)
                finally:
                    shutil.rmtree(path.parent)
    except StaleAttempt:
        conn.rollback()
        raise
    except Exception as error:  # noqa: BLE001 - sanitize boundary failures and preserve item state
        conn.rollback()
        if isinstance(error, JobError) and error.waits_for_capacity:
            raise
        for item in items:
            if item.key not in recorded:
                failure(item, error)
        # A late expiry/cleanup failure can happen after valid item commits.
        errors.append(safe_media_error(error))
    if errors:
        raise batch_error(errors)
