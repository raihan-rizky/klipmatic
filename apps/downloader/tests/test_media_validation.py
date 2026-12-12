import subprocess

import pytest
from app.errors import JobError
from app.ffmpeg import crop_vertical, extract_thumbnail
from app.media_batch import verify_local_media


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
