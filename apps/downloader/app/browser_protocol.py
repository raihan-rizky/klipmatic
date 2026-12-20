"""Private, bounded JSONL transport to the pinned Chrome DevTools MCP helper."""
from __future__ import annotations

import json
import logging
import math
import os
import queue
import re
import subprocess
import sys
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

from app.errors import JobError
from app.observability import emit
from app.session_resources import discover_owned, process_identity, stop_owned
from app.source_errors import http_error

_CATEGORIES = frozenset({'PROTOCOL', 'BROWSER_CONFIG', 'PROXY_CONFIG', 'PROXY_AUTH', 'PROXY_UNAVAILABLE',
    'BROWSER_UNAVAILABLE', 'BROWSER_TIMEOUT', 'BROWSER_CLEANUP', 'SESSION_EXPIRED', 'SESSION_CANCELLED', 'UNSUPPORTED_PLATFORM'})
_PHASES = ('profile', 'allocate_proxy', 'persist_egress', 'launch_browser', 'browser_egress',
           'source_navigation', 'source_context', 'read_cookies', 'stop_browser', 'verify_egress', 'metadata')
_RESPONSE_ORIGINS = ('proxy', 'egress_probe', 'source')
_PLAYBACK_CODES = {
    'LOGIN_REQUIRED': 'SOURCE_BLOCKED',
    'ACCOUNT_REDIRECT': 'SOURCE_BLOCKED',
    'BOT_CHECK': 'SOURCE_BLOCKED',
    'CAPTCHA': 'SOURCE_BLOCKED',
    'CONTENT_CHECK_REQUIRED': 'SOURCE_BLOCKED',
    'UNPLAYABLE': 'SOURCE_BLOCKED',
    'ERROR': 'SOURCE_BLOCKED',
    'AGE_CHECK_REQUIRED': 'SOURCE_AGE_RESTRICTED',
    'AGE_VERIFICATION_REQUIRED': 'SOURCE_AGE_RESTRICTED',
    'GEO_RESTRICTED': 'SOURCE_GEOBLOCKED',
    'PRIVATE': 'SOURCE_UNAVAILABLE',
    'VIDEO_UNAVAILABLE': 'SOURCE_UNAVAILABLE',
}
log = logging.getLogger(__name__)


def session_error(reason, http_status=None):
    status = http_status if type(http_status) is int and 100 <= http_status <= 599 else None
    if reason == 'SOURCE_HTTP' and status is not None:
        return http_error(status)
    if reason == 'EXTRACTOR':
        return JobError('INTERNAL', 'Source extraction did not complete.', reason='EXTRACTOR')
    if reason == 'SOURCE_UNSUPPORTED':
        return JobError('SOURCE_UNSUPPORTED', 'This source is not supported.', True, reason='SOURCE_UNSUPPORTED')
    if reason == 'SOURCE_RESTRICTED':
        return JobError('SOURCE_BLOCKED', 'Source access was refused.', True, reason=reason, http_status=status)
    reason = reason if isinstance(reason, str) and reason in _CATEGORIES else 'PROTOCOL'
    return JobError('INTERNAL', 'The source session could not complete.',
                    reason in {'PROXY_AUTH', 'PROXY_CONFIG', 'BROWSER_CONFIG', 'UNSUPPORTED_PLATFORM'},
                    reason=reason, http_status=status)


def _decode_retry_after(after):
    if type(after) in (int, float) and after > 0:
        try:
            if math.isfinite(after):
                return datetime.fromtimestamp(after/1000, timezone.utc)
        except (ValueError, OverflowError, OSError):
            raise session_error('PROTOCOL') from None
    return None


def _decode_failure(data):
    if not isinstance(data, dict):
        raise session_error('PROTOCOL')
    phase = data.get('phase')
    response_from = data.get('responseFrom')
    playback = data.get('playbackReason')
    if (data.get('category') == 'SOURCE_RESTRICTED' and phase == 'source_context'
            and response_from == 'source' and data.get('httpStatus') is None
            and isinstance(playback, str) and playback in _PLAYBACK_CODES):
        code = _PLAYBACK_CODES[playback]
        failure = JobError(code, 'Source access was refused.', True, playback_reason=playback,
                           reason='SOURCE_UNAVAILABLE' if code == 'SOURCE_UNAVAILABLE' else 'SOURCE_RESTRICTED')
    else:
        failure = session_error(data.get('category'), data.get('httpStatus'))
    if phase in _PHASES:
        failure.phase = phase
    if response_from in _RESPONSE_ORIGINS:
        failure.response_from = response_from
    failure.retry_after = _decode_retry_after(data.get('retryAfterEpochMs'))
    return failure


@dataclass(frozen=True, slots=True)
class SessionRequest:
    job_id: str
    attempt: int
    worker_id: str
    url: str = field(repr=False)
    excluded_egress: tuple[str, ...] = field(repr=False)

    def __post_init__(self):
        parsed = urlsplit(self.url)
        if (not self.job_id or not self.worker_id or type(self.attempt) is not int or self.attempt < 1
                or parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username or parsed.password
                or any(not re.fullmatch('[a-f0-9]{64}', value) for value in self.excluded_egress)):
            raise ValueError('Invalid claimed source request')


