import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from email.utils import format_datetime
from io import BytesIO
from types import SimpleNamespace

import pytest
from app import ytdlp
from app.errors import JobError
from app.subprocesses import run_command


@pytest.mark.parametrize('text,code,reason,status,terminal', [
    ('HTTP Error 407: Proxy Authentication Required', 'INTERNAL', 'PROXY_AUTH', 407, True),
    ('Unable to extract player response', 'INTERNAL', 'EXTRACTOR', None, False),
    ('PO Token required for this format', 'INTERNAL', 'EXTRACTOR', None, False),
    ('HTTP Error 403: Forbidden', 'SOURCE_BLOCKED', 'SOURCE_HTTP', 403, False),
    ('HTTP Error 429: Too Many Requests', 'SOURCE_BLOCKED', 'RATE_LIMIT', 429, False),
    ('Video unavailable. This video is private', 'SOURCE_UNAVAILABLE', 'SOURCE_UNAVAILABLE', None, True),
    ('Sign in to confirm your age', 'SOURCE_AGE_RESTRICTED', 'SOURCE_RESTRICTED', None, True),
    ('Not made this video available in your country', 'SOURCE_GEOBLOCKED', 'SOURCE_RESTRICTED', None, True),
])
def test_proxy_auth_and_extractor_failures_have_safe_specific_categories(text, code, reason, status, terminal):
    error = ytdlp.classify_ytdlp_error(text + ' https://private.invalid/?token=do-not-log')
    assert (error.code, error.reason, error.http_status, error.terminal) == (code, reason, status, terminal)
    assert 'private.invalid' not in str(error) and 'do-not-log' not in str(error)


@pytest.mark.parametrize('value', ['600', 'Sat, 01 Jan 2050 00:00:00 GMT'])
def test_rate_limit_preserves_delta_or_date_retry_after(value):
    before = datetime.now(timezone.utc)
    error = ytdlp.classify_ytdlp_error('HTTP Error 429: Too Many Requests\nRetry-After: ' + value)
    assert error.retry_after is not None
    if value == '600':
        assert 599 <= (error.retry_after-before).total_seconds() <= 602
    else:
        assert format_datetime(error.retry_after, usegmt=True) == value


def test_subprocess_environment_is_explicit_and_pipes_are_drained(tmp_path):
    before = dict(os.environ)
    result = run_command([sys.executable, '-c',
        "import os,sys,json; sys.stderr.write('private-stderr'*100000); print(json.dumps(os.environ.get('TRANSPORT_TEST')))"],
        tool='fixture', operation='pipe_drain', timeout_sec=10,
        env={**os.environ, 'TRANSPORT_TEST': 'per-attempt'})
    assert result.returncode == 0 and json.loads(result.stdout) == 'per-attempt'
    assert len(result.stderr) > 100000 and dict(os.environ) == before


def test_metadata_fallback_uses_this_attempt_not_global_adapter(monkeypatch):
    from app.providers.youtube_adapter import fetch_metadata
    class Session:
        def metadata_fetch(self, url):
            assert url == 'https://youtu.be/dQw4w9WgXcQ'
            return {'title': 'Current attempt', 'duration_sec': 30, 'availability': 'public', 'channel': 'fixture'}
    monkeypatch.setenv('YOUTUBE_ADAPTER_URL', 'http://127.0.0.1:1')
    result = fetch_metadata('https://youtu.be/dQw4w9WgXcQ', session=Session())
    assert result.title == 'Current attempt' and result.duration_sec == 30


WATCH_URL = 'https://www.youtube.com/watch?v=srREmJr8BwI'
PAGE_METADATA = {
    'videoId': 'srREmJr8BwI', 'title': 'Current video', 'channel': 'Creator',
    'durationSec': 87, 'availability': 'unlisted', 'thumbnailUrl': None,
}


