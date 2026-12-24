from __future__ import annotations

import hashlib
import json
import math
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from app.errors import JobError
from app.source_provider import direct_env
from app.subprocesses import run_command

# Whisper mengharapkan 16 kHz mono. Menghasilkannya di sini membuat berkas
# kecil (~40 MB per jam) dan menghemat kerja di sisi penyedia transkripsi.
SAMPLE_RATE = 16000
BITRATE = "24k"
MAX_REFRAME_KEYFRAMES = 240


@dataclass(frozen=True)
class MediaProbe:
    media_type: Literal["image", "audio", "video"]
    duration_sec: float | None
    width: int | None
    height: int | None
    has_audio: bool


def _positive_float(value: object) -> float | None:
    try:
        number = float(str(value))
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def probe_media(path: Path, *, session=None) -> MediaProbe:
    """Read trusted media metadata with ffprobe, never from upload headers."""
    proc = run_command(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_streams",
            "-show_format",
            "-of",
            "json",
            str(path),
        ],
        tool="ffprobe",
        operation="probe_media",
        timeout_sec=60,
        session=session,
        env=direct_env(os.environ),
    )
    if proc.returncode != 0:
        raise JobError("ASSET_INVALID", f"ffprobe gagal: {proc.stderr[-500:]}", terminal=True)
    try:
        payload = json.loads(proc.stdout)
    except json.JSONDecodeError as error:
        raise JobError("ASSET_INVALID", "hasil ffprobe tidak valid", terminal=True) from error

    streams = payload.get("streams") if isinstance(payload, dict) else None
    streams = streams if isinstance(streams, list) else []
    visual = next(
        (stream for stream in streams if isinstance(stream, dict) and stream.get("codec_type") == "video"),
        None,
    )
    audio = next(
        (stream for stream in streams if isinstance(stream, dict) and stream.get("codec_type") == "audio"),
        None,
    )
    if visual is None and audio is None:
        raise JobError("ASSET_INVALID", "file tidak memiliki stream media", terminal=True)

    format_data = payload.get("format") if isinstance(payload, dict) else {}
    format_data = format_data if isinstance(format_data, dict) else {}
    durations = [_positive_float(format_data.get("duration"))]
    durations.extend(
        _positive_float(stream.get("duration"))
        for stream in streams
        if isinstance(stream, dict)
    )
    duration = max((value for value in durations if value is not None), default=None)

    if visual is None:
        return MediaProbe("audio", duration, None, None, True)

    format_name = str(format_data.get("format_name") or "")
    codec_name = str(visual.get("codec_name") or "")
    still_image = (
        any(marker in format_name for marker in ("image2", "png_pipe", "jpeg_pipe", "webp_pipe"))
        or (duration is None and codec_name in {"png", "mjpeg", "webp"})
    )
    media_type: Literal["image", "video"] = "image" if still_image else "video"
    if media_type == "video" and duration is None:
        raise JobError("ASSET_INVALID", "durasi video tidak ditemukan", terminal=True)
    return MediaProbe(
        media_type,
        duration,
        int(visual["width"]) if visual.get("width") else None,
        int(visual["height"]) if visual.get("height") else None,
        audio is not None,
    )


def extract_audio(src: Path, dest: Path, *, session=None) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    proc = run_command(
        [
            "ffmpeg", "-i", str(src), "-vn",
            "-ac", "1", "-ar", str(SAMPLE_RATE),
            "-c:a", "libopus", "-b:a", BITRATE,
            "-y", str(dest),
        ],
        tool="ffmpeg",
        operation="extract_audio",
        timeout_sec=1800,
        session=session,
        env=direct_env(os.environ),
    )
    if proc.returncode != 0 or not dest.exists():
        raise JobError('INTERNAL', 'Audio conversion did not complete.', reason='EXTRACTOR')
    return dest