class SessionReady:
    __slots__ = ('cookie_file', 'egress_fingerprint', 'expires_at', 'extractor_args', 'page_metadata', 'proxy_url',
                 'user_agent', 'resolved_url')

    def __init__(self, proxy_url, cookie_file, user_agent, egress_fingerprint, expires_at, extractor_args,
                 page_metadata=None, *, resolved_url=None):
        self.proxy_url, self.cookie_file, self.user_agent = proxy_url, Path(cookie_file), user_agent
        self.egress_fingerprint, self.expires_at, self.extractor_args = egress_fingerprint, expires_at, tuple(extractor_args)
        self.page_metadata = page_metadata
        self.resolved_url = resolved_url

    def __repr__(self):
        return 'SessionReady(<private>)'

    @classmethod
    def from_frame(cls, data, profile, request_url):
        try:
            proxy = urlsplit(data['proxyUrl'])
            cookie = Path(data['cookieFile'])
            expires = float(data['expiresAt']) / 1000
            if (proxy.scheme != 'http' or proxy.hostname not in ('127.0.0.1', '::1') or not proxy.port
                    or proxy.username or proxy.password or proxy.query or proxy.fragment
                    or cookie.is_symlink() or cookie.parent.resolve() != profile.resolve() or cookie.name != 'cookies.txt'
                    or not cookie.is_file() or not re.fullmatch('[a-f0-9]{64}', data['egressFingerprint'])
                    or not isinstance(data['userAgent'], str) or not data['userAgent'] or len(data['userAgent']) > 1024
                    or '\r' in data['userAgent'] or '\n' in data['userAgent'] or not math.isfinite(expires)
                    or not isinstance(data['extractorArgs'], list) or any(not isinstance(a, str) for a in data['extractorArgs'])):
                raise ValueError()
            resolved = data.get('resolvedUrl')
            if resolved is not None:
                host = urlsplit(request_url).hostname
                if host in {'vm.tiktok.com', 'vt.tiktok.com', 'www.tiktok.com'}:
                    pattern = r'https://www\.tiktok\.com/(?:@[\w.-]+|share)/video/\d{6,25}'
                elif host in {'fb.watch', 'www.facebook.com'}:
                    pattern = r'https://www\.facebook\.com/watch/\?v=\d{1,25}'
                else:
                    raise ValueError()
                if not re.fullmatch(pattern, resolved, re.ASCII):
                    raise ValueError()
            return cls(data['proxyUrl'], cookie, data['userAgent'], data['egressFingerprint'], expires,
                       data['extractorArgs'], data.get('pageMetadata'), resolved_url=resolved)
        except (KeyError, TypeError, ValueError):
            raise session_error('PROTOCOL') from None