@pytest.mark.parametrize('availability', ['unlisted', 'unknown'])
def test_valid_watch_metadata_skips_the_extractor(monkeypatch, availability):
    def extract(*_args, **_kwargs):
        pytest.fail('The current watch page already supplied valid metadata')

    monkeypatch.setattr(ytdlp, 'source_command', extract)
    session = SimpleNamespace(page_metadata={**PAGE_METADATA, 'availability': availability})
    result = ytdlp.probe_with_fallback(WATCH_URL, session=session)
    assert (result.title, result.duration_sec, result.availability, result.provider) == (
        'Current video', 87, availability, 'youtube-watch-page',
    )


@pytest.mark.parametrize('override', [{'videoId': 'dQw4w9WgXcQ'}, {'durationSec': 0},
                                     {'durationSec': True}, {'durationSec': float('inf')}, {'title': ''}])
def test_incomplete_or_mismatched_watch_metadata_uses_normal_extraction(monkeypatch, override):
    monkeypatch.setattr(ytdlp, 'source_command', lambda *_args, **_kwargs:
        subprocess.CompletedProcess([], 0, '{"title":"Extractor title","duration":27}', ''))
    session = SimpleNamespace(page_metadata={**PAGE_METADATA, **override})
    result = ytdlp.probe_with_fallback(WATCH_URL, session=session)
    assert (result.title, result.duration_sec, result.provider) == ('Extractor title', 27, 'yt-dlp')
    assert result.availability == 'unknown'


def test_metadata_adapter_keeps_unknown_visibility_private():
    from app.providers.youtube_adapter import fetch_metadata

    session = SimpleNamespace(metadata_fetch=lambda _: {'title': 'Video', 'duration_sec': 60, 'availability': None})
    assert fetch_metadata(WATCH_URL, session=session).availability == 'unknown'


def test_transcript_transport_keeps_a_permission_refusal_terminal(tmp_path, monkeypatch):
    import requests
    from app.providers.youtube_transcript_api import TranscriptHttpSession

    cookie_file = tmp_path / 'cookies.txt'
    cookie_file.write_text('# Netscape HTTP Cookie File\n')
    context = SimpleNamespace(proxy_url='http://127.0.0.1:8080', user_agent='test-browser', cookie_file=cookie_file,
                              check_source=lambda: None, operation_timeout=lambda value: value)
    response = requests.Response()
    response.status_code = 403
    response.headers['Retry-After'] = '600'
    response._content = b'access denied'
    response._content_consumed = True
    monkeypatch.setattr(requests.Session, 'request', lambda *_args, **_kwargs: response)
    with TranscriptHttpSession(context) as transport, pytest.raises(JobError) as error:
        transport.get(WATCH_URL)
    assert error.value.terminal and error.value.reason == 'SOURCE_RESTRICTED'
    assert error.value.http_status == 403 and error.value.retry_after is not None


@pytest.mark.parametrize('refusal,code,reason', [
    ('RequestBlocked', 'SOURCE_BLOCKED', 'SOURCE_RESTRICTED'),
    ('AgeRestricted', 'SOURCE_AGE_RESTRICTED', 'SOURCE_RESTRICTED'),
    ('VideoUnavailable', 'SOURCE_UNAVAILABLE', 'SOURCE_UNAVAILABLE'),
])
def test_transcript_adapter_does_not_treat_access_refusal_as_missing_captions(refusal, code, reason):
    import youtube_transcript_api

    from app.providers.youtube_transcript_api import fetch_youtube_transcript

    def fetch(video_id, **_options):
        raise getattr(youtube_transcript_api, refusal)(video_id)

    client = SimpleNamespace(fetch=fetch)
    with pytest.raises(JobError) as error:
        fetch_youtube_transcript(WATCH_URL, 60, session=SimpleNamespace(check_source=lambda: None), client=client)
    assert (error.value.code, error.value.reason, error.value.terminal) == (code, reason, True)


