"""Isolated pinned yt-dlp invocation with safe, structured HTTP failures."""
from __future__ import annotations

import json
import re
import sys
from urllib.parse import urlsplit

import yt_dlp
from yt_dlp.globals import plugin_dirs
from yt_dlp.networking.exceptions import HTTPError, ProxyError

from app.errors import JobError
from app.source_errors import classify_source_error, http_error


class QuietLogger:
    def debug(self, *_):
        pass

    def warning(self, *_):
        pass

    def error(self, *_):
        pass


class SourceDownloader(yt_dlp.YoutubeDL):
    def urlopen(self, request):
        try:
            return super().urlopen(request)
        except HTTPError as error:
            host = urlsplit(error.response.url).hostname
            source_access = host in ('www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com',
                                     'youtubei.googleapis.com')
            failure = http_error(error.status, error.response.headers.get('Retry-After'), source_access=source_access)
            if failure.reason not in {'RATE_LIMIT', 'SOURCE_RESTRICTED'} and failure.retry_after is None:
                raise
            # yt-dlp can catch player transport errors and try other clients.
            error.close()
            raise failure from None


def proxy_failure(error):
    tunnel = re.search(r'(?:tunnel connection failed:\s*|CONNECT tunnel failed,\s*response\s+)'
                       r'([1-5]\d{2})(?:\s+UPSTREAM([1-5]\d{2}))?\b', str(error), re.IGNORECASE)
    status = int(tunnel[2] or tunnel[1]) if tunnel else None
    if status in (401, 407, 597):
        return JobError('INTERNAL', 'Source proxy authentication failed.', True, reason='PROXY_AUTH',
                        http_status=407 if status == 597 else status, response_from='proxy')
    return JobError('INTERNAL', 'Source proxy did not connect.', reason='PROXY_UNAVAILABLE',
                    http_status=status, response_from='proxy')


def failure_record(error):
    pending, seen = [error], set()
    while pending and len(seen) < 24:
        current = pending.pop()
        if current is None or id(current) in seen:
            continue
        seen.add(id(current))
        if isinstance(current, JobError):
            return current
        if isinstance(current, ProxyError):
            return proxy_failure(current)
        response = getattr(current, 'response', None)
        status = getattr(current, 'status', None) or getattr(current, 'code', None)
        headers = getattr(response, 'headers', None) or getattr(current, 'headers', None)
        if type(status) is int and 100 <= status <= 599:
            return http_error(status, headers.get('Retry-After') if headers is not None else None)
        pending.extend(getattr(current, name, None) for name in ('cause', '__cause__', '__context__'))
        original = getattr(current, 'exc_info', None)
        if isinstance(original, tuple) and len(original) >= 2:
            pending.append(original[1])
    return classify_source_error(str(error))


def main(argv=None):
    try:
        parsed = yt_dlp.parse_options(argv)
        if len(parsed.urls) != 1:
            raise ValueError('Exactly one source is required')
        plugin_dirs.value = parsed.options.plugin_dirs
        if plugin_dirs.value:
            yt_dlp._load_all_plugins()
        options = {**parsed.ydl_opts, 'dump_single_json': False, 'forcejson': False,
                   'logger': QuietLogger(), 'quiet': True, 'no_warnings': True,
                   'cachedir': False, 'skip_download': True, 'ignoreerrors': False}
        with SourceDownloader(options) as extractor:
            captions = bool(options.get('writesubtitles') or options.get('writeautomaticsub'))
            data = extractor.extract_info(parsed.urls[0], download=captions)
            if not isinstance(data, dict):
                raise TypeError('No source result')
            print(json.dumps(extractor.sanitize_info(data)))
        return 0
    except Exception as error:  # noqa: BLE001 - redact errors at the subprocess boundary
        failure = failure_record(error)
        print(json.dumps({'code': failure.code, 'reason': failure.reason, 'terminal': failure.terminal,
                          'http_status': failure.http_status, 'response_from': failure.response_from,
                          'retry_after': failure.retry_after.isoformat() if failure.retry_after else None}), file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
