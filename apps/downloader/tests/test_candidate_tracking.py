import subprocess
from pathlib import Path

import pytest

from app import candidate_tracking as tracking


def _face(x: float, size: float = 0.08) -> tracking._Face:
    return tracking._Face(x - size / 2, 0.3, x + size / 2, 0.3 + size, 0.9)


def _sample(time_sec: float, cut: bool = False) -> tracking._Sample:
    return tracking._Sample(time_sec, cut, Path(f"{time_sec}.jpg"))


def test_movements_and_brief_gaps_still_follow_the_subject_in_the_final_third():
    times = [index * 0.5 for index in range(180)]
    detections = [
        [] if 68 <= time < 69 else [_face(0.18 + min(0.64, max(0, time - 64) * 0.04))]
        for time in times
    ]
    path = tracking._build_path([_sample(time) for time in times], detections, 16 / 9, 90)
    assert path is not None
    assert path["keyframes"][0]["x"] == pytest.approx(0.18)
    assert path["keyframes"][-1]["x"] > 0.79
    assert path["keyframes"][-1]["timeSec"] > 89
    for left, right in zip(path["keyframes"], path["keyframes"][1:]):
        assert abs(right["x"] - left["x"]) <= 0.24 * (right["timeSec"] - left["timeSec"]) + 1e-6
    gap = [p for p in path["keyframes"] if 67.5 <= p["timeSec"] <= 68.5]
    assert len(gap) == 2
    assert gap[0]["x"] == gap[1]["x"]


def test_cut_resets_framing_and_long_gaps_settle_towards_center():
    samples = [_sample(index / 2, cut=index == 4) for index in range(24)]
    detections = [[_face(0.2)] for _ in range(4)] + [[_face(0.8)] for _ in range(4)] + [[] for _ in range(16)]
    path = tracking._build_path(samples, detections, 16 / 9, 12)
    assert path is not None
    assert {"timeSec": 2.0, "x": 0.8, "cut": True} in path["keyframes"]
    assert path["keyframes"][-1]["x"] == pytest.approx(0.5, abs=0.023)


def test_nearby_faces_fit_together_and_brief_larger_face_does_not_take_over():
    samples = [_sample(index / 2) for index in range(12)]
    close = [[_face(0.4), _face(0.6)] for _ in samples]
    close_path = tracking._build_path(samples, close, 16 / 9, 6)
    assert close_path is not None
    assert all(frame["x"] == pytest.approx(0.5) for frame in close_path["keyframes"])

    wide = [[_face(0.2), _face(0.8, 0.15 if index in (4, 5) else 0.05)] for index in range(len(samples))]
    wide_path = tracking._build_path(samples, wide, 16 / 9, 6)
    assert wide_path is not None
    assert all(frame["x"] == pytest.approx(0.2) for frame in wide_path["keyframes"])


def test_short_false_positive_and_already_portrait_video_keep_default_framing():
    samples = [_sample(index / 2) for index in range(12)]
    assert tracking._build_path(samples, [[_face(0.2)]] + [[] for _ in range(11)], 16 / 9, 6) is None
    assert tracking._build_path(samples, [[_face(0.2)] for _ in samples], 9 / 16, 6) is None


def test_missing_sampling_coverage_is_distinct_from_a_measured_absence_of_cuts(tmp_path, monkeypatch):
    source = tmp_path / "source.mp4"
    monkeypatch.setattr(tracking, "_sample_video", lambda *args, **kwargs: [_sample(0), _sample(0.5)])
    assert tracking.analyze_candidate_video(source, 6) == (None, None)

    def detect(*args, **kwargs):
        raise RuntimeError("Model unavailable")

    monkeypatch.setattr(tracking, "_sample_video", lambda *args, **kwargs: [_sample(t / 2) for t in range(12)])
    monkeypatch.setattr(tracking, "_detect_faces", detect)
    assert tracking.analyze_candidate_video(source, 6) == (None, ())


def test_ffmpeg_samples_actual_frame_timestamps_across_the_range_and_keeps_a_late_cut(tmp_path, monkeypatch):
    source = tmp_path / "source.mp4"
    subprocess.run([
        "ffmpeg", "-nostdin", "-loglevel", "error",
        "-f", "lavfi", "-i", "color=black:s=160x90:r=7:d=122.3",
        "-f", "lavfi", "-i", "color=white:s=160x90:r=7:d=17.7",
        "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0",
        "-c:v", "libx264", "-preset", "ultrafast", str(source),
    ], check=True, capture_output=True)

    observed = []

    def detect(samples, *, session):
        observed.extend(samples)
        return [[_face(0.2 if sample.time_sec < 122 else 0.78)] for sample in samples], 16 / 9

    monkeypatch.setattr(tracking, "_detect_faces", detect)
    path, shots = tracking.analyze_candidate_video(source, 140)
    assert 185 <= len(observed) <= 240
    assert observed[-1].time_sec > 139
    assert all(abs(sample.time_sec * 7 - round(sample.time_sec * 7)) < 0.005 for sample in observed)
    assert shots == pytest.approx((122.4286,), abs=1 / 7)
    assert path is not None
    assert any(frame.get("cut") and frame["x"] > 0.7 for frame in path["keyframes"])
    assert not list(tmp_path.glob("tracking-*"))
