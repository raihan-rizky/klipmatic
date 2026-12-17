"""VPS-direct media streaming after the source browser/CLIProxy have closed."""
from __future__ import annotations

import http.client
import os
import re
import secrets
import socket
import ssl
import threading
from contextlib import closing, contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urljoin

from app.errors import JobError
from app.resolved_media import media_url
from app.source_errors import http_error
from app.source_provider import direct_env
from app.subprocesses import run_command

CHUNK_BYTES = 64 * 1024
MAX_REDIRECTS = 8


class _DirectTransport:
    """Private connection and redirected target, owned by one logical stream."""
    def __init__(self, track):
        self.target, self.headers = track.url, dict(track.headers)
        self.connection = self.origin = None

    def __repr__(self):
        return '_DirectTransport(<private>)'

    def connect(self, parsed, timeout):
        origin = parsed.scheme, parsed.hostname, parsed.port
        if self.connection is None or self.origin != origin:
            self.close()
            self.origin = origin
            if parsed.scheme == 'https':
                self.connection = http.client.HTTPSConnection(parsed.hostname, parsed.port,
                    context=ssl.create_default_context(), timeout=timeout)
            else:
                self.connection = http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=timeout)
        self.connection.timeout = timeout
        if self.connection.sock is None:
            self.connection.connect()
        self.connection.sock.settimeout(timeout)
        return self.connection

    def close(self):
        if self.connection is not None:
            self.connection.close()
        self.connection = self.origin = None


def _network_error(timeout=False):
    return JobError('INTERNAL', 'Direct media transfer did not complete.',
                    reason='SOURCE_TIMEOUT' if timeout else 'SOURCE_NETWORK', phase='downloading')


@contextmanager
def direct_response(media, track, session, *, range_header=None, cancelled=None, transport=None):
    media.check(session)
    if not session.source_closed:
        raise JobError('INTERNAL', 'Source access must close before transfer.', True, reason='BROWSER_CONFIG')
    owned_transport = transport is None
    transport = transport or _DirectTransport(track)
    target, headers = transport.target, dict(transport.headers)
    visited = {target}
    headers['accept-encoding'] = 'identity'
    if range_header:
        headers['range'] = range_header
    connection = response = active_socket = None
    reusable = False
    stopped, failures = threading.Event(), []

    def check():
        if failures:
            raise failures[0]
        media.check(session)
        if cancelled is not None and cancelled.is_set():
            raise _network_error()

    def watch():
        while not stopped.wait(.05):
            try:
                check()
            except Exception as error:  # noqa: BLE001 - forward thread failures to the caller
                failures.append(error)
                if active_socket is not None:
                    try:
                        # close() alone does not interrupt a buffered blocking read.
                        active_socket.shutdown(socket.SHUT_RDWR)
                    except OSError:
                        pass
                return

    watcher = threading.Thread(target=watch, name='direct-media-deadline', daemon=True)
    watcher.start()
    try:
        for redirect in range(MAX_REDIRECTS+1):
            check()
            parsed = media_url(target)
            connection = transport.connect(parsed, media.timeout(session))
            active_socket = connection.sock
            check()
            # http.client never consults HTTP_PROXY/ALL_PROXY or a global dispatcher.
            path = (parsed.path or '/') + ('?'+parsed.query if parsed.query else '')
            connection.request('GET', path, headers=headers)
            response = connection.getresponse()
            if record := getattr(session, 'record_transfer', None):
                record(status=response.status)
            if response.status not in (301, 302, 303, 307, 308):
                break
            location = response.getheader('Location')
            if not location or redirect == MAX_REDIRECTS:
                raise _network_error()
            next_url = urljoin(target, location)
            if next_url in visited:
                raise _network_error()
            visited.add(next_url)
            next_target = media_url(next_url)
            same_origin = (next_target.scheme, next_target.hostname, next_target.port) == (parsed.scheme, parsed.hostname, parsed.port)
            youtube_cdn = (parsed.scheme == next_target.scheme == 'https'
                           and parsed.port in (None, 443) and next_target.port in (None, 443)
                           and parsed.hostname.endswith('.googlevideo.com') and next_target.hostname.endswith('.googlevideo.com'))
            if not same_origin and not youtube_cdn:
                raise _network_error()
            if not same_origin:
                # Only harmless headers can cross origins; signing remains in the URL.
                headers = {key: value for key, value in headers.items() if key in {'user-agent', 'accept', 'accept-encoding', 'range'}}
            response.close()
            transport.close()
            active_socket = None
            response = connection = None
            target = next_url
        if response.status not in (200, 206):
            raise http_error(response.status, response.getheader('Retry-After'), phase='downloading')
        content_type = response.getheader('Content-Type', '').lower()
        if 'text/html' in content_type or 'application/json' in content_type:
            raise JobError('INTERNAL', 'The media response is not a media file.', reason='EXTRACTOR')
        transport.target = target
        transport.headers = {key: value for key, value in headers.items() if key != 'range'}
        yield response
        check()
        reusable = response.isclosed() and not response.will_close
    except TimeoutError:
        check()
        raise _network_error(True) from None
    except (OSError, http.client.HTTPException, ValueError):
        check()
        raise _network_error() from None
    except JobError:
        check()
        raise
    finally:
        stopped.set()
        watcher.join(timeout=2)
        if response is not None:
            response.close()
        if owned_transport or not reusable:
            transport.close()


