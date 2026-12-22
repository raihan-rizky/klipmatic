from __future__ import annotations

import json
import logging
from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from app.errors import JobError
from app.media_transfer import download_file, download_range
from app.observability import emit
from app.resolved_media import ResolvedMedia, invalid_media
from app.source_errors import classify_source_error
from app.source_provider import DEFAULT_SOURCE_COMMAND_TIMEOUT_SEC, source_command
from app.source_urls import extract_video_id, source_access_url

log = logging.getLogger(__name__)

MAX_DURATION_SEC = 4 * 60 * 60
YOUTUBE_VIDEO_RESOLVE_TIMEOUT_SEC = 150


@dataclass(frozen=True)
class SourceMeta:
    title: str
    channel: str | None
    duration_sec: int
    thumbnail_url: str | None
    availability: str
    provider: str = 'yt-dlp'
    media_url: str | None = None
    is_fixture: bool = False


def classify_ytdlp_error(stderr: str) -> JobError:
    return classify_source_error(stderr)


def parse_meta(raw: dict[str, Any], *, default_availability: str = 'public') -> SourceMeta:
    duration = raw.get('duration')
    if not duration:
        raise JobError('SOURCE_UNAVAILABLE', 'Source duration is unavailable.', terminal=True)
    duration = int(duration)
    if duration > MAX_DURATION_SEC:
        raise JobError('SOURCE_TOO_LONG', 'Source exceeds the supported duration.', terminal=True)
    return SourceMeta(title=raw.get('title') or 'Tanpa judul', channel=raw.get('uploader') or raw.get('channel'),
                      duration_sec=duration, thumbnail_url=raw.get('thumbnail'),
                      availability=raw.get('availability') or default_availability)


def _extract(url, session, *, selector=None, timeout_sec=DEFAULT_SOURCE_COMMAND_TIMEOUT_SEC):
    args = ['--skip-download', '--dump-single-json']
    if selector:
        args += ['-f', selector]
    args.append(url)
    operation = 'probe' if selector is None else 'resolve_media'
    result = source_command(args, session=session, operation=operation, timeout_sec=timeout_sec)
    if result.returncode:
        raise classify_ytdlp_error(result.stderr)
    try:
        data = json.loads(result.stdout)
        if not isinstance(data, dict):
            raise TypeError()
        return data
    except (ValueError, TypeError):
        raise invalid_media() from None


def probe(url: str, *, session) -> SourceMeta:
    default = 'unknown' if _is_youtube(url) else 'public'
    return parse_meta(_extract(url, session), default_availability=default)


def _is_youtube(url: str) -> bool:
    return urlsplit(source_access_url(url)).hostname == 'www.youtube.com'


def _watch_page_meta(url: str, session) -> SourceMeta | None:
    page = getattr(session, 'page_metadata', None)
    if not isinstance(page, dict):
        return None
    try:
        video_id = extract_video_id(source_access_url(url))
    except ValueError:
        return None
    duration, title = page.get('durationSec'), page.get('title')
    if (video_id != page.get('videoId') or type(duration) is not int or duration <= 0
            or not isinstance(title, str) or not title.strip()):
        return None
    availability = page.get('availability')
    channel, thumbnail = page.get('channel'), page.get('thumbnailUrl')
    return replace(parse_meta({
        'title': title, 'duration': duration,
        'channel': channel if isinstance(channel, str) else None,
        'thumbnail': thumbnail if isinstance(thumbnail, str) else None,
        'availability': availability if availability in ('public', 'unlisted', 'private') else 'unknown',
    }), provider='youtube-watch-page')


def probe_with_fallback(url: str, *, session) -> SourceMeta:
    meta = _watch_page_meta(url, session)
    if meta is not None:
        emit(log, 'source.metadata.reused', phase='probe', provider=meta.provider)
        return meta
    try:
        return probe(url, session=session)
    except JobError as error:
        if (urlsplit(source_access_url(url)).hostname != 'www.youtube.com' or error.blocks_source_fallback
                or (error.code != 'SOURCE_BLOCKED' and error.reason != 'EXTRACTOR')):
            raise
        from app.providers.youtube_adapter import fetch_metadata
        result = fetch_metadata(url, session=session)
        if result is not None:
            return result
        raise


def resolve_media(url: str, *, kind: str, session) -> ResolvedMedia:
    if kind == 'audio':
        selector = 'bestaudio[protocol^=http]/best[protocol^=http]'
    elif kind == 'video':
        selector = 'bestvideo[height<=1080][vcodec^=avc1][protocol^=http]+bestaudio[protocol^=http]/best[height<=1080][protocol^=http]'
    else:
        raise ValueError('Unknown media kind')
    timeout_sec = DEFAULT_SOURCE_COMMAND_TIMEOUT_SEC
    if kind == 'video' and _is_youtube(url):
        timeout_sec = YOUTUBE_VIDEO_RESOLVE_TIMEOUT_SEC
    data = _extract(url, session, selector=selector, timeout_sec=timeout_sec)
    try:
        return ResolvedMedia(data, session=session, source_url=url, kind=kind)
    except (ValueError, TypeError, OSError):
        raise invalid_media() from None


def _handoff(url, kind, session, media):
    if media is None:
        media = resolve_media(url, kind=kind, session=session)
    media.check(session, url)
    if media.kind != kind:
        raise invalid_media()
    session.close_source()
    return media


def download_audio(url: str, dest: Path, on_progress: Callable[[int], None], *, session,
                   limit_sec: float | None = None, media: ResolvedMedia | None = None) -> Path:
    media = _handoff(url, 'audio', session, media)
    if limit_sec is not None:
        result = download_range(media, dest, session, duration=limit_sec, audio_only=True)
        on_progress(100)
        return result
    return download_file(media, dest, session, on_progress)


def download_section(url: str, start: float, end: float, dest: Path, *, session,
                     media: ResolvedMedia | None = None) -> Path:
    media = _handoff(url, 'video', session, media)
    return download_range(media, dest, session, start=start, duration=end-start)
