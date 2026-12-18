import subprocess
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from app.errors import JobError
from app.ffmpeg import crop_vertical, extract_thumbnail
from app.media_batch import MediaItem, run_media_batch, verify_local_media
from app.session_resources import SessionLimits


@pytest.fixture
def video(tmp_path):
    path = tmp_path/'sample.mp4'
    subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
        'testsrc2=size=160x90:rate=10:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart', '-y', str(path)], check=True, capture_output=True)
    return path


def test_valid_batch_file_decodes_after_source_close(video, provider_session):
    provider_session.close_source()
    verify_local_media(video, kind='video', expected_duration=2, session=provider_session)
    assert all(process.poll() == 0 for process in provider_session._children)


def test_supervised_local_thumbnail_and_preview_decode(video, provider_session):
    provider_session.close_source()
    thumbnail = extract_thumbnail(video, provider_session.staging_dir/'thumbnail.webp', session=provider_session)
    verify_local_media(thumbnail, kind='image', session=provider_session)
    preview = crop_vertical(video, provider_session.staging_dir/'preview.mp4', .5,
        width=90, height=160, session=provider_session)
    verify_local_media(preview, kind='preview', expected_duration=2, session=provider_session)
    assert len(provider_session._children) >= 4
    assert all(process.poll() == 0 for process in provider_session._children)


@pytest.mark.parametrize('mode', ['truncated', 'wrong-duration', 'wrong-preview-shape'])
def test_invalid_batch_file_never_passes_validation(video, provider_session, mode):
    provider_session.close_source()
    if mode == 'truncated':
        video.write_bytes(video.read_bytes()[:-300])
    with pytest.raises(JobError) as error:
        verify_local_media(video, kind='preview' if mode == 'wrong-preview-shape' else 'video',
            expected_duration=20 if mode == 'wrong-duration' else 2, session=provider_session)
    assert error.value.reason == 'MEDIA_INVALID'
    assert str(video) not in str(error.value)


@pytest.mark.parametrize('earlier_failure', [None, 'invalid_media', 'upstream_cooldown'])
def test_media_batch_records_the_supervisor_failure_during_verification(tmp_path, monkeypatch, earlier_failure):
    interruption = JobError('INTERNAL', reason='BROWSER_UNAVAILABLE', phase='direct_media')
    retry_at = datetime.now(timezone.utc) + timedelta(minutes=7)
    cooldown = JobError('SOURCE_BLOCKED', reason='SOURCE_HTTP', http_status=429, retry_after=retry_at)
    staging = tmp_path/'staging'
    staging.mkdir()
    failures = {}
    items = [MediaItem('stopped', 1, 2)]
    if earlier_failure:
        items.insert(0, MediaItem('first', 0, 1))

    @contextmanager
    def open_source(*_args, **_kwargs):
        yield SimpleNamespace(staging_dir=staging, close_source=lambda: None)
        raise interruption

    def download(_url, start, _end, path, **_kwargs):
        if earlier_failure == 'upstream_cooldown' and start == 0:
            raise cooldown
        path.write_bytes(str(start).encode())

    def probe(path, **_kwargs):
        if earlier_failure == 'invalid_media' and path.read_bytes() == b'0':
            raise ValueError('Bad fixture media')
        raise interruption

    def unexpected(*_args):
        pytest.fail('Unverified media reached processing or publication')

    def record(item, error, _original):
        failures[item.key] = error

    monkeypatch.setattr('app.media_batch.probe_media', probe)
    monkeypatch.setattr('app.media_batch.pipeline_progress', lambda *_args, **_kwargs: None)

    with pytest.raises(JobError) as failure:
        run_media_batch(SimpleNamespace(rollback=lambda: None), object(), 'https://youtu.be/srREmJr8BwI', items,
                        limits=SessionLimits(root=tmp_path, min_memory_bytes=0), session_factory=open_source,
                        resolve_media=lambda *_args, **_kwargs: object(), download=download, verify=verify_local_media,
                        process=unexpected, publish=unexpected, failed=record)

    if earlier_failure == 'upstream_cooldown':
        assert (failure.value.reason, failure.value.retry_after) == ('SOURCE_HTTP', retry_at)
    else:
        assert (failure.value.reason, failure.value.phase) == ('BROWSER_UNAVAILABLE', 'direct_media')
        assert (failures['stopped'].reason, failures['stopped'].phase) == ('BROWSER_UNAVAILABLE', 'direct_media')