def _requested_range(value):
    if value is None:
        return 0, None
    match = re.fullmatch(r'bytes=(\d+)-(\d*)', value)
    if not match:
        raise _network_error()
    start, end = int(match[1]), int(match[2]) if match[2] else None
    if start > 2**63-1 or (end is not None and (end < start or end > 2**63-1)):
        raise _network_error()
    return start, end


def _stream_parts(media, track, session, *, range_header=None, cancelled=None):
    with closing(_DirectTransport(track)) as transport:
        yield from _stream_ranges(media, track, session, transport, range_header=range_header, cancelled=cancelled)


def _stream_ranges(media, track, session, transport, *, range_header=None, cancelled=None):
    """One logical response assembled from contiguous bounded direct ranges."""
    start, requested_end = _requested_range(range_header)
    position, total, tag = start, None, None
    first = True
    while True:
        upper = min(position+CHUNK_BYTES-1, requested_end) if requested_end is not None else position+CHUNK_BYTES-1
        with direct_response(media, track, session, range_header=f'bytes={position}-{upper}',
                             cancelled=cancelled, transport=transport) as response:
            content_type = response.getheader('Content-Type', 'application/octet-stream')
            if response.status == 200:
                # Some origins do not support Range. A complete response is
                # usable from byte zero, but cannot stand in for a later seek.
                if not first or position != 0:
                    raise _network_error()
                raw_length = response.getheader('Content-Length')
                length = int(raw_length) if raw_length is not None else None
                if length is not None and length <= 0:
                    raise _network_error()
                take = min(length, requested_end+1) if requested_end is not None and length is not None else length
                headers = {'Content-Type': content_type}
                if take is not None:
                    headers['Content-Length'] = str(take)
                yield 200, headers
                count = 0
                while take is None or count < take:
                    media.check(session)
                    chunk = response.read1(min(64*1024, take-count) if take is not None else 64*1024)
                    if record := getattr(session, 'record_transfer', None):
                        record(body_bytes=len(chunk))
                    if not chunk:
                        break
                    count += len(chunk)
                    yield chunk
                if count == 0 or (take is not None and count != take):
                    raise _network_error()
                return

            match = re.fullmatch(r'bytes (\d+)-(\d+)/(\d+)', response.getheader('Content-Range', ''))
            if not match:
                raise _network_error()
            lower, last, size = map(int, match.groups())
            if lower != position or not position <= last <= upper or last >= size:
                raise _network_error()
            response_tag = response.getheader('ETag')
            if first:
                total, tag = size, response_tag
                requested_end = min(size-1, requested_end) if requested_end is not None else size-1
                headers = {'Content-Type': content_type, 'Content-Length': str(requested_end-start+1),
                           'Accept-Ranges': 'bytes'}
                if range_header is not None:
                    headers['Content-Range'] = f'bytes {start}-{requested_end}/{size}'
                yield (206 if range_header is not None else 200), headers
                first = False
            elif size != total or (tag is not None and response_tag != tag):
                raise _network_error()
            expected = last-position+1
            raw_length = response.getheader('Content-Length')
            if raw_length is not None and int(raw_length) != expected:
                raise _network_error()
            while expected:
                media.check(session)
                chunk = response.read1(min(64*1024, expected))
                if record := getattr(session, 'record_transfer', None):
                    record(body_bytes=len(chunk))
                if not chunk:
                    raise _network_error()
                expected -= len(chunk)
                yield chunk
            position = last+1
            if position > requested_end:
                return


@contextmanager
def media_stream(media, track, session, *, range_header=None, cancelled=None):
    parts = _stream_parts(media, track, session, range_header=range_header, cancelled=cancelled)
    try:
        status, headers = next(parts)
        yield status, headers, parts
    finally:
        parts.close()


