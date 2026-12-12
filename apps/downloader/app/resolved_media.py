"""Private transfer data bound to one source attempt; never persisted."""
from __future__ import annotations

import time
from types import MappingProxyType
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request

from app.errors import JobError
from app.source_provider import session_cookie_jar


def invalid_media():
    return JobError('INTERNAL', 'The source did not provide transferable media.', reason='EXTRACTOR')


def media_url(value):
    if not isinstance(value, str):
        raise invalid_media()
    parsed = urlsplit(value)
    if parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username or parsed.password or parsed.fragment:
        raise invalid_media()
    return parsed


class MediaTrack:
    __slots__ = ('audio', 'headers', 'url', 'video')

    def __init__(self, data, parent, session, jar):
        self.url = data.get('url')
        media_url(self.url)
        headers = {**parent.get('http_headers', {}), **data.get('http_headers', {})}
        self.headers = {str(key).lower(): str(value) for key, value in headers.items()
                        if str(key).lower() not in {'proxy-authorization', 'proxy-connection', 'host', 'content-length', 'cookie'}}
        # Some selected formats use a native client with its own required UA.
        # The source extractor already used the browser identity; preserve the
        # private format headers returned for the signed direct transfer.
        self.headers.setdefault('user-agent', session.user_agent)
        request = Request(self.url)
        jar.add_cookie_header(request)
        if request.has_header('Cookie'):
            self.headers['cookie'] = request.get_header('Cookie')
        if any('\r' in key+value or '\n' in key+value for key, value in self.headers.items()):
            raise invalid_media()
        self.headers = MappingProxyType(self.headers)
        self.video = data.get('vcodec') not in (None, 'none')
        self.audio = data.get('acodec') not in (None, 'none')

    def __repr__(self):
        return 'MediaTrack(<private>)'


class ResolvedMedia:
    __slots__ = ('_deadline', '_session', '_source_url', 'kind', 'tracks')

    def __init__(self, data, *, session, source_url, kind):
        session.check_source()
        self._session, self._source_url, self.kind = session, source_url, kind
        jar = session_cookie_jar(session)
        formats = data.get('requested_formats') or [data]
        if not isinstance(formats, list) or not 1 <= len(formats) <= 2 or kind not in ('audio', 'video'):
            raise invalid_media()
        self.tracks = tuple(MediaTrack(item, data, session, jar) for item in formats)
        expiry = session.expires_at - 60
        for track in self.tracks:
            encoded = parse_qs(media_url(track.url).query).get('expire', [])
            if encoded and encoded[0].isdigit():
                expiry = min(expiry, int(encoded[0])-5)
        self._deadline = time.monotonic() + expiry-time.time()

    def __repr__(self):
        return 'ResolvedMedia(<private>)'

    def check(self, session, source_url=None):
        session.check_active()
        if session is not self._session or (source_url is not None and source_url != self._source_url):
            raise JobError('INTERNAL', 'Media does not belong to this attempt.', True, reason='BROWSER_CONFIG')
        if time.monotonic() >= self._deadline:
            raise JobError('INTERNAL', 'The media link has expired.', reason='SESSION_EXPIRED')

    def timeout(self, session, maximum=15):
        self.check(session)
        return max(.001, min(session.operation_timeout(maximum), self._deadline-time.monotonic()))
