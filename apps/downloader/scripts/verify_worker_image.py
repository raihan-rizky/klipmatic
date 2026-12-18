"""Offline image smoke: real Chrome MCP, local authenticated proxy, real media.

Run in a disposable container with --network none and a writable SOURCE_SESSION_ROOT.
All content and proxy credentials below are explicitly synthetic test fixtures.
"""
import argparse
import base64
import http.client
import json
import os
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from time import monotonic
from unittest.mock import patch
from urllib.parse import urlsplit

from app import source_session
from app.browser_protocol import BrowserRunner
from app.session_resources import is_alive
from app.source_runtime import source_limits, validate_source_runtime

from scripts.verify_source_download import verify


def _browser_process_roles(owned):
    roles = set()
    chrome_path = os.fsencode(os.environ.get('BROWSER_EXECUTABLE', '/opt/chrome/chrome-linux64/chrome'))
    for identity in owned:
        if not is_alive(identity):
            continue
        try:
            argv = Path(f'/proc/{identity.pid}/cmdline').read_bytes().split(b'\0')
        except OSError:
            continue
        if not is_alive(identity):
            continue
        if argv[0] == chrome_path and not any(arg.startswith(b'--type=') for arg in argv[1:]):
            roles.add('chrome')
        if argv[0] == b'chrome-devtools-mcp' or any(
            arg.endswith(b'/chrome-devtools-mcp/out/Default/gen/src/bin/chrome-devtools-mcp.js') for arg in argv
        ):
            roles.add('mcp')
    return roles


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--report', type=Path, required=True)
    args = parser.parse_args(argv)
    os.umask(0o077)
    limits = source_limits()
    limits.root.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='image-fixture-', dir=limits.root.parent) as directory:
        root = Path(directory)
        media = root/'fixture.mp4'
        subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=24:d=6',
            '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-c:v', 'libx264', '-threads', '1',
            '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', str(media)], check=True, timeout=30)
        content = media.read_bytes()
        state = {'proxy_media_requests': 0, 'proxy_resolutions': 0, 'direct_media_bytes': 0, 'identities': {}}
        browser_pss_sampled = threading.Event()
        max_check_ms = 0
        check_resources = source_session.check_resources

        def measure_resources(limits, manifest, *, phase=None):
            nonlocal max_check_ms
            started = monotonic()
            sample = check_resources(limits, manifest, phase=phase)
            max_check_ms = max(max_check_ms, round((monotonic() - started) * 1000))
            if (phase == 'bootstrap' and sample.complete and sample.pss_bytes > 0
                    and _browser_process_roles(manifest.owned) == {'chrome', 'mcp'}):
                browser_pss_sampled.set()
            return sample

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
                if path == '/source.html' and not browser_pss_sampled.wait(10):
                    self.send_error(503)
                    return
                if path == '/egress':
                    body, mime = b'{"ip":"203.0.113.250"}', 'application/json'
                elif path == '/fixture.json':
                    body = json.dumps({'id': 'fixture', 'title': 'Synthetic image fixture', 'duration': 6,
                        'formats': [{'format_id': 'muxed', 'url': source_url.replace('/source.html', '/fixture.mp4'),
                            'ext': 'mp4', 'vcodec': 'avc1', 'acodec': 'mp4a', 'height': 90}]}).encode()
                    mime = 'application/json'
                elif path == '/fixture.mp4':
                    body, mime = content, 'video/mp4'
                else:
                    body = b'<!doctype html><title>Klipmatic synthetic image fixture</title><video preload="none" controls><source src="/fixture.mp4" type="video/mp4"></video>'
                    mime = 'text/html'
                status, extra = 200, {}
                if path == '/fixture.mp4' and self.headers.get('Range'):
                    start, end = self.headers['Range'].removeprefix('bytes=').split('-', 1)
                    start, end = int(start or 0), min(int(end) if end else len(body)-1, len(body)-1)
                    extra['Content-Range'] = f'bytes {start}-{end}/{len(body)}'
                    body, status = body[start:end+1], 206
                self.send_response(status)
                self.send_header('Content-Type', mime)
                self.send_header('Content-Length', str(len(body)))
                self.send_header('Accept-Ranges', 'bytes')
                self.send_header('Set-Cookie', 'fixture=test-only; Path=/; HttpOnly; SameSite=Lax')
                for key, value in extra.items():
                    self.send_header(key, value)
                self.end_headers()
                if not head:
                    try:
                        self.wfile.write(body)
                        if path == '/fixture.mp4':
                            state['direct_media_bytes'] += len(body)
                    except (ConnectionResetError, BrokenPipeError):
                        pass

        origin = ThreadingHTTPServer(('127.0.0.1', 0), Origin)
        source_url = f'http://127.0.0.1:{origin.server_port}/source.html'

        class Proxy(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_CONNECT(self):
                self.send_error(502)  # Browser background requests cannot escape this fixture.

            def do_HEAD(self):
                self.respond(head=True)

            def do_GET(self):
                self.respond()

            def respond(self, head=False):
                auth = self.headers.get('Proxy-Authorization', '')
                try:
                    user, password = base64.b64decode(auth.removeprefix('Basic ')).decode().split(':', 1)
                    assert user.startswith('fixture-') and password == 'test-only'
                except (ValueError, AssertionError):
                    self.send_error(407)
                    return
                parsed = urlsplit(self.path)
                if parsed.hostname != '127.0.0.1' or parsed.port != origin.server_port:
                    self.send_error(502)
                    return
                if parsed.path == '/fixture.mp4':
                    state['proxy_media_requests'] += 1
                    self.send_error(403)
                    return
                if parsed.path == '/fixture.json' and not head:
                    state['proxy_resolutions'] += 1
                if parsed.path == '/egress':
                    identities = state['identities']
                    identities.setdefault(user, f'198.51.100.{len(identities)+1}')
                    body = json.dumps({'ip': identities[user]}).encode()
                    self.send_response(200)
                    self.send_header('Content-Type', 'application/json')
                    self.send_header('Content-Length', str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                connection = http.client.HTTPConnection('127.0.0.1', origin.server_port, timeout=10)
                try:
                    headers = {key: value for key, value in self.headers.items() if key.lower() not in {'proxy-authorization', 'proxy-connection'}}
                    connection.request(self.command, parsed.path, headers=headers)
                    response = connection.getresponse()
                    body = response.read()
                    self.send_response(response.status)
                    for key, value in response.getheaders():
                        if key.lower() not in {'server', 'date', 'connection', 'transfer-encoding'}:
                            self.send_header(key, value)
                    self.end_headers()
                    if not head:
                        self.wfile.write(body)
                finally:
                    connection.close()

        proxy = ThreadingHTTPServer(('127.0.0.1', 0), Proxy)
        threads = [threading.Thread(target=server.serve_forever, kwargs={'poll_interval': .05}, daemon=True) for server in (origin, proxy)]
        for thread in threads:
            thread.start()
        config = root/'test-proxy.json'
        config.write_text(json.dumps({'host': '127.0.0.1', 'port': proxy.server_port,
            'usernameTemplate': 'fixture-{session}', 'password': 'test-only',
            'fingerprintKey': 'image-smoke-test-only-32-byte-key!', 'ttlSeconds': 600,
            'egressUrl': f'http://127.0.0.1:{origin.server_port}/egress'}))
        os.environ['CLIPROXY_SESSION_CONFIG_FILE'] = str(config)
        # A synthetic extractor defines the loopback test site's format. The
        # pinned yt-dlp subprocess still performs actual authenticated HTTP;
        # production source commands continue to disable external plugins.
        plugin = root/'plugins/image_fixture/yt_dlp_plugins/extractor'
        plugin.mkdir(parents=True)
        (plugin/'klipmatic_image_fixture.py').write_text('''from yt_dlp.extractor.common import InfoExtractor
class KlipmaticImageFixtureIE(InfoExtractor):
    _VALID_URL = r'http://127\\.0\\.0\\.1:\\d+/source\\.html'
    def _real_extract(self, url):
        return self._download_json(url.replace('/source.html', '/fixture.json'), 'fixture')
''')
        from app import source_provider
        command = source_provider.run_command

        def fixture_command(arguments, **options):
            return command([*arguments, '--plugin-dirs', str(root/'plugins')], **options)

        source_provider.run_command = fixture_command
        try:
            validate_source_runtime()
            with patch.object(source_session, 'check_resources', measure_resources):
                report = verify(source_url, audio_seconds=5, segment_seconds=1, runner=BrowserRunner(), limits=limits)
            report['fixture'] = True
            report['fixture_extractor'] = True
            report['proxy_media_requests'] = state['proxy_media_requests']
            report['proxy_resolutions'] = state['proxy_resolutions']
            report['origin_direct_body_bytes'] = state['direct_media_bytes']
            report['memory_sampling'] = {
                'chrome_mcp_pss_complete': browser_pss_sampled.is_set(),
                'max_check_ms': max_check_ms,
            }
            report['ok'] = (report['ok'] and state['proxy_media_requests'] == 0
                            and state['proxy_resolutions'] >= 2 and state['direct_media_bytes'] > 0
                            and browser_pss_sampled.is_set() and max_check_ms < limits.heartbeat_sec * 1000)
        finally:
            source_provider.run_command = command
            for server in (origin, proxy):
                server.shutdown()
                server.server_close()
            for thread in threads:
                thread.join(timeout=2)
        args.report.write_text(json.dumps(report, indent=2)+'\n')
        # The CI runner uploads this synthetic report outside the root-owned container.
        args.report.chmod(0o644)
        print(json.dumps(report))
        return 0 if report['ok'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