def _destination(dest: Path, session):
    if not dest.resolve().is_relative_to(session.staging_dir.resolve()) or dest.is_symlink():
        raise JobError('INTERNAL', 'Transfer destination is outside this attempt.', True, reason='BROWSER_CONFIG')
    dest.parent.mkdir(parents=True, exist_ok=True)


def download_file(media, dest: Path, session, on_progress):
    _destination(dest, session)
    partial = dest.with_name(dest.name+'.part')
    try:
        with media_stream(media, media.tracks[0], session) as (_, headers, chunks), partial.open('wb') as output:
            length = int(headers.get('Content-Length', '0'))
            count = 0
            for chunk in chunks:
                media.check(session)
                output.write(chunk)
                count += len(chunk)
                if length:
                    on_progress(min(99, count*100//length))
            media.check(session)
            if count == 0 or (length and count != length):
                raise _network_error()
        partial.replace(dest)
        on_progress(100)
        return dest
    finally:
        partial.unlink(missing_ok=True)


@contextmanager
def _range_inputs(media, session):
    """FFmpeg gets loopback ranges; only this direct client holds private URLs."""
    token, failures = secrets.token_hex(16), []
    stopping = threading.Event()
    failure_lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_GET(self):
            parts = self.path.split('/')
            if len(parts) != 3 or parts[1] != token or not parts[2].isdigit() or int(parts[2]) >= len(media.tracks):
                self.send_error(404)
                return
            try:
                if stopping.is_set():
                    self.send_error(502)
                    return
                # Apply backpressure while FFmpeg is probing another input or
                # encoding its last frames. Otherwise the loopback send buffer
                # can fill with megabytes of unneeded upstream ranges.
                self.connection.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, CHUNK_BYTES)
                with media_stream(media, media.tracks[int(parts[2])], session,
                                  range_header=self.headers.get('Range'), cancelled=stopping) as (status, headers, chunks):
                    self.send_response(status)
                    for name, value in headers.items():
                        self.send_header(name, value)
                    self.end_headers()
                    for chunk in chunks:
                        if stopping.is_set():
                            break
                        media.check(session)
                        self.wfile.write(chunk)
            except JobError as error:
                with failure_lock:
                    if not stopping.is_set():
                        failures.append(error)
                        stopping.set()
                try:
                    self.send_error(502)
                except (BrokenPipeError, ConnectionResetError):
                    pass
            except (BrokenPipeError, ConnectionResetError):
                pass  # FFmpeg can finish a requested range before its source EOF.

    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    # All requests are deadline/cancellation bounded. Join them on close so a
    # completed FFmpeg process cannot leave an upstream media connection alive.
    server.daemon_threads = False
    thread = threading.Thread(target=server.serve_forever, kwargs={'poll_interval': .05}, daemon=True)
    thread.start()
    try:
        yield [f'http://127.0.0.1:{server.server_port}/{token}/{index}' for index in range(len(media.tracks))], failures
    finally:
        stopping.set()
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def download_range(media, dest: Path, session, *, start=0, duration, audio_only=False):
    _destination(dest, session)
    if start < 0 or duration <= 0:
        raise ValueError('Invalid media range')
    media.check(session)
    try:
        with _range_inputs(media, session) as (urls, failures):
            args = ['ffmpeg', '-nostdin', '-y', '-v', 'error']
            for url in urls:
                args += ['-http_proxy', '', '-protocol_whitelist', 'http,tcp',
                         '-probesize', '262144', '-analyzeduration', '500000', '-threads', '1']
                if start:
                    args += ['-ss', str(start)]
                args += ['-i', url]
            args += ['-t', str(duration), '-threads', '1']
            if audio_only:
                args += ['-vn', '-c:a', 'libopus', '-f', 'webm']
            else:
                video_index = next((i for i, track in enumerate(media.tracks) if track.video), 0)
                audio_index = next((i for i, track in enumerate(media.tracks) if track.audio), 0)
                args += ['-map', f'{video_index}:v:0', '-map', f'{audio_index}:a:0?', '-c:v', 'libx264',
                         '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', '-f', 'mp4']
            args.append(str(dest))
            result = run_command(args, tool='ffmpeg', operation='direct_media', timeout_sec=1800,
                                 env=direct_env(os.environ), session=session)
            if failures:
                raise failures[0]
            if result.returncode != 0 or not dest.exists() or dest.stat().st_size == 0:
                raise _network_error()
            media.check(session)
            return dest
    except BaseException:
        dest.unlink(missing_ok=True)
        raise