def test_watch_metadata_preserves_the_duration_limit(monkeypatch):
    def extract(*_args, **_kwargs):
        pytest.fail('The page confirmed the source exceeds the duration limit')

    monkeypatch.setattr(ytdlp, 'source_command', extract)
    session = SimpleNamespace(page_metadata={**PAGE_METADATA, 'durationSec': 14401})
    with pytest.raises(JobError) as error:
        ytdlp.probe_with_fallback(WATCH_URL, session=session)
    assert error.value.code == 'SOURCE_TOO_LONG' and error.value.terminal


def test_extractor_login_refusal_does_not_start_the_metadata_fallback(monkeypatch):
    monkeypatch.setattr(ytdlp, 'source_command', lambda *_args, **_kwargs:
        subprocess.CompletedProcess([], 1, '', "Sign in to confirm you're not a bot"))

    def fallback(_url):
        pytest.fail('A source requiring sign-in must wait for authorized access')

    with pytest.raises(JobError) as error:
        ytdlp.probe_with_fallback(WATCH_URL, session=SimpleNamespace(metadata_fetch=fallback))
    assert (error.value.code, error.value.reason, error.value.terminal) == (
        'SOURCE_BLOCKED', 'SOURCE_RESTRICTED', True,
    )


@pytest.mark.parametrize('directive', ['', '\nRetry-After: 407'])
def test_extractor_reports_a_text_rate_limit_without_more_source_requests(monkeypatch, directive):
    before = datetime.now(timezone.utc)
    monkeypatch.setattr(ytdlp, 'source_command', lambda *_args, **_kwargs:
        subprocess.CompletedProcess([], 1, '', 'Video unavailable. Too Many Requests' + directive))

    def fallback(_url):
        pytest.fail('A source rate limit has already been reported')

    with pytest.raises(JobError) as error:
        ytdlp.probe_with_fallback(WATCH_URL, session=SimpleNamespace(metadata_fetch=fallback))
    assert (error.value.reason, error.value.http_status, error.value.terminal) == ('RATE_LIMIT', None, False)
    if directive:
        assert 406 <= (error.value.retry_after-before).total_seconds() <= 409


@pytest.mark.parametrize('status,reason,terminal', [
    (429, 'RATE_LIMIT', False), (401, 'SOURCE_RESTRICTED', True), (403, 'SOURCE_RESTRICTED', True),
    (503, 'SOURCE_HTTP', False),
])
def test_youtube_player_stops_at_the_first_denial_or_cooldown(monkeypatch, capsys, status, reason, terminal):
    from app.source_extract import main
    from yt_dlp import YoutubeDL
    from yt_dlp.networking import Response
    from yt_dlp.networking.exceptions import HTTPError

    requests = []

    def respond(_downloader, request):
        requests.append(request.url)
        if '/youtubei/v1/next' in request.url:
            return Response(BytesIO(b'{}'), request.url, {}, status=200)
        raise HTTPError(Response(BytesIO(), request.url,
                                 {'Retry-After': 'Sat, 01 Jan 2050 00:00:00 GMT'}, status=status))

    monkeypatch.setattr(YoutubeDL, 'urlopen', respond)
    assert main(['--ignore-config', '--no-plugin-dirs', '--retries', '0', '--extractor-retries', '0',
                 '--extractor-args', 'youtube:player_skip=webpage,configs,js;skip=hls,dash', WATCH_URL]) == 1
    assert len(requests) == 2 and '/youtubei/v1/next' in requests[0] and '/youtubei/v1/player' in requests[1]
    failure = json.loads(capsys.readouterr().err)
    assert (failure['reason'], failure['http_status'], failure['terminal'], failure['retry_after']) == (
        reason, status, terminal, '2050-01-01T00:00:00+00:00',
    )


