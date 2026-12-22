import json
import logging
import subprocess
from pathlib import Path

import pytest

from app import ffmpeg
from app.ffmpeg import extract_audio, sha256_file


@pytest.fixture
def tone(tmp_path: Path) -> Path:
    """Membuat berkas WAV 2 detik dengan ffmpeg agar tes tidak butuh aset biner."""
    out = tmp_path / "tone.wav"
    subprocess.run(
        [
            "ffmpeg", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
            "-ac", "2", "-ar", "44100", "-y", str(out),
        ],
        check=True,
        capture_output=True,
    )
    return out


def _probe(path: Path) -> dict:
    """Membaca properti stream audio berdasarkan nama.

    Output `default=` mengikuti urutan field di stream, bukan urutan yang
    diminta, sehingga pengaksesan berdasarkan posisi mudah salah.
    """
    out = subprocess.run(
        [
            "ffprobe", "-v", "error", "-select_streams", "a:0",
            "-show_entries", "stream=codec_name,channels,sample_rate",
            "-of", "json", str(path),
        ],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    return json.loads(out)["streams"][0]


def test_extract_audio_menghasilkan_opus_mono(tone: Path, tmp_path: Path):
    dest = tmp_path / "out.opus"
    extract_audio(tone, dest)
    assert dest.exists() and dest.stat().st_size > 0

    stream = _probe(dest)
    assert stream["codec_name"] == "opus"
    assert stream["channels"] == 1

    # Opus selalu mendeklarasikan 48 kHz di container berapa pun laju input;
    # `-ar 16000` tetap bermakna karena libopus memakainya untuk memilih mode
    # pita sempit, tetapi laju itu tidak pernah muncul di metadata stream.
    assert stream["sample_rate"] == "48000"


def test_extract_audio_jauh_lebih_kecil_dari_sumber(tone: Path, tmp_path: Path):
    dest = tmp_path / "out.opus"
    extract_audio(tone, dest)
    assert dest.stat().st_size < tone.stat().st_size


def test_local_audio_conversion_is_owned_after_source_close(tone, provider_session):
    provider_session.close_source()
    output = extract_audio(tone, provider_session.staging_dir/'converted.opus', session=provider_session)
    assert _probe(output)['codec_name'] == 'opus'
    assert len(provider_session._children) == 1
    assert provider_session._children[0].poll() == 0


def test_extract_audio_emits_safe_subprocess_events(
    tone: Path, tmp_path: Path, caplog
):
    caplog.set_level(logging.INFO)
    extract_audio(tone, tmp_path / "private-output.opus")
    events = [
        (record.event_name, record.event_fields)
        for record in caplog.records
        if hasattr(record, "event_name")
    ]
    assert [name for name, _fields in events] == [
        "subprocess.started",
        "subprocess.completed",
    ]
    assert events[-1][1]["tool"] == "ffmpeg"
    assert events[-1][1]["operation"] == "extract_audio"
    assert "private-output" not in caplog.text


def test_sha256_stabil_dan_membedakan_isi(tmp_path: Path):
    a, b = tmp_path / "a.bin", tmp_path / "b.bin"
    a.write_bytes(b"halo dunia")
    b.write_bytes(b"halo duniA")
    assert sha256_file(a) == sha256_file(a)
    assert sha256_file(a) != sha256_file(b)
    assert len(sha256_file(a)) == 64


def test_extract_thumbnail_menghasilkan_webp_16_9(tmp_path: Path):
    source = tmp_path / "source.mp4"
    subprocess.run(
        [
            "ffmpeg", "-f", "lavfi", "-i", "testsrc=size=320x240:duration=1",
            "-pix_fmt", "yuv420p", "-y", str(source),
        ],
        check=True,
        capture_output=True,
    )
    destination = tmp_path / "thumbnail.webp"

    ffmpeg.extract_thumbnail(source, destination)

    assert destination.exists() and destination.stat().st_size > 0
    dimensions = subprocess.run(
        [
            "ffprobe", "-v", "error", "-select_streams", "v:0",
            "-show_entries", "stream=width,height", "-of", "csv=p=0",
            str(destination),
        ],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    assert dimensions == "640,360"


def _split_color_video(path: Path) -> Path:
    """Video 1280x360: kiri merah, kanan biru. Untuk tes posisi crop."""
    subprocess.run(
        [
            "ffmpeg",
            "-f", "lavfi", "-i", "color=c=red:s=640x360:d=0.5",
            "-f", "lavfi", "-i", "color=c=blue:s=640x360:d=0.5",
            "-filter_complex", "[0:v][1:v]hstack",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
            "-y", str(path),
        ],
        check=True,
        capture_output=True,
    )
    return path


def _first_pixel_rgb(path: Path) -> tuple[int, int, int]:
    """Mengambil piksel pertama frame pertama sebagai RGB mentah."""
    proc = subprocess.run(
        [
            "ffmpeg", "-i", str(path),
            "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
        ],
        check=True,
        capture_output=True,
    )
    return proc.stdout[0], proc.stdout[1], proc.stdout[2]


def _probe_video(path: Path) -> dict:
    out = subprocess.run(
        [
            "ffprobe", "-v", "error", "-select_streams", "v:0",
            "-show_entries", "stream=codec_name,width,height",
            "-of", "json", str(path),
        ],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    return json.loads(out)["streams"][0]


def test_crop_vertical_menghasilkan_9_16_h264(tmp_path: Path):
    src = _split_color_video(tmp_path / "src.mp4")
    dest = tmp_path / "out.mp4"

    ffmpeg.crop_vertical(src, dest, focus_x=0.5)

    assert dest.exists() and dest.stat().st_size > 0
    stream = _probe_video(dest)
    assert stream["codec_name"] == "h264"
    assert stream["width"] == 720
    assert stream["height"] == 1280


def test_crop_vertical_focus_kiri_memilih_sisi_merah(tmp_path: Path):
    """focus_x=0 → jendela crop di tepi kiri (merah)."""
    src = _split_color_video(tmp_path / "src.mp4")
    dest = tmp_path / "out.mp4"

    ffmpeg.crop_vertical(src, dest, focus_x=0.0)

    r, _g, b = _first_pixel_rgb(dest)
    assert r > 150 and b < 80


def test_crop_vertical_focus_kanan_memilih_sisi_biru(tmp_path: Path):
    """focus_x=1 → jendela crop di tepi kanan (biru)."""
    src = _split_color_video(tmp_path / "src.mp4")
    dest = tmp_path / "out.mp4"

    ffmpeg.crop_vertical(src, dest, focus_x=1.0)

    r, _g, b = _first_pixel_rgb(dest)
    assert b > 150 and r < 80


def test_portrait_path_moves_per_frame_and_jumps_without_panning_across_a_cut(tmp_path):
    source = tmp_path / "source.mp4"
    dest = tmp_path / "portrait.mp4"
    subprocess.run([
        "ffmpeg", "-nostdin", "-loglevel", "error",
        "-f", "lavfi", "-i", "color=red:s=160x90:r=20:d=2",
        "-f", "lavfi", "-i", "color=lime:s=160x90:r=20:d=2",
        "-f", "lavfi", "-i", "color=blue:s=160x90:r=20:d=2",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
        "-filter_complex", "[0:v][1:v][2:v]hstack=inputs=3",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(source),
    ], check=True, capture_output=True)
    path = {
        "version": 1, "durationSec": 2,
        "keyframes": [
            *({"timeSec": index / 238, "x": 0.1 + 0.8 * index / 238} for index in range(239)),
            {"timeSec": 1.5, "x": 0.1, "cut": True},
        ],
    }
    ffmpeg.crop_vertical_path(source, dest, path)
    assert _probe_video(dest) == {"codec_name": "h264", "width": 720, "height": 1280}
    assert _probe(dest)["codec_name"] == "aac"

    def first_pixel(time_sec):
        raw = subprocess.check_output([
            "ffmpeg", "-nostdin", "-loglevel", "error", "-ss", str(time_sec), "-i", str(dest),
            "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
        ])
        return raw[:3]

    for time_sec, channel in [(0, 0), (0.5, 1), (1.45, 2), (1.5, 0)]:
        rgb = first_pixel(time_sec)
        assert rgb[channel] > 150
        assert all(value < 80 for index, value in enumerate(rgb) if index != channel)