class BrowserHandle:
    def __init__(self, process, profile):
        self.process, self.profile = process, profile
        self.identity = process_identity(process.pid)
        self.ready = None
        self.closed = False
        self.proxy_bytes = 0
        self._frames = queue.Queue(maxsize=16)
        self._rpc_lock, self._close_lock = threading.Lock(), threading.Lock()
        self._sequence = 0
        self._threads = [threading.Thread(target=self._read, daemon=True), threading.Thread(target=self._drain, daemon=True)]
        for thread in self._threads:
            thread.start()

    def _publish(self, frame):
        try:
            self._frames.put(frame, timeout=.2)
        except queue.Full:
            self.process.terminate()

    def _read(self):
        try:
            while line := self.process.stdout.readline(65537):
                if len(line) > 65536:
                    self._publish(session_error('PROTOCOL'))
                    return
                try:
                    frame = json.loads(line)
                    if not isinstance(frame, dict):
                        raise TypeError()
                except (TypeError, ValueError, UnicodeDecodeError):
                    self._publish(session_error('PROTOCOL'))
                    return
                # A relay can close between RPCs, including on SIGTERM or a bootstrap retry.
                if frame.get('event') == 'proxy_bytes':
                    count = frame.get('bytes')
                    if type(count) is int and 0 <= count < 2**53:
                        self.proxy_bytes += count
                    continue
                self._publish(frame)
        except (OSError, ValueError):
            pass
        finally:
            self._publish(session_error('BROWSER_UNAVAILABLE'))

    def _drain(self):
        try:
            while self.process.stderr.read(16384):
                pass  # Raw helper diagnostics may contain credentials/URLs.
        except (OSError, ValueError):
            pass

    def _write(self, frame):
        try:
            self.process.stdin.write((json.dumps(frame) + '\n').encode())
            self.process.stdin.flush()
        except (OSError, ValueError):
            raise session_error('BROWSER_UNAVAILABLE') from None

    def call(self, action, payload, timeout_sec, on_event=lambda *_: None):
        with self._rpc_lock:
            if self.closed:
                raise session_error('SESSION_CANCELLED')
            self._sequence += 1
            ident = self._sequence
            deadline = time.monotonic() + timeout_sec
            self._write({'id': ident, 'action': action, 'payload': payload})
            while True:
                try:
                    frame = self._frames.get(timeout=max(0, deadline-time.monotonic()))
                except queue.Empty:
                    raise session_error('BROWSER_TIMEOUT') from None
                if isinstance(frame, JobError):
                    raise frame
                if frame.get('id') != ident:
                    raise session_error('PROTOCOL')
                if 'event' in frame:
                    if action == 'start' and frame['event'] == 'bootstrap_retry':
                        failure = _decode_failure(frame.get('data'))
                        emit(log, 'source.bootstrap.retry', level=logging.WARNING, reason=failure.reason,
                             phase=failure.phase, http_status=failure.http_status, response_from=failure.response_from)
                        continue
                    if frame['event'] != 'lease_verified' or not isinstance(frame.get('data'), dict):
                        raise session_error('PROTOCOL')
                    fingerprint = frame['data'].get('egressFingerprint', '')
                    if not isinstance(fingerprint, str) or not re.fullmatch('[a-f0-9]{64}', fingerprint):
                        raise session_error('PROTOCOL')
                    on_event('lease_verified', {'egressFingerprint': fingerprint})
                    self._write({'id': ident, 'action': 'event_ack', 'event': 'lease_verified'})
                elif 'error' in frame:
                    failure = _decode_failure(frame['error'])
                    if action == 'metadata' and failure.phase is None:
                        failure.phase = 'metadata'
                    raise failure
                elif isinstance(frame.get('result'), dict):
                    return frame['result']
                else:
                    raise session_error('PROTOCOL')

    def metadata(self, url):
        remaining = self.ready.expires_at - time.time() - 60
        if remaining <= 0:
            raise session_error('SESSION_EXPIRED')
        return self.call('metadata', {'url': url}, min(25, remaining))

    def proxy_retry_after(self, status):
        remaining = self.ready.expires_at - time.time() - 60
        if remaining <= 0:
            raise session_error('SESSION_EXPIRED')
        result = self.call('proxy_retry_after', {'httpStatus': status}, min(3, remaining))
        return _decode_retry_after(result.get('retryAfterEpochMs'))

    def close(self):
        with self._close_lock:
            if self.closed:
                return
            owned = discover_owned(self.profile, [self.identity] if self.identity else [])
            if self.process.poll() is None:
                self.process.terminate()
                try:
                    self.process.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    stop_owned(owned)
                    self.process.wait(timeout=2)
            stop_owned(owned + discover_owned(self.profile, []))
            for thread in self._threads:
                thread.join(timeout=1)
            for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
                stream.close()
            self.closed = True


class BrowserRunner:
    def __init__(self, *, command=None):
        self.command = command or ['/usr/local/bin/node', str(Path(__file__).resolve().parents[1]/'browser-runtime/runner.mjs')]
        self._handle = None
        self._lock = threading.Lock()
        self._cancelled = False

    def start(self, request: SessionRequest, profile_dir: Path, *, timeout_sec: float, on_event):
        if sys.platform != 'linux':
            raise session_error('UNSUPPORTED_PLATFORM')
        timeout_sec = min(120, timeout_sec)
        if timeout_sec <= 0:
            raise session_error('BROWSER_TIMEOUT')
        with self._lock:
            if self._cancelled:
                raise session_error('SESSION_CANCELLED')
            if self._handle is not None and not self._handle.closed:
                raise session_error('BROWSER_CONFIG')
            env = {key: value for key, value in os.environ.items() if key.lower() not in {'http_proxy','https_proxy','all_proxy','no_proxy'}}
            try:
                process = subprocess.Popen(self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                           stderr=subprocess.PIPE, env=env, start_new_session=True)
            except OSError:
                raise session_error('BROWSER_UNAVAILABLE') from None
            handle = self._handle = BrowserHandle(process, profile_dir)
        payload = {'jobId': request.job_id, 'attempt': request.attempt, 'workerId': request.worker_id,
                   'url': request.url, 'excludedEgress': list(request.excluded_egress), 'profileDir': str(profile_dir),
                   'deadlineEpochMs': (time.time()+timeout_sec)*1000, 'requireLeaseAck': True}
        try:
            frame = handle.call('start', payload, timeout_sec, on_event)
            handle.ready = SessionReady.from_frame(frame, profile_dir, request.url)
            return handle
        except BaseException:
            try:
                handle.close()
            except Exception:  # noqa: BLE001 - give the source supervisor a stable cleanup failure
                raise session_error('BROWSER_CLEANUP') from None
            raise

    def cancel(self):
        with self._lock:
            self._cancelled = True
            handle = self._handle
        if handle is not None:
            handle.close()

    @property
    def proxy_bytes(self):
        return self._handle.proxy_bytes if self._handle else 0

    @property
    def identity(self):
        with self._lock:
            return self._handle.identity if self._handle else None
