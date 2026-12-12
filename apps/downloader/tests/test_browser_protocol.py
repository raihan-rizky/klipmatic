import json
import sys
import time
from pathlib import Path

import pytest

from app.browser_protocol import BrowserRunner, SessionRequest
from app.errors import JobError, StaleAttempt

FIXTURE = Path(__file__).parent/'fixtures/browser_helper.py'


def request():
    return SessionRequest('job', 1, 'worker', 'https://youtu.be/example', ('b'*64,))


def test_real_ipc_drains_stderr_and_acknowledges_persisted_lease(tmp_path, caplog):
    runner = BrowserRunner(command=[sys.executable, str(FIXTURE), 'normal'])
    events = []
    handle = runner.start(request(), tmp_path/'profile', timeout_sec=3,
                          on_event=lambda event, data: events.append((event, data)))
    try:
        assert events == [('lease_verified', {'egressFingerprint': 'a'*64})]
        assert handle.metadata(request().url)['durationSec'] == 120
        assert 'private-agent' not in repr(handle.ready)
        with pytest.raises(TypeError):
            json.dumps(handle.ready)
    finally:
        handle.close()
    assert (tmp_path/'fixture-closed').exists()
    assert 'private-password' not in caplog.text and 'a'*64 not in caplog.text


@pytest.mark.parametrize('mode,category', [('stall','BROWSER_TIMEOUT'), ('bad','PROTOCOL')])
def test_timeout_or_malformed_frame_closes_process_without_secret_diagnostics(tmp_path, caplog, mode, category):
    runner = BrowserRunner(command=[sys.executable, str(FIXTURE), mode])
    started = time.monotonic()
    with pytest.raises(JobError) as error:
        runner.start(request(), tmp_path/'profile', timeout_sec=.3, on_event=lambda *_: None)
    assert error.value.reason == category and time.monotonic()-started < 3
    assert 'private-password' not in str(error.value) + caplog.text
    assert (tmp_path/'fixture-closed').exists()


def test_persistence_fence_failure_closes_helper_before_ready(tmp_path):
    def observe(*_):
        raise StaleAttempt('Lost lease')
    runner = BrowserRunner(command=[sys.executable, str(FIXTURE), 'normal'])
    with pytest.raises(StaleAttempt):
        runner.start(request(), tmp_path/'profile', timeout_sec=3, on_event=observe)
    assert (tmp_path/'fixture-closed').exists()


@pytest.mark.parametrize('worker,attempt', [('', 1), ('worker', 0)])
def test_unclaimed_request_rejected_before_start(worker, attempt):
    with pytest.raises(ValueError):
        SessionRequest('job', attempt, worker, 'https://youtu.be/example', ())


def test_cancel_before_spawn_prevents_late_browser_launch(tmp_path):
    runner = BrowserRunner(command=[sys.executable, str(FIXTURE), 'normal'])
    runner.cancel()
    try:
        with pytest.raises(JobError) as error:
            runner.start(request(), tmp_path/'profile', timeout_sec=3, on_event=lambda *_: None)
        assert error.value.reason == 'SESSION_CANCELLED'
        assert not (tmp_path/'profile').exists()
    finally:
        runner.cancel()
