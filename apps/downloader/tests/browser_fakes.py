import threading
import time

from app.browser_protocol import SessionReady


class FakeHandle:
    def __init__(self, profile, lifetime=1800):
        profile.mkdir()
        cookie = profile / 'cookies.txt'
        cookie.write_text('private-cookie')
        self.ready = SessionReady('http://127.0.0.1:43210', cookie, 'session-agent', 'a' * 64,
                                  time.time() + lifetime, ())
        self.closed = False

    def metadata(self, url):
        if self.closed:
            raise RuntimeError('source already closed')
        return {'title': 'fixture', 'duration': 120}

    def proxy_retry_after(self, status):
        return None

    def close(self):
        self.closed = True


class FakeRunner:
    def __init__(self, *, delay=0, lifetime=1800):
        self.delay, self.lifetime = delay, lifetime
        self.handles, self.requests = [], []
        self.cancelled = threading.Event()

    def start(self, request, profile_dir, *, timeout_sec, on_event):
        self.cancelled.clear()
        self.requests.append(request)
        handle = FakeHandle(profile_dir, self.lifetime)
        self.handles.append(handle)
        try:
            on_event('lease_verified', {'egressFingerprint': 'a' * 64})
            self.cancelled.wait(min(self.delay, timeout_sec))
            if self.delay >= timeout_sec or self.cancelled.is_set():
                from app.errors import JobError
                raise JobError('INTERNAL', 'Source preparation timed out.', reason='BROWSER_TIMEOUT')
            return handle
        except BaseException:
            handle.close()
            raise

    def cancel(self):
        self.cancelled.set()
        for handle in self.handles:
            handle.close()

    @property
    def all_closed(self):
        return all(handle.closed for handle in self.handles)
