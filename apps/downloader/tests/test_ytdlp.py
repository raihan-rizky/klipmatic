import json
import logging
from pathlib import Path

import pytest
from app import ytdlp
from app.errors import JobError
from app.ytdlp import SourceMeta, classify_ytdlp_error, parse_meta

FIXTURES = Path(__file__).parent / "fixtures"


def test_blocked_tiktok_preserves_the_original_failure(monkeypatch):
    blocked = JobError('SOURCE_BLOCKED', reason='SOURCE_HTTP', http_status=403)

    def fail(*args, **kwargs):
        raise blocked

    monkeypatch.setattr(ytdlp, 'probe', fail)
    with pytest.raises(JobError) as error:
        ytdlp.probe_with_fallback('https://www.tiktok.com/@example/video/123456', session=object())
    assert error.value is blocked


def test_parse_meta_membaca_field_yang_dipakai():
    raw = json.loads((FIXTURES / "ytdlp_youtube_ok.json").read_text(encoding="utf-8"))
    meta = parse_meta(raw)
    assert isinstance(meta, SourceMeta)
    assert meta.title
    assert meta.duration_sec > 0
    assert meta.availability == "public"


def test_parse_meta_menolak_durasi_melebihi_batas():
    with pytest.raises(JobError) as e:
        parse_meta({"title": "x", "duration": 5 * 3600, "availability": "public"})
    assert e.value.code == "SOURCE_TOO_LONG"
    assert e.value.terminal is True


def test_parse_meta_menolak_durasi_tidak_diketahui():
    with pytest.raises(JobError) as e:
        parse_meta({"title": "siaran langsung", "availability": "public"})
    assert e.value.code == "SOURCE_UNAVAILABLE"


@pytest.mark.parametrize(
    "stderr,code,terminal",
    [
        ("ERROR: Sign in to confirm you're not a bot", "SOURCE_BLOCKED", False),
        (
            "HTTP error 403 Forbidden; Server returned 403 Forbidden (access denied)",
            "SOURCE_BLOCKED",
            False,
        ),
        ("ERROR: Video unavailable. This video is private", "SOURCE_UNAVAILABLE", True),
        ("ERROR: This video has been removed by the uploader", "SOURCE_UNAVAILABLE", True),
        (
            "ERROR: Video unavailable. The uploader has not made this video available in your country",
            "SOURCE_GEOBLOCKED",
            True,
        ),
        ("ERROR: Sign in to confirm your age", "SOURCE_AGE_RESTRICTED", True),
        ("ERROR: Unable to extract player response", "INTERNAL", False),
        ("ERROR: sesuatu yang belum pernah terjadi", "INTERNAL", False),
    ],
)
def test_classify_ytdlp_error(stderr, code, terminal):
    err = classify_ytdlp_error(stderr)
    assert err.code == code
    assert err.terminal is terminal


def test_pesan_error_tidak_membocorkan_stderr_mentah_ke_kode():
    err = classify_ytdlp_error("ERROR: /home/rahasia/path/bocor.txt not found")
    assert err.code == "INTERNAL"


def test_probe_emits_safe_subprocess_events(media_origin, caplog):
    caplog.set_level(logging.INFO)
    ytdlp.probe(media_origin.url+'?token=secret', session=media_origin.session)

    events = [
        (record.event_name, record.event_fields)
        for record in caplog.records
        if record.name == "app.subprocesses" and hasattr(record, "event_name")
    ]
    assert [name for name, _fields in events] == [
        "subprocess.started",
        "subprocess.completed",
    ]
    assert events[-1][1]["tool"] == "yt-dlp"
    assert events[-1][1]["operation"] == "probe"
    assert "token=secret" not in caplog.text
