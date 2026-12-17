import http.client
import threading
import time
from contextlib import closing
from types import SimpleNamespace
from urllib.parse import urlsplit

import pytest
from app import ytdlp
from app.errors import JobError
from app.media_transfer import _range_inputs, download_file


def test_short_clip_controls_ffmpeg_read_ahead(media_origin, monkeypatch):
    from app import media_transfer
    state = media_origin
    run = media_transfer.run_command
    commands = []

    def observe(command, **kwargs):
        commands.append(command)
        return run(command, **kwargs)

    monkeypatch.setattr(media_transfer, 'run_command', observe)
    ytdlp.download_section(state.url, 0, 1, state.session.staging_dir/'sample.mp4', session=state.session)
    command, = commands
    assert '-ss' not in command
    assert command.count('-probesize') == command.count('-i') == 2
    assert command.count('-analyzeduration') == 2


def test_signed_link_expiry_interrupts_an_inflight_stalled_read(media_origin):
    state, session = media_origin, media_origin.session
    media = ytdlp.resolve_media(state.url, kind='audio', session=session)
    session.close_source()
    state.stall_media = True
    # A valid short-lived signed URL expires while the origin stalls after headers.
    media._deadline = time.monotonic() + .35
    start = time.monotonic()
    with pytest.raises(JobError) as error:
        download_file(media, session.staging_dir/'expired.webm', session, lambda _: None)
    assert error.value.reason == 'SESSION_EXPIRED'
    assert time.monotonic()-start < 1.5
    assert not list(session.staging_dir.glob('expired*'))


def test_range_adapter_shutdown_disconnects_stalled_upstream(media_origin):
    state, session = media_origin, media_origin.session
    media = ytdlp.resolve_media(state.url, kind='audio', session=session)
    session.close_source()
    state.stall_media = True
    with _range_inputs(media, session) as (urls, _):
        target = urlsplit(urls[0])
        client = http.client.HTTPConnection(target.hostname, target.port, timeout=5)
        client.request('GET', target.path)
        response = client.getresponse()
        assert response.read(1)
        assert state.media_started.wait(1)
        handlers = [t for t in threading.enumerate() if 'process_request_thread' in t.name]
        # The origin is also a threaded server; keep only the adapter handler.
        adapter_handlers = [t for t in handlers if t._target.__self__.server_port == target.port]
        assert len(adapter_handlers) == 1
        started = time.monotonic()
    assert time.monotonic()-started < 2
    for thread in adapter_handlers:
        thread.join(timeout=1)
    response.close()
    client.close()
    assert not any(thread.is_alive() for thread in adapter_handlers)


@pytest.mark.parametrize('media_origin', ['factory'], indirect=True)
@pytest.mark.parametrize('status', [403, 429])
def test_range_adapter_stops_both_inputs_after_upstream_rejection(media_origin, status):
    state = media_origin
    state.media_status, state.retry_after = status, '600'
    tracks = [SimpleNamespace(url=state.direct+path, headers={}) for path in ('/video.mp4', '/audio.webm')]
    media = SimpleNamespace(tracks=tracks, check=lambda _: None, timeout=lambda _: 3)
    session = SimpleNamespace(source_closed=True)

    with _range_inputs(media, session) as (urls, failures):
        for url in urls:
            target = urlsplit(url)
            with closing(http.client.HTTPConnection(target.hostname, target.port, timeout=5)) as client:
                client.request('GET', target.path)
                with client.getresponse() as response:
                    assert response.status == 502
                    response.read()

    assert [call['path'] for call in state.calls] == ['/video.mp4']
    error, = failures
    assert (error.http_status, error.phase, error.response_from) == (status, 'downloading', 'source')
    assert error.retry_after is not None


def test_handoff_rejects_other_context_source_and_expiry(media_origin):
    state, session = media_origin, media_origin.session
    media = ytdlp.resolve_media(state.url, kind='audio', session=session)
    with pytest.raises(JobError, match='belong'):
        media.check(session, state.url+'other')
    class OtherSession:
        def check_active(self):
            pass
    with pytest.raises(JobError, match='belong'):
        media.check(OtherSession())
    media._deadline = time.monotonic()-1
    with pytest.raises(JobError) as error:
        media.check(session)
    assert error.value.reason == 'SESSION_EXPIRED'