@pytest.mark.parametrize('url,kind,expected_seconds', [
    ('https://www.youtube.com/watch?v=CdZccrrQiCA', 'video', 150),
    ('https://youtu.be/CdZccrrQiCA', 'video', 150),
    ('https://www.youtube.com/watch?v=CdZccrrQiCA', 'audio', 60),
    ('https://www.tiktok.com/@fixture/video/123456', 'video', 60),
])
def test_media_resolution_gives_only_youtube_video_the_longer_deadline(monkeypatch, url, kind, expected_seconds):
    session = object()
    received = []
    stopped = JobError('INTERNAL', 'Stopped at the extractor boundary.')

    def extract(args, *, session, operation, timeout_sec=60):
        received.append((session, operation, timeout_sec))
        raise stopped

    monkeypatch.setattr(ytdlp, 'source_command', extract)
    with pytest.raises(JobError) as error:
        ytdlp.resolve_media(url, kind=kind, session=session)

    assert error.value is stopped
    assert received == [(session, 'resolve_media', expected_seconds)]


def test_metadata_caption_and_resolution_share_identity_then_audio_is_direct(media_origin, monkeypatch, caplog):
    from app.providers.youtube_captions import fetch_youtube_caption
    state, session = media_origin, media_origin.session
    monkeypatch.setenv('ALL_PROXY', 'http://127.0.0.1:1')
    monkeypatch.setenv('NO_PROXY', '*')
    before = dict(os.environ)
    assert ytdlp.probe(state.url, session=session).duration_sec == 3
    caption = fetch_youtube_caption(state.url, 3, session.staging_dir/'captions', session=session,
                                    env={'YOUTUBE_CAPTION_MIN_WORDS': '1', 'YOUTUBE_CAPTION_MIN_COVERAGE': '0.1'})
    assert caption is not None
    media = ytdlp.resolve_media(state.url, kind='audio', session=session)
    assert not [call for call in state.calls if call['path'].endswith(('.webm', '.mp4'))]
    assert 'private-cookie' not in repr(media) and state.direct not in repr(media)
    session.close_source()
    output = ytdlp.download_audio(state.url, session.staging_dir/'audio.webm', lambda _: None, session=session, media=media)
    assert output.stat().st_size > 1000 and state.proxy_closed
    source_calls = [call for call in state.calls if call['path'].startswith('/watch') or call['path'] == '/caption']
    media_calls = [call for call in state.calls if call['path'] == '/audio.webm']
    assert source_calls and all(call['egress'] == 'a'*64 for call in source_calls)
    assert media_calls and all(call['egress'] is None and call['proxy_closed'] for call in media_calls)
    assert all(call['ua'] == session.user_agent and 'session=private-cookie' in (call['cookie'] or '') for call in state.calls)
    assert dict(os.environ) == before and 'private-cookie' not in caplog.text


def test_two_sections_use_one_resolution_and_only_direct_media(media_origin):
    state, session = media_origin, media_origin.session
    media = ytdlp.resolve_media(state.url, kind='video', session=session)
    session.close_source()
    for index, (start, end) in enumerate(((.25, 1.25), (1.5, 2.5))):
        output = ytdlp.download_section(state.url, start, end, session.staging_dir/f'clip-{index}.mp4', session=session, media=media)
        result = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'json', str(output)],
                                capture_output=True, text=True, check=True, timeout=10)
        assert .8 < float(json.loads(result.stdout)['format']['duration']) < 1.3
    assert len([call for call in state.calls if call['path'].startswith('/watch')]) == 1
    assert all(call['egress'] is None and call['proxy_closed'] for call in state.calls if call['path'].endswith(('.webm', '.mp4')))


