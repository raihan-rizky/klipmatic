import json
import logging
import sys
import time
from pathlib import Path

import pytest
from app.browser_protocol import BrowserRunner, SessionReady, SessionRequest, _decode_failure
from app.errors import JobError, StaleAttempt

FIXTURE = Path(__file__).parent/'fixtures/browser_helper.py'


@pytest.mark.parametrize('playback,code', [
    ('BOT_CHECK', 'SOURCE_BLOCKED'), ('LOGIN_REQUIRED', 'SOURCE_BLOCKED'), ('CAPTCHA', 'SOURCE_BLOCKED'),
    ('AGE_CHECK_REQUIRED', 'SOURCE_AGE_RESTRICTED'), ('AGE_VERIFICATION_REQUIRED', 'SOURCE_AGE_RESTRICTED'),
    ('GEO_RESTRICTED', 'SOURCE_GEOBLOCKED'), ('PRIVATE', 'SOURCE_UNAVAILABLE'),
    ('VIDEO_UNAVAILABLE', 'SOURCE_UNAVAILABLE'), ('ERROR', 'SOURCE_BLOCKED'),
])
def test_watch_refusal_preserves_only_known_reasons(playback, code):
    frame = {'category': 'SOURCE_RESTRICTED', 'phase': 'source_context', 'responseFrom': 'source',
             'playbackReason': playback}
    error = _decode_failure(frame)
    assert error.code == code and error.playback_reason == playback
    assert error.terminal and error.blocks_source_fallback
    assert _decode_failure({**frame, 'httpStatus': 403}).playback_reason is None


@pytest.mark.parametrize('value', [None, 'sensitive-provider-text', ['PRIVATE']])
def test_unknown_or_legacy_playback_reason_keeps_generic_refusal(value):
    error = _decode_failure({'category': 'SOURCE_RESTRICTED', 'phase': 'source_context',
                             'responseFrom': 'source', 'playbackReason': value})
    assert error.code == 'SOURCE_BLOCKED' and error.reason == 'SOURCE_RESTRICTED' and error.terminal
    assert error.playback_reason is None and 'sensitive-provider-text' not in str(error)


def request():
    return SessionRequest('job', 1, 'worker', 'https://youtu.be/example', ('b'*64,))


def test_resolved_url_is_optional_and_bound_to_the_requested_provider(tmp_path):
    cookie = tmp_path/'cookies.txt'
    cookie.touch()
    frame = {
        'proxyUrl': 'http://127.0.0.1:8080', 'cookieFile': str(cookie), 'userAgent': 'fixture',
        'egressFingerprint': 'a'*64, 'expiresAt': (time.time()+600)*1000, 'extractorArgs': [],
    }
    assert SessionReady.from_frame(frame, tmp_path, request().url).resolved_url is None
    short = 'https://vt.tiktok.com/ZSabcdef/'
    video = 'https://www.tiktok.com/@creator/video/7123456789012345678'
    facebook = 'https://www.facebook.com/watch/?v=123456'
    for url, target in [(short, video), ('https://fb.watch/ABC123/', facebook)]:
        ready = SessionReady.from_frame({**frame, 'resolvedUrl': target}, tmp_path, url)
        assert ready.resolved_url == target
        assert target not in repr(ready)
    for target in (facebook, video + '?token=private', 'https://example.test/video/123456', 123):
        with pytest.raises(JobError) as error:
            SessionReady.from_frame({**frame, 'resolvedUrl': target}, tmp_path, short)
        assert error.value.reason == 'PROTOCOL'


def test_real_ipc_drains_stderr_and_acknowledges_persisted_lease(tmp_path, caplog):
    runner = BrowserRunner(command=[sys.executable, str(FIXTURE), 'normal'])
    events = []
    handle = runner.start(request(), tmp_path/'profile', timeout_sec=3,
                          on_event=lambda event, data: events.append((event, data)))
    try:
        assert events == [('lease_verified', {'egressFingerprint': 'a'*64})]
        assert handle.metadata(request().url)['durationSec'] == 120
        assert handle.proxy_retry_after(429).timestamp() >= time.time()+590
        assert handle.proxy_retry_after(404) is None
        assert 'private-agent' not in repr(handle.ready)
        with pytest.raises(TypeError):
            json.dumps(handle.ready)
    finally:
        handle.close()
    assert runner.proxy_bytes == 768
    assert (tmp_path/'fixture-closed').exists()
    assert 'private-password' not in caplog.text and 'a'*64 not in caplog.text


@pytest.mark.parametrize('mode,category,timeout_sec', [('stall', 'BROWSER_TIMEOUT', 1), ('bad', 'PROTOCOL', 3)])
def test_timeout_or_malformed_frame_closes_process_without_secret_diagnostics(tmp_path, caplog, mode, category, timeout_sec):
    runner = BrowserRunner(command=[sys.executable, str(FIXTURE), mode])
    started = time.monotonic()
    with pytest.raises(JobError) as error:
        runner.start(request(), tmp_path/'profile', timeout_sec=timeout_sec, on_event=lambda *_: None)
    assert error.value.reason == category
    assert time.monotonic()-started < timeout_sec + 2
    assert 'private-password' not in str(error.value) + caplog.text
    assert (tmp_path/'fixture-closed').exists()


def test_persistence_fence_failure_closes_helper_before_ready(tmp_path):
    def observe(*_):
        raise StaleAttempt('Lost lease')
    runner = BrowserRunner(command=[sys.executable, str(FIXTURE), 'normal'])
    with pytest.raises(StaleAttempt):
        runner.start(request(), tmp_path/'profile', timeout_sec=3, on_event=observe)
    assert (tmp_path/'fixture-closed').exists()


def test_bootstrap_diagnostic_preserves_proxy_status_and_logs_only_safe_fields(tmp_path, caplog):
    caplog.set_level(logging.WARNING)
    runner = BrowserRunner(command=[sys.executable, str(FIXTURE), 'bootstrap-proxy-error'])
    with pytest.raises(JobError) as error:
        runner.start(request(), tmp_path/'profile', timeout_sec=3, on_event=lambda *_: None)
    assert error.value.reason == 'PROXY_UNAVAILABLE'
    assert error.value.http_status == 404 and not error.value.terminal
    assert error.value.phase == 'allocate_proxy' and error.value.response_from == 'proxy'
    records = [record for record in caplog.records if getattr(record, 'event_name', '') == 'source.bootstrap.retry']
    assert len(records) == 1
    assert records[0].event_fields == {
        'reason': 'PROXY_UNAVAILABLE', 'phase': 'browser_egress', 'http_status': 404, 'response_from': 'proxy',
    }
    assert 'private-proxy-details' not in caplog.text + str(error.value)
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


@pytest.mark.parametrize('mode,status,reason', [('metadata-failure',403,'SOURCE_HTTP'), ('metadata-rate-limit',429,'RATE_LIMIT')])
def test_metadata_source_failure_keeps_http_category_across_ipc(tmp_path, mode, status, reason):
    runner = BrowserRunner(command=[sys.executable, str(FIXTURE), mode])
    handle = runner.start(request(), tmp_path/'profile', timeout_sec=3, on_event=lambda *_: None)
    try:
        with pytest.raises(JobError) as error:
            handle.metadata(request().url)
        assert error.value.code == 'SOURCE_BLOCKED'
        assert error.value.reason == reason and error.value.http_status == status
        if status == 429:
            assert error.value.retry_after is not None and error.value.retry_after.timestamp() >= time.time()+590
    finally:
        runner.cancel()