def extract_thumbnail(src: Path, dest: Path, *, session=None) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    proc = run_command(
        [
            "ffmpeg",
            "-i",
            str(src),
            "-frames:v",
            "1",
            "-vf",
            "scale=640:360:force_original_aspect_ratio=increase,crop=640:360",
            "-c:v",
            "libwebp",
            "-quality",
            "78",
            "-y",
            str(dest),
        ],
        tool="ffmpeg",
        operation="extract_thumbnail",
        timeout_sec=120,
        session=session,
        env=direct_env(os.environ),
    )
    if proc.returncode != 0 or not dest.exists():
        raise JobError("INTERNAL", f"thumbnail ffmpeg gagal: {proc.stderr[-500:]}")
    return dest


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def crop_vertical(
    src: Path,
    dest: Path,
    focus_x: float,
    *,
    width: int = 720,
    height: int = 1280,
    session=None,
) -> Path:
    """Encode a portrait view centered at a fraction of the source width."""
    filters = _portrait_filter(str(float(focus_x)), width, height)
    return _encode_portrait(src, dest, filters, "crop_vertical", session)


def crop_vertical_path(
    src: Path,
    dest: Path,
    path: dict,
    *,
    width: int = 720,
    height: int = 1280,
    session=None,
) -> Path:
    keyframes = _reframe_keyframes(path)
    filters = "settb=AVTB," + _portrait_filter(_reframe_expression(keyframes), width, height)
    return _encode_portrait(src, dest, filters, "crop_vertical_path", session)


def _reframe_keyframes(path: dict) -> list[tuple[float, float, bool]]:
    duration = path.get("durationSec")
    frames = path.get("keyframes")
    if (
        type(path.get("version")) is not int or path["version"] != 1
        or not _finite_number(duration) or duration <= 0
        or not isinstance(frames, list) or not 0 < len(frames) <= MAX_REFRAME_KEYFRAMES
    ):
        raise ValueError("Invalid crop path")

    keyframes = []
    previous_time = -1.0
    for frame in frames:
        if not isinstance(frame, dict):
            raise TypeError("Crop keyframe must be an object")
        time_sec, center = frame.get("timeSec"), frame.get("x")
        cut = frame.get("cut", False)
        if (
            not _finite_number(time_sec) or not 0 <= time_sec <= duration or time_sec <= previous_time
            or not _finite_number(center) or not 0 <= center <= 1 or type(cut) is not bool
        ):
            raise ValueError("Invalid crop keyframe")
        keyframes.append((float(time_sec), float(center), cut))
        previous_time = time_sec
    return keyframes


def _finite_number(value: object) -> bool:
    try:
        return type(value) in (int, float) and math.isfinite(value)
    except OverflowError:
        return False


def _reframe_expression(keyframes: list[tuple[float, float, bool]]) -> str:
    # Bound argument length without rounding the timestamps at shot boundaries.
    def position(value: float) -> str:
        return f"{value:.8f}".rstrip("0").rstrip(".")

    def interval(start: int, end: int) -> str:
        if start == end:
            time_sec, center, _ = keyframes[start]
            if end == len(keyframes) - 1:
                return position(center)
            next_time, next_center, cut = keyframes[start + 1]
            if cut or center == next_center:
                return position(center)
            return f"lerp({position(center)},{position(next_center)},(t-{time_sec})/{next_time - time_sec})"
        right = (start + end + 1) // 2
        return f"if(lt(t,{keyframes[right][0]}),{interval(start, right - 1)},{interval(right, end)})"

    first_time, first_center, _ = keyframes[0]
    return f"if(lt(t,{first_time}),{position(first_center)},{interval(0, len(keyframes) - 1)})"


def _portrait_filter(center: str, width: int, height: int) -> str:
    aspect = f"{width}/{height}"
    return (
        f"crop=w='min(iw,ih*({aspect})/sar)':h='min(ih,iw*sar/({aspect}))':"
        f"x='clip(({center})*iw-ow/2,0,iw-ow)':y='(ih-oh)/2',"
        f"scale={width}:{height}:flags=lanczos,setsar=1"
    )


def _encode_portrait(src: Path, dest: Path, filters: str, operation: str, session) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    proc = run_command(
        [
            "ffmpeg", "-nostdin", "-y", "-hide_banner", "-loglevel", "error",
            "-i", str(src),
            "-map", "0:v:0", "-map", "0:a:0?",
            "-vf", filters,
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "28",
            "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "128k",
            "-movflags", "+faststart",
            str(dest),
        ],
        tool="ffmpeg",
        operation=operation,
        timeout_sec=600,
        session=session,
        env=direct_env(os.environ),
    )
    if proc.returncode != 0 or not dest.exists():
        raise JobError("INTERNAL", f"ffmpeg crop gagal: {proc.stderr[-500:]}")
    return dest