@pytest.mark.parametrize('status', [403, 429])
def test_media_rejection_does_not_reextract_or_use_proxy_fallback(media_origin, status):
    state, session = media_origin, media_origin.session
    media = ytdlp.resolve_media(state.url, kind='audio', session=session)
    session.close_source()
    state.media_status, state.retry_after = status, '600'
    with pytest.raises(JobError) as error:
        ytdlp.download_audio(state.url, session.staging_dir/'failed.webm', lambda _: None, session=session, media=media)
    assert error.value.http_status == status, repr(error.value.__context__)
    assert error.value.reason == ('RATE_LIMIT' if status == 429 else 'SOURCE_HTTP')
    assert error.value.retry_after is not None
    assert len([call for call in state.calls if call['path'].startswith('/watch')]) == 1
    assert len([call for call in state.calls if call['path'] == '/audio.webm']) == 1
    assert not (session.staging_dir/'failed.webm').exists()


def test_supervised_command_drains_both_pipes_and_sanitizes_timeout(media_origin):
    session = media_origin.session
    result = run_command([sys.executable, '-c', "import sys; sys.stderr.write('x'*1000000); print('ready')"],
                         tool='fixture', operation='drain', timeout_sec=5, session=session, env=dict(os.environ))
    assert result.stdout.strip() == 'ready' and len(result.stderr) == 1000000
    with pytest.raises(JobError) as error:
        run_command([sys.executable, '-c', "import time; time.sleep(60)", 'private-token'],
                    tool='fixture', operation='timeout', timeout_sec=.1, session=session, env=dict(os.environ))
    assert error.value.reason == 'SOURCE_TIMEOUT' and 'private-token' not in str(error.value)


def test_process_finishing_before_registration_is_not_a_configuration_failure(media_origin):
    process = subprocess.Popen([sys.executable, '-c', 'pass'], start_new_session=True)
    process.wait(timeout=3)
    media_origin.session.register_process(process)


def test_transcript_transport_uses_session_proxy_cookies_and_user_agent(media_origin, monkeypatch):
    from app.providers.youtube_transcript_api import _client
    monkeypatch.setenv('HTTPS_PROXY', 'http://127.0.0.1:1')
    monkeypatch.setenv('NO_PROXY', '*')
    _client_instance, transport = _client(media_origin.session)
    try:
        response = transport.get(media_origin.url)
        assert response.status_code == 200
        call = media_origin.calls[-1]
        assert call['egress'] == 'a'*64 and call['ua'] == media_origin.session.user_agent
        assert call['cookie'] == 'session=private-cookie'
    finally:
        transport.close()


def test_transcript_rejects_sparse_or_nonmonotonic_data(media_origin):
    from types import SimpleNamespace

    from app.providers.youtube_transcript_api import fetch_youtube_transcript
    class Client:
        def fetch(self, *_args, **_kwargs):
            return SimpleNamespace(language_code='id', snippets=[
                SimpleNamespace(text='three words here', start=200, duration=10),
                SimpleNamespace(text='negative duration ignored', start=1, duration=-1),
            ])
    assert fetch_youtube_transcript('https://youtu.be/dQw4w9WgXcQ', 300, session=media_origin.session,
                client=Client(), env={'YOUTUBE_TRANSCRIPT_MIN_WORDS': '1'}) is None


def test_source_extractor_does_not_multiply_retries_and_keeps_retry_after(media_origin):
    media_origin.metadata_status, media_origin.retry_after = 429, '600'
    before = datetime.now(timezone.utc)
    with pytest.raises(JobError) as error:
        ytdlp.probe(media_origin.url, session=media_origin.session)
    assert error.value.http_status == 429 and error.value.reason == 'RATE_LIMIT'
    assert len(media_origin.calls) == 1
    assert error.value.retry_after is not None
    assert (error.value.retry_after-before).total_seconds() >= 599


def test_metadata_fallback_preserves_a_longer_upstream_retry_directive():
    from app.providers.youtube_adapter import fetch_metadata
    upstream = JobError('SOURCE_BLOCKED', reason='RATE_LIMIT', http_status=429,
                        retry_after=datetime(2050, 1, 1, tzinfo=timezone.utc))
    class Session:
        def metadata_fetch(self, _):
            raise upstream
    with pytest.raises(JobError) as error:
        fetch_metadata('https://youtu.be/dQw4w9WgXcQ', session=Session())
    assert error.value.retry_after == datetime(2050, 1, 1, tzinfo=timezone.utc)