@pytest.mark.parametrize('limited', [False, True])
def test_direct_media_uses_bounded_ranges_when_open_ranges_redirect(media_origin, monkeypatch, limited):
    import json
    import subprocess

    state, session = media_origin, media_origin.session
    state.require_bounded_ranges = True
    monkeypatch.setattr('app.media_transfer.CHUNK_BYTES', 4096, raising=False)
    media = ytdlp.resolve_media(state.url, kind='audio', session=session)
    session.close_source()
    output = ytdlp.download_audio(state.url, session.staging_dir/'bounded.webm', lambda _: None,
                                 session=session, media=media, limit_sec=2 if limited else None)
    if not limited:
        assert output.stat().st_size == state.audio_size
    result = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'json', str(output)],
                            capture_output=True, text=True, check=True, timeout=60)
    duration = float(json.loads(result.stdout)['format']['duration'])
    assert (1.8 < duration < 2.3) if limited else (2.8 < duration < 3.3)
    media_calls = [call for call in state.calls if call['path'] == '/audio.webm']
    assert len(media_calls) > 1
    assert all(call['range'] and not call['range'].endswith('-') for call in media_calls)
    assert all(call['egress'] is None and call['proxy_closed'] for call in media_calls)
    if not limited:
        assert len({call['connection_id'] for call in media_calls}) == 1


@pytest.mark.parametrize('limited', [False, True])
def test_default_ranges_fit_the_proven_cdn_window(media_origin, limited):
    state, session = media_origin, media_origin.session
    state.max_range_bytes = 65536
    output = ytdlp.download_audio(state.url, session.staging_dir/'window.webm', lambda _: None,
                                 session=session, limit_sec=2 if limited else None)
    assert output.stat().st_size > 1000
    assert len([call for call in state.calls if call['path'].startswith('/watch')]) == 1
    assert all(call['egress'] is None and call['proxy_closed'] for call in state.calls if call['path'] == '/audio.webm')


def test_unrelated_media_redirect_is_rejected_before_next_request(media_origin):
    state, session = media_origin, media_origin.session
    media = ytdlp.resolve_media(state.url, kind='audio', session=session)
    state.redirect_media_to = state.direct.replace('127.0.0.1', 'localhost')+'/audio.webm'
    with pytest.raises(JobError):
        ytdlp.download_audio(state.url, session.staging_dir/'redirect.webm', lambda _: None,
                             session=session, media=media)
    assert len([call for call in state.calls if call['path'] == '/audio.webm']) == 1
    assert not list(session.staging_dir.glob('redirect*'))


@pytest.mark.parametrize('failure', ['rejected', 'wrong-range'])
def test_invalid_later_chunk_never_becomes_a_complete_file(media_origin, monkeypatch, failure):
    state, session = media_origin, media_origin.session
    monkeypatch.setattr('app.media_transfer.CHUNK_BYTES', 4096)
    if failure == 'rejected':
        state.followup_status = 403
    else:
        state.corrupt_followup_range = True
    with pytest.raises(JobError) as error:
        ytdlp.download_audio(state.url, session.staging_dir/'partial.webm', lambda _: None, session=session)
    assert error.value.reason == ('SOURCE_HTTP' if failure == 'rejected' else 'SOURCE_NETWORK')
    assert not list(session.staging_dir.glob('partial*'))
    assert len([call for call in state.calls if call['path'] == '/audio.webm']) == 2
    assert len([call for call in state.calls if call['path'].startswith('/watch')]) == 1


def test_valid_cdn_redirect_chain_can_exceed_three_hops(media_origin):
    state, session = media_origin, media_origin.session
    state.media_redirects_remaining = 4
    output = ytdlp.download_audio(state.url, session.staging_dir/'redirected.webm', lambda _: None, session=session)
    assert output.stat().st_size == state.audio_size
    assert len([call for call in state.calls if call['path'] == '/audio.webm']) == 5


def test_redirect_cycle_is_stopped_at_the_first_repeated_url(media_origin):
    state, session = media_origin, media_origin.session
    state.redirect_media_to = state.direct+'/audio.webm'
    with pytest.raises(JobError):
        ytdlp.download_audio(state.url, session.staging_dir/'cycle.webm', lambda _: None, session=session)
    assert len([call for call in state.calls if call['path'] == '/audio.webm']) == 1


def test_excessive_unique_redirects_have_a_fixed_budget(media_origin):
    state, session = media_origin, media_origin.session
    state.media_redirects_remaining = 20
    with pytest.raises(JobError):
        ytdlp.download_audio(state.url, session.staging_dir/'excessive.webm', lambda _: None, session=session)
    assert len([call for call in state.calls if call['path'] == '/audio.webm']) == 9


def test_direct_handoff_preserves_headers_required_by_the_selected_format(media_origin):
    state, session = media_origin, media_origin.session
    state.media_user_agent = 'MediaClient/1.0'
    output = ytdlp.download_audio(state.url, session.staging_dir/'header.webm', lambda _: None, session=session)
    assert output.stat().st_size == state.audio_size
    source_calls = [call for call in state.calls if call['path'].startswith('/watch')]
    media_calls = [call for call in state.calls if call['path'] == '/audio.webm']
    assert all(call['ua'] == session.user_agent for call in source_calls)
    assert all(call['ua'] == 'MediaClient/1.0' and call['proxy_closed'] and call['egress'] is None for call in media_calls)
