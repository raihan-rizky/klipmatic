# ruff: noqa: F811 - imported pytest fixture names are injection points
import json

import pytest

from tests.source_http_fixture import media_origin  # noqa: F401


@pytest.mark.parametrize('media_origin', ['factory'], indirect=True)
def test_verifier_requires_decodable_audio_and_video_after_proxy_closure(media_origin):
    from scripts.verify_source_download import verify
    state = media_origin
    report = verify(state.url, audio_seconds=2, segment_seconds=1,
                    runner=state.runner_factory(), limits=state.limits)
    assert report['ok'], report
    assert report['attempt_count'] == 1
    assert report['source_closed_before_media']
    assert report['cleanup']['ok']
    assert set(report['media']) == {'audio', 'video'}
    assert all(item['decoded'] and len(item['sha256']) == 64 for item in report['media'].values())
    assert report['transfer']['body_bytes'] > 0
    assert report['transfer']['status_counts']['206'] > 0
    serialized = json.dumps(report)
    assert all(secret not in serialized for secret in ('private-cookie', state.url, '127.0.0.1', 'session-agent'))
    assert all(call['proxy_closed'] and call['egress'] is None for call in state.calls if call['path'].endswith(('.webm', '.mp4')))


@pytest.mark.parametrize('media_origin', ['factory'], indirect=True)
def test_verifier_fails_if_resolution_succeeds_but_direct_media_is_403(media_origin):
    from scripts.verify_source_download import verify
    state = media_origin
    state.media_status = 403
    report = verify(state.url, audio_seconds=2, segment_seconds=1,
                    runner=state.runner_factory(), limits=state.limits)
    assert not report['ok']
    assert report['http_status'] == 403
    assert report['attempt_count'] == 1
    assert report['cleanup']['ok']
    assert report['source_closed_before_media']
    assert report['transfer']['status_counts'] == {'403': 1}


@pytest.mark.parametrize('media_origin', ['factory'], indirect=True)
def test_verifier_decodes_a_nonzero_candidate_range_with_only_video_resolution(media_origin, monkeypatch):
    from app import media_transfer
    from scripts.verify_source_download import verify

    seeks = []
    run_command = media_transfer.run_command

    def verify_seek(args, **options):
        if options['operation'] == 'direct_media':
            seeks.extend(float(args[index+1]) for index, arg in enumerate(args) if arg == '-ss')
        return run_command(args, **options)

    monkeypatch.setattr(media_transfer, 'run_command', verify_seek)
    state = media_origin
    report = verify(state.url, audio_seconds=None, segment_start=1, segment_seconds=1.5,
                    runner=state.runner_factory(), limits=state.limits)
    assert report['ok'], report
    assert seeks == [1, 1]
    assert report['segment'] == {'start_sec': 1, 'end_sec': 2.5}
    assert set(report['media']) == {'video'}
    assert report['media']['video']['duration_sec'] == pytest.approx(1.5, abs=.15)
    assert report['browser_closed_before_extraction'] and report['source_closed_before_media']
    assert report['cleanup']['ok'] and report['transfer']['body_bytes'] > 0


@pytest.mark.parametrize('seconds', [0, -1, float('nan'), float('inf'), 61])
def test_verifier_rejects_unbounded_samples(seconds):
    from scripts.verify_source_download import verify
    with pytest.raises(ValueError):
        verify('https://example.test/video', audio_seconds=seconds, segment_seconds=1)


@pytest.mark.parametrize('start,seconds', [(-1, 1), (float('nan'), 2), (0, 121), (14399, 2)])
def test_verifier_rejects_an_invalid_candidate_range(start, seconds):
    from scripts.verify_source_download import verify

    with pytest.raises(ValueError):
        verify('https://example.test/video', segment_start=start, segment_seconds=seconds)
