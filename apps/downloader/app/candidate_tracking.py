from __future__ import annotations

import logging
import math
import os
import re
from dataclasses import dataclass
from itertools import pairwise
from pathlib import Path
from subprocess import TimeoutExpired
from tempfile import TemporaryDirectory

from app.errors import JobError, StaleAttempt
from app.face_focus import _create_detector
from app.ffmpeg import MAX_REFRAME_KEYFRAMES
from app.source_provider import direct_env
from app.subprocesses import run_command

log = logging.getLogger(__name__)
FRAMES_PER_SECOND = 2
EXTRA_SAMPLES = 48
DETECTION_SIZE = 480
CUT_THRESHOLD = 0.40
MAX_PAN_PER_SECOND = 0.24
_FRAME_TIME = re.compile(r"\[Parsed_metadata_\d+ @ [^\]]+\] frame:(\d+)\s+pts:(\d+)")
_SCENE_SCORE = re.compile(r"\[Parsed_metadata_\d+ @ [^\]]+\] lavfi\.scene_score=(\S+)")


@dataclass(frozen=True, slots=True)
class _Sample:
    time_sec: float
    cut: bool
    path: Path


@dataclass(frozen=True, slots=True)
class _Face:
    left: float
    top: float
    right: float
    bottom: float
    confidence: float

    @property
    def center(self) -> tuple[float, float]:
        return (self.left + self.right) / 2, (self.top + self.bottom) / 2

    @property
    def area(self) -> float:
        return (self.right - self.left) * (self.bottom - self.top)

    @property
    def prominence(self) -> float:
        return self.confidence * math.sqrt(self.area)


@dataclass(slots=True, eq=False)
class _Track:
    face: _Face
    seen_at: float
    hits: int = 1
    velocity_x: float = 0
    velocity_y: float = 0

    def observe(self, face: _Face, time_sec: float) -> None:
        elapsed = time_sec - self.seen_at
        if elapsed >= 0.08:
            x, y = face.center
            previous_x, previous_y = self.face.center
            self.velocity_x = (self.velocity_x + (x - previous_x) / elapsed) * 0.5
            self.velocity_y = (self.velocity_y + (y - previous_y) / elapsed) * 0.5
        self.face = face
        self.seen_at = time_sec
        self.hits += 1


def _sampling_interval(duration_sec: float) -> float:
    return max(1 / FRAMES_PER_SECOND, duration_sec / (MAX_REFRAME_KEYFRAMES - EXTRA_SAMPLES))


