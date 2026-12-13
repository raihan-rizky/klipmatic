"""Real pinned yt-dlp/FFmpeg against an HTTP origin and a recording proxy."""
import http.client
import json
import subprocess
import sys
import threading
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlsplit

import pytest
from app.browser_protocol import SessionRequest
from app.session_resources import SessionLimits
from app.source_session import job_source_session, source_session

from tests.browser_fakes import FakeRunner


class FixtureServer(ThreadingHTTPServer):
    def handle_error(self, request, client_address):
        if not isinstance(sys.exception(), (ConnectionResetError, BrokenPipeError)):
            super().handle_error(request, client_address)


@pytest.fixture(scope='session')
def synthetic_media(tmp_path_factory):
    folder = tmp_path_factory.mktemp('source-fixtures')
    audio, video = folder/'audio.webm', folder/'video.mp4'
    subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
                    '-c:a', 'libopus', '-threads', '1', str(audio)], check=True, timeout=60)
    subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=24:d=3',
                    '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(video)],
                   check=True, timeout=60)
    return {'/audio.webm': (audio.read_bytes(), 'audio/webm'), '/video.mp4': (video.read_bytes(), 'video/mp4')}


@pytest.fixture
def media_origin(tmp_path, monkeypatch, request, synthetic_media):
    state = SimpleNamespace(calls=[], proxy_closed=False, media_status=200, metadata_status=200, retry_after=None,
                            stall_media=False, empty_media=False, require_bounded_ranges=False,
                            redirect_media_to=None, followup_status=None, corrupt_followup_range=False,
                            max_range_bytes=None,
                            media_redirects_remaining=0,
                            media_user_agent=None,
                            media_started=threading.Event(), release_media=threading.Event())
    files = synthetic_media
    state.audio_size = len(files['/audio.webm'][0])
    state.egress = 'a'*64
    state.runners = []
    state.lifetime = 1800
    state.bootstrap_error = None

    class Origin(BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'

        def log_message(self, *_):
            pass

        def do_HEAD(self):
            self.respond(head=True)

        def do_GET(self):
            self.respond()

        def respond(self, head=False):
            path = urlsplit(self.path).path
            state.calls.append({'path': path, 'egress': self.headers.get('X-Test-Egress'),
                'ua': self.headers.get('User-Agent'), 'cookie': self.headers.get('Cookie'),
                'proxy_closed': state.proxy_closed, 'method': self.command, 'range': self.headers.get('Range'),
                'connection_id': self.client_address[1]})
            status, extra = 200, {}
            if path.startswith('/watch/'):
                body = json.dumps({'id': 'fixture', 'title': 'Local media', 'duration': 3,
                    'formats': [
                        {'format_id': 'audio', 'url': state.direct+'/audio.webm', 'ext': 'webm', 'vcodec': 'none', 'acodec': 'opus', 'abr': 96,
                         **({'http_headers': {'User-Agent': state.media_user_agent}} if state.media_user_agent else {})},
                        {'format_id': 'video', 'url': state.direct+'/video.mp4', 'ext': 'mp4', 'vcodec': 'avc1', 'acodec': 'none', 'height': 90},
                    ], 'subtitles': {'id': [{'url': state.source_base+'/caption', 'ext': 'json3'}]}}).encode()
                content_type, status = 'application/json', state.metadata_status
            elif path == '/caption':
                body = json.dumps({'events': [{'tStartMs': 0, 'dDurationMs': 3000,
                    'segs': [{'utf8': 'satu dua tiga empat lima enam tujuh delapan sembilan sepuluh'}]}]}).encode()
                content_type = 'application/json'
            elif path in files:
                body, content_type = files[path]
                if state.empty_media:
                    body = b''
                status = state.media_status
                if state.media_user_agent and self.headers.get('User-Agent') != state.media_user_agent:
                    status = 403
                is_followup = sum(call['path'] == path for call in state.calls) > 1
                if is_followup and state.followup_status is not None:
                    status = state.followup_status
                if state.require_bounded_ranges and (not self.headers.get('Range') or self.headers['Range'].endswith('-')):
                    status = 302
                    extra['Location'] = state.direct+path
                if state.redirect_media_to:
                    status = 302
                    extra['Location'] = state.redirect_media_to
                if state.media_redirects_remaining:
                    status = 302
                    extra['Location'] = state.direct+path+'?hop='+str(state.media_redirects_remaining)
                    state.media_redirects_remaining -= 1
                if status == 200 and self.headers.get('Range'):
                    start_text, end_text = self.headers['Range'].removeprefix('bytes=').split('-', 1)
                    start, end = int(start_text or 0), int(end_text) if end_text else len(body)-1
                    too_large = state.max_range_bytes is not None and end-start+1 > state.max_range_bytes
                    end = min(end, len(body)-1)
                    extra['Content-Range'] = f'bytes {start}-{end}/{len(body)}'
                    if is_followup and state.corrupt_followup_range:
                        extra['Content-Range'] = f'bytes {start+1}-{end}/{len(body)}'
                    body, status = body[start:end+1], 206
                    if too_large:
                        status = 403
            else:
                body, content_type, status = b'', 'text/plain', 404
            if status >= 400:
                body = b'unavailable'
            self.send_response(status)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Accept-Ranges', 'bytes')
            for key, value in extra.items():
                self.send_header(key, value)
            if state.retry_after:
                self.send_header('Retry-After', state.retry_after)
            self.end_headers()
            if not head:
                try:
                    if path in files and state.stall_media:
                        self.wfile.write(body[:1])
                        self.wfile.flush()
                        state.media_started.set()
                        state.release_media.wait(30)
                        body = body[1:]
                    self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError):
                    pass

    origin = FixtureServer(('127.0.0.1', 0), Origin)
    state.direct = f'http://127.0.0.1:{origin.server_port}'
    state.source_base = f'http://source.test:{origin.server_port}'
    state.url = state.source_base+'/watch/fixture'

    class Proxy(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_GET(self):
            parsed = urlsplit(self.path)
            connection = http.client.HTTPConnection('127.0.0.1', origin.server_port, timeout=5)
            try:
                headers = {key: value for key, value in self.headers.items() if key.lower() not in {'proxy-authorization', 'proxy-connection'}}
                headers['X-Test-Egress'] = state.egress
                connection.request('GET', parsed.path + ('?'+parsed.query if parsed.query else ''), headers=headers)
                response = connection.getresponse()
                body = response.read()
                self.send_response(response.status)
                for key, value in response.getheaders():
                    if key.lower() not in {'server', 'date', 'connection', 'transfer-encoding'}:
                        self.send_header(key, value)
                self.end_headers()
                self.wfile.write(body)
            finally:
                connection.close()

    proxy = FixtureServer(('127.0.0.1', 0), Proxy)
    threads = [threading.Thread(target=server.serve_forever, kwargs={'poll_interval': .02}, daemon=True)
               for server in (origin, proxy)]
    for thread in threads:
        thread.start()

    plugin = tmp_path/'plugins/local_fixture/yt_dlp_plugins/extractor'
    plugin.mkdir(parents=True)
    (plugin/'klipmatic_fixture.py').write_text('''from yt_dlp.extractor.common import InfoExtractor
class KlipmaticFixtureIE(InfoExtractor):
    _VALID_URL = r'http://source\\.test:\\d+/watch/(?P<id>[a-z]+)'
    def _real_extract(self, url):
        return self._download_json(url, self._match_id(url))
''')
    # The isolated container's /tmp is noexec. Invoke the installed, pinned
    # extractor through Python and add only this local fixture extractor.
    from app.subprocesses import run_command
    def fixture_extractor(args, **kwargs):
        result = run_command([*args, '--plugin-dirs', str(tmp_path/'plugins')], **kwargs)
        if result.returncode and state.metadata_status == 200:
            raise AssertionError('Local fixture extraction failed: ' + result.stderr)
        return result
    monkeypatch.setattr('app.source_provider.run_command', fixture_extractor)

    class Runner(FakeRunner):
        def start(self, *args, **kwargs):
            nonlocal proxy
            if state.bootstrap_error:
                raise state.bootstrap_error
            if state.proxy_closed:
                proxy = FixtureServer(('127.0.0.1', 0), Proxy)
                thread = threading.Thread(target=proxy.serve_forever, kwargs={'poll_interval': .02}, daemon=True)
                threads.append(thread)
                thread.start()
                state.proxy_closed = False
            self.lifetime = state.lifetime
            callback = kwargs['on_event']
            kwargs['on_event'] = lambda event, data: callback(event, {'egressFingerprint': state.egress} if event == 'lease_verified' else data)
            handle = super().start(*args, **kwargs)
            handle.ready.egress_fingerprint = state.egress
            handle.ready.proxy_url = f'http://127.0.0.1:{proxy.server_port}'
            handle.ready.cookie_file.write_text('# Netscape HTTP Cookie File\n'
                'source.test\tFALSE\t/\tFALSE\t0\tsession\tprivate-cookie\n'
                '127.0.0.1\tFALSE\t/\tFALSE\t0\tsession\tprivate-cookie\n')
            return handle

        def cancel(self):
            super().cancel()
            if not state.proxy_closed:
                state.proxy_closed = True
                proxy.shutdown()
                proxy.server_close()

    try:
        limits = SessionLimits(root=tmp_path/'sessions', disk_path=Path('/work'), min_memory_bytes=0, heartbeat_sec=.1, poll_sec=.05)
        state.limits = limits

        @contextmanager
        def factory(conn, job, url):
            state.egress = format(len(state.runners)+1, '064x')
            runner = Runner()
            state.runners.append(runner)
            with job_source_session(conn, job, url, runner=runner, limits=limits) as session:
                state.session = session
                yield session

        state.session_factory = factory
        state.runner_factory = Runner
        if getattr(request, 'param', None) == 'factory':
            yield state
            return
        request = SessionRequest('fixture', 1, 'test-worker', state.url, ())
        with source_session(request, runner=Runner(), limits=limits, heartbeat=lambda: None, observe=lambda *_: None) as session:
            state.session = session
            yield state
    finally:
        state.release_media.set()
        for server in (origin, proxy):
            server.shutdown()
            server.server_close()
        for thread in threads:
            thread.join(timeout=2)
