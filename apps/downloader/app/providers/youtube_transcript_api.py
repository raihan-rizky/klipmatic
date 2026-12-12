from __future__ import annotations

import logging
import os
import re
from collections.abc import Mapping
from dataclasses import replace
from urllib.parse import parse_qs, urlparse

import requests

from app.errors import JobError, StaleAttempt
from app.providers.transcription import TranscriptResult
from app.providers.youtube_captions import parse_json3
from app.source_errors import http_error
from app.source_provider import session_cookie_jar

log = logging.getLogger(__name__)
_VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
DEFAULT_LANGUAGES = ("id", "id-ID", "en")
DEFAULT_MIN_WORDS = 20


def _env(source: Mapping[str, str] | None) -> Mapping[str, str]:
    return source if source is not None else os.environ


def extract_video_id(url: str) -> str:
    parsed = urlparse(url)
    host = parsed.netloc.lower().split(":", 1)[0]
    if host in {"youtu.be", "www.youtu.be"}:
        candidate = parsed.path.strip("/").split("/", 1)[0]
    elif host in {'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'}:
        if parsed.path == "/watch":
            candidate = parse_qs(parsed.query).get("v", [""])[0]
        elif parsed.path.startswith(("/shorts/", "/embed/", "/live/")):
            candidate = parsed.path.split("/")[2]
        else:
            candidate = ""
    else:
        candidate = ""
    if not _VIDEO_ID_RE.fullmatch(candidate):
        raise ValueError("URL tidak berisi video ID YouTube yang valid")
    return candidate


def _languages(env: Mapping[str, str] | None) -> list[str]:
    raw = _env(env).get("YOUTUBE_CAPTION_LANGS", ",".join(DEFAULT_LANGUAGES))
    return [part.strip() for part in raw.split(",") if part.strip()] or list(DEFAULT_LANGUAGES)


def _min_words(env: Mapping[str, str] | None) -> int:
    try:
        return max(1, int(_env(env).get("YOUTUBE_TRANSCRIPT_MIN_WORDS", DEFAULT_MIN_WORDS)))
    except (TypeError, ValueError):
        return DEFAULT_MIN_WORDS


class TranscriptHttpSession(requests.Session):
    def __init__(self, session):
        super().__init__()
        self._source_session = session
        self.trust_env = False
        self.proxies = {'http': session.proxy_url, 'https': session.proxy_url}
        self.headers['User-Agent'] = session.user_agent
        self.cookies = session_cookie_jar(session)

    def request(self, method, url, **kwargs):
        self._source_session.check_source()
        kwargs['timeout'] = self._source_session.operation_timeout(20)
        response = super().request(method, url, **kwargs)
        self._source_session.check_source()
        if response.status_code in (403, 407, 429):
            error = http_error(response.status_code, response.headers.get('Retry-After'))
            response.close()
            raise error
        return response


def _client(session):
    from youtube_transcript_api import YouTubeTranscriptApi

    session.check_source()
    transport = TranscriptHttpSession(session)
    return YouTubeTranscriptApi(http_client=transport), transport


def fetch_youtube_transcript(
    url: str,
    duration_sec: int,
    *,
    session,
    env: Mapping[str, str] | None = None,
    client=None,
) -> TranscriptResult | None:
    """Fetch a free, self-hosted YouTube transcript with timestamped words."""
    video_id = extract_video_id(url)
    session.check_source()
    transport = None
    if client is None:
        client, transport = _client(session)
    languages = _languages(env)
    try:
        fetched = client.fetch(video_id, languages=languages)
    except StaleAttempt:
        raise
    except JobError as error:
        if error.terminal or error.http_status == 429 or error.reason not in {'SOURCE_HTTP', 'SOURCE_NETWORK', 'SOURCE_TIMEOUT'}:
            raise
        return None
    except Exception as error:  # noqa: BLE001 - exceptions vary by library version
        log.info("youtube transcript fallback unavailable: %s", type(error).__name__)
        return None
    finally:
        if transport is not None:
            transport.close()
    session.check_source()

    snippets = getattr(fetched, "snippets", None)
    if snippets is None:
        snippets = fetched
    try:
        events = [{'tStartMs': float(getattr(item, 'start', 0))*1000,
                   'dDurationMs': float(getattr(item, 'duration', 0))*1000,
                   'segs': [{'utf8': str(getattr(item, 'text', '') or '')}]}
                  for item in snippets or [] if float(getattr(item, 'duration', 0)) > 0]
        result = parse_json3({'events': events}, language=getattr(fetched, 'language_code', None) or languages[0],
            duration_sec=duration_sec, env={**_env(env), 'YOUTUBE_CAPTION_MIN_WORDS': str(_min_words(env))})
        return replace(result, provider='youtube_transcript_api') if result else None
    except (TypeError, ValueError, OverflowError):
        return None