def _sample_video(src: Path, output_dir: Path, duration_sec: float, *, session=None) -> list[_Sample]:
    interval = _sampling_interval(duration_sec)
    regular_count = math.ceil(duration_sec / interval)
    spare = MAX_REFRAME_KEYFRAMES - regular_count
    motion_budget = min(24, spare // 2)
    cut_budget = spare - motion_budget
    bucket = f"floor(t/{interval:.12g})"
    # One regular frame per timestamp bucket leaves coverage intact if all cut slots are used early.
    select = (
        f"if(eq(n,0)+gt({bucket},ld(0)),1+st(0,{bucket}),"
        f"if(gt(scene,{CUT_THRESHOLD})*lt(ld(1),{cut_budget}),st(1,ld(1)+1),"
        f"if(gt(scene,.06)*gte(t-prev_selected_t,.22)*lt(ld(2),{motion_budget}),st(2,ld(2)+1),0)))"
    )
    size = DETECTION_SIZE
    scale = (
        f"scale=w='max(2,2*round({size}*min(1,dar)/2))':"
        f"h='max(2,2*round({size}*min(1,1/dar)/2))':flags=fast_bilinear,setsar=1"
    )
    filters = (
        f"trim=end={duration_sec:.12g},settb=AVTB,{scale},"
        f"select='{select}',metadata=mode=print:key=lavfi.scene_score"
    )
    proc = run_command(
        [
            "ffmpeg", "-nostdin", "-hide_banner", "-nostats", "-loglevel", "info",
            "-threads", "2", "-filter_threads", "1", "-i", str(src), "-map", "0:v:0",
            "-vf", filters, "-fps_mode", "passthrough", "-frames:v", str(MAX_REFRAME_KEYFRAMES),
            "-threads:v", "1", "-q:v", "5", "-start_number", "0", str(output_dir / "%04d.jpg"),
        ],
        tool="ffmpeg", operation="sample_candidate_video", timeout_sec=90,
        env=direct_env(os.environ), session=session,
    )
    if proc.returncode:
        log.warning("Candidate video sampling failed.")
        return []

    samples: list[_Sample] = []
    frame: tuple[float, Path] | None = None
    for line in proc.stderr.splitlines():
        if match := _FRAME_TIME.search(line):
            index, timestamp = match.groups()
            frame = (int(timestamp) * 1e-6, output_dir / f"{int(index):04d}.jpg")
        elif frame and (match := _SCENE_SCORE.search(line)):
            time_sec, path = frame
            cut = time_sec > 0 and float(match[1]) >= CUT_THRESHOLD
            if 0 <= time_sec <= duration_sec and (not samples or time_sec > samples[-1].time_sec) and path.is_file():
                samples.append(_Sample(time_sec, cut, path))
            frame = None
    return samples


def _detect_faces(samples: list[_Sample], *, session=None) -> tuple[list[list[_Face]], float]:
    import mediapipe as mp

    aspect = 1.0
    frames: list[list[_Face]] = []
    timestamp_ms = -1
    with _create_detector() as detector:
        for sample in samples:
            if session is not None:
                session.check_active()
            try:
                image = mp.Image.create_from_file(str(sample.path))
            except (OSError, RuntimeError, ValueError):
                frames.append([])
                continue
            aspect = image.width / image.height
            timestamp_ms = max(timestamp_ms + 1, round(sample.time_sec * 1000))
            faces: list[_Face] = []
            for detection in detector.detect_for_video(image, timestamp_ms).detections:
                box = detection.bounding_box
                if box is None or not detection.categories:
                    continue
                confidence = detection.categories[0].score
                if not math.isfinite(confidence) or confidence < 0.55:
                    continue
                face = _Face(
                    _clamp(box.origin_x / image.width),
                    _clamp(box.origin_y / image.height),
                    _clamp((box.origin_x + box.width) / image.width),
                    _clamp((box.origin_y + box.height) / image.height),
                    confidence,
                )
                if box.width > 0 and box.height > 0 and face.area >= 0.001:
                    faces.append(face)
            frames.append(sorted(faces, key=lambda face: -face.prominence)[:8])
    return frames, aspect


def _clamp(value: float, low: float = 0, high: float = 1) -> float:
    return min(max(value, low), high)


def _match_cost(track: _Track, face: _Face, time_sec: float) -> float | None:
    elapsed = time_sec - track.seen_at
    previous = track.face
    x, y = face.center
    previous_x, previous_y = previous.center
    dx = _clamp(track.velocity_x * elapsed, -0.2, 0.2)
    dy = _clamp(track.velocity_y * elapsed, -0.15, 0.15)
    distance = math.hypot(x - previous_x - dx, (y - previous_y - dy) * 0.7)
    limit = min(0.26, 0.09 + elapsed * 0.13)
    size_change = abs(math.log(face.area / previous.area))
    if distance > limit or size_change > math.log(5):
        return None
    overlap_width = max(0, min(face.right, previous.right + dx) - max(face.left, previous.left + dx))
    overlap_height = max(0, min(face.bottom, previous.bottom + dy) - max(face.top, previous.top + dy))
    intersection = overlap_width * overlap_height
    overlap = intersection / (face.area + previous.area - intersection)
    return 0.6 * distance / limit + 0.3 * (1 - overlap) + 0.1 * size_change - 0.05 * face.confidence


def _associate(
    tracks: list[_Track], faces: list[_Face], time_sec: float, hold_sec: float,
) -> tuple[list[_Track], list[_Track]]:
    live = [track for track in tracks if time_sec - track.seen_at <= hold_sec]
    matches = []
    for track_index, track in enumerate(live):
        for face_index, face in enumerate(faces):
            cost = _match_cost(track, face, time_sec)
            if cost is not None:
                matches.append((cost, track_index, face_index))

    matched_tracks: set[int] = set()
    matched_faces: set[int] = set()
    visible = []
    for _, track_index, face_index in sorted(matches):
        if track_index in matched_tracks or face_index in matched_faces:
            continue
        matched_tracks.add(track_index)
        matched_faces.add(face_index)
        track = live[track_index]
        track.observe(faces[face_index], time_sec)
        visible.append(track)
    new = [_Track(face, time_sec) for index, face in enumerate(faces) if index not in matched_faces]
    return live + new, visible + new


def _target_center(subject: _Track, visible: list[_Track], window: float) -> float:
    face = subject.face
    peers = [track.face for track in visible if track is not subject and
             track.face.prominence >= 0.5 * face.prominence]
    for peer in sorted(peers, key=lambda hit: -hit.prominence):
        left, right = min(face.left, peer.left), max(face.right, peer.right)
        if right - left <= window * 0.9:
            return (left + right) / 2
    return face.center[0]


def _follow(center: float, target: float, elapsed: float, window: float) -> float:
    distance = target - center
    dead_zone = max(0.015, window * 0.07)
    if abs(distance) <= dead_zone:
        return center
    speed_limit = elapsed * MAX_PAN_PER_SECOND
    response = 1 - math.exp(-elapsed * (2 + 8 * abs(distance)))
    return center + _clamp(distance * response, -speed_limit, speed_limit)


def _build_path(
    samples: list[_Sample], detections: list[list[_Face]], aspect: float, duration_sec: float,
) -> dict | None:
    window = min(1, (9 / 16) / aspect)
    half_width = window / 2
    interval = _sampling_interval(duration_sec)
    hold_sec = max(1.25, interval * 2.5)
    last_time = 0.0
    center = 0.5
    coverage = 0.0
    continuous_track = False
    tracks: list[_Track] = []
    subject: _Track | None = None
    challenger: _Track | None = None
    challenge_since = 0.0
    keyframes: list[dict] = []
    for index, (sample, faces) in enumerate(zip(samples, detections, strict=True)):
        time_sec = sample.time_sec
        if sample.cut:
            tracks, subject, challenger = [], None, None
        tracks, visible = _associate(tracks, faces, time_sec, hold_sec)
        strongest = max(visible, key=lambda track: track.face.prominence, default=None)
        if subject not in tracks:
            subject, challenger = strongest, None
        elif subject in visible and strongest is not None and strongest is not subject and (
            strongest.face.prominence > subject.face.prominence * 1.65
        ):
            if challenger is not strongest:
                challenger, challenge_since = strongest, time_sec
            elif time_sec - challenge_since >= 1.5:
                subject, challenger = strongest, None
        else:
            challenger = None

        if subject in visible:
            target = _target_center(subject, visible, window)
            next_time = samples[index + 1].time_sec if index + 1 < len(samples) else duration_sec
            coverage += min(interval * 1.5, next_time - time_sec)
            continuous_track |= subject.hits >= 2
        else:
            target = center if subject is not None else 0.5
        target = _clamp(target, half_width, 1 - half_width)
        center = target if index == 0 or sample.cut else _follow(center, target, time_sec - last_time, window)
        point = {"timeSec": time_sec, "x": round(center, 6)}
        if sample.cut:
            point["cut"] = True
        # Keep both ends of a stationary span so interpolation cannot introduce a premature pan.
        if len(keyframes) >= 2 and not point.get("cut") and not keyframes[-1].get("cut") and (
            keyframes[-2]["x"] == keyframes[-1]["x"] == point["x"]
        ):
            keyframes[-1] = point
        else:
            keyframes.append(point)
        last_time = time_sec

    if window >= 0.99 or not continuous_track or coverage < duration_sec * 0.2:
        return None
    return {"version": 1, "durationSec": duration_sec, "keyframes": keyframes}


def analyze_candidate_video(
    src: Path, duration_sec: float, *, session=None,
) -> tuple[dict | None, tuple[float, ...] | None]:
    """Return the crop path and shot times. Missing shot coverage is reported as None."""
    if not math.isfinite(duration_sec) or duration_sec <= 0:
        return None, None
    with TemporaryDirectory(prefix="tracking-", dir=src.parent) as workspace:
        try:
            samples = _sample_video(src, Path(workspace), duration_sec, session=session)
        except (JobError, OSError, TimeoutExpired) as error:
            if session is not None:
                session.check_active()
            log.warning("Candidate video sampling unavailable (%s).", type(error).__name__)
            return None, None
        coverage_tolerance = 2 * _sampling_interval(duration_sec)
        if (
            not samples or samples[0].time_sec > coverage_tolerance
            or samples[-1].time_sec < duration_sec - coverage_tolerance
            or any(right.time_sec - left.time_sec > coverage_tolerance for left, right in pairwise(samples))
        ):
            return None, None
        shots = tuple(sample.time_sec for sample in samples if sample.cut)
        try:
            detections, aspect = _detect_faces(samples, session=session)
        except StaleAttempt:
            raise
        except Exception as error:  # noqa: BLE001 - detector failures leave measured cuts usable
            if session is not None:
                session.check_active()
            log.warning("Candidate face detection unavailable (%s).", type(error).__name__)
            return None, shots
        return _build_path(samples, detections, aspect, duration_sec), shots