def test_rate_limited_probe_does_not_try_another_provider(media_origin, monkeypatch):
    media_origin.metadata_status, media_origin.retry_after = 429, '600'
    fallback_calls = []
    def metadata_fetch(self, url):
        fallback_calls.append(url)
        return {'title': 'fallback', 'duration_sec': 3, 'availability': 'public'}
    monkeypatch.setattr(type(media_origin.session), 'metadata_fetch', metadata_fetch)
    with pytest.raises(JobError) as error:
        ytdlp.probe_with_fallback(media_origin.url, session=media_origin.session)
    assert error.value.http_status == 429 and error.value.retry_after is not None
    assert fallback_calls == []
    assert len(media_origin.calls) == 1


@pytest.mark.parametrize('provider', ['metadata', 'captions', 'transcript'])
def test_retry_after_survives_optional_provider_fallbacks(provider, monkeypatch, tmp_path):
    from app.providers.youtube_adapter import fetch_metadata
    from app.providers.youtube_captions import fetch_youtube_caption
    from app.providers.youtube_transcript_api import fetch_youtube_transcript
    from app.source_errors import http_error

    url = 'https://www.youtube.com/watch?v=srREmJr8BwI'
    failure = http_error(403, '600')

    def blocked(*args, **kwargs):
        raise failure

    class Adapter:
        metadata_fetch = staticmethod(blocked)
        fetch = staticmethod(blocked)

        def check_source(self):
            pass

    session = Adapter()
    monkeypatch.setattr('app.providers.youtube_captions.source_command', blocked)
    with pytest.raises(JobError) as caught:
        if provider == 'metadata':
            fetch_metadata(url, session=session)
        elif provider == 'captions':
            fetch_youtube_caption(url, 10, tmp_path, session=session)
        else:
            fetch_youtube_transcript(url, 10, session=session, client=session)
    assert caught.value is failure
def test_extractor_distinguishes_proxy_connect_404_from_source_404():
    from app.source_extract import failure_record
    from yt_dlp.networking.exceptions import ProxyError

    tunnel = failure_record(ProxyError('Tunnel connection failed: 590 UPSTREAM404'))
    origin = failure_record(RuntimeError('HTTP Error 404: Not Found'))
    assert (tunnel.reason, tunnel.http_status, tunnel.response_from) == ('PROXY_UNAVAILABLE', 404, 'proxy')
    assert (origin.reason, origin.http_status, origin.response_from) == ('SOURCE_UNAVAILABLE', 404, 'source')
    assert not tunnel.terminal and origin.terminal


def test_extractor_recovers_proxy_connect_retry_after_from_its_lease(monkeypatch, tmp_path):
    from datetime import timedelta
    from types import SimpleNamespace

    from app.source_provider import source_command

    after = datetime.now(timezone.utc) + timedelta(minutes=10)
    lookups = []

    def proxy_retry_after(status):
        lookups.append(status)
        return after

    session = SimpleNamespace(proxy_url='http://127.0.0.1:8888', cookie_file=tmp_path/'cookies.txt',
                              user_agent='test-browser', extractor_args=(), check_source=lambda: None,
                              operation_timeout=lambda maximum: maximum, proxy_retry_after=proxy_retry_after)
    monkeypatch.setattr('app.source_provider.run_command', lambda *_args, **_options: SimpleNamespace(
        returncode=1, stderr=json.dumps({
            'code': 'INTERNAL', 'reason': 'PROXY_UNAVAILABLE', 'terminal': False, 'http_status': 429,
            'response_from': 'proxy',
        }),
    ))
    with pytest.raises(JobError) as error:
        source_command(['https://example.invalid/source'], session=session, operation='resolve_media')
    assert lookups == [429]
    assert error.value.retry_after == after
    assert error.value.response_from == 'proxy'
