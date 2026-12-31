from __future__ import annotations

from decimal import Decimal
from functools import partial
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from app.errors import JobError
from app.ffmpeg import MediaProbe
from app.handlers.probe_asset import handle_probe_asset
from app.queue import claim_job, enqueue
from app.reaper import reap_stale_jobs
from app.worker import run_once
from tests.conftest import DB_PKG


def _asset(conn, *, media_type: str = "video") -> tuple[str, str, str]:
    user_id = conn.execute(
        "insert into auth.users (email) values ('probe@test.id') returning id"
    ).fetchone()[0]
    conn.execute("insert into profiles (user_id) values (%s)", (user_id,))
    source_id = conn.execute(
        """
        insert into sources (kind, external_id, is_public, url_original, status)
        values ('youtube', 'probe-asset', true, 'https://youtu.be/probe', 'ready')
        returning id
        """
    ).fetchone()[0]
    project_id = conn.execute(
        "insert into projects (user_id, source_id, title) values (%s, %s, 'probe') returning id",
        (user_id, source_id),
    ).fetchone()[0]
    asset_id = conn.execute(
        """
        insert into media_assets
          (user_id, project_id, source, media_type, status, name, storage_key,
           mime_type, bytes, expires_at)
        values (%s, %s, 'upload', %s, 'uploading', 'clip.mp4',
                'uploads/clip.mp4', 'video/mp4', 12, now() + interval '3 days')
        returning id
        """,
        (user_id, project_id, media_type),
    ).fetchone()[0]
    conn.commit()
    return str(asset_id), str(project_id), str(user_id)


def _enqueue_probe(conn, asset_id, project_id, user_id):
    return enqueue(conn, "probe_asset", {"asset_id": asset_id}, project_id=project_id, user_id=user_id)


def _outcome(conn, job_id, asset_id):
    return conn.execute(
        """select j.status, j.error_code, a.status from jobs j, media_assets a
           where j.id = %s and a.id = %s""", (job_id, asset_id),
    ).fetchone()


def test_probe_video_marks_asset_ready_with_dimensions_and_audio(conn, tmp_path: Path):
    asset_id, project_id, user_id = _asset(conn)
    _enqueue_probe(conn, asset_id, project_id, user_id)
    storage = MagicMock()
    storage.download_to.side_effect = lambda key, dest: dest.write_bytes(b"fake") or dest

    handler = partial(handle_probe_asset, storage=storage, workdir=tmp_path,
                      probe=lambda _: MediaProbe("video", 4.2, 1920, 1080, True))
    assert run_once(conn, "worker", {"probe_asset": handler})

    row = conn.execute(
        "select status, duration_sec, width, height, has_audio from media_assets where id = %s",
        (asset_id,),
    ).fetchone()
    assert row == ("ready", Decimal("4.200"), 1920, 1080, True)


def test_probe_type_mismatch_marks_asset_failed_terminally(conn, tmp_path: Path):
    asset_id, project_id, user_id = _asset(conn, media_type="video")
    job_id = _enqueue_probe(conn, asset_id, project_id, user_id)
    storage = MagicMock()
    handler = partial(handle_probe_asset, storage=storage, workdir=tmp_path,
                      probe=lambda _: MediaProbe("audio", 4.2, None, None, True))
    assert run_once(conn, "worker", {"probe_asset": handler})
    assert _outcome(conn, job_id, asset_id) == ("failed", "ASSET_INVALID", "failed")


def test_storage_failure_marks_upload_failed_only_after_last_attempt(conn, tmp_path: Path):
    asset_id, project_id, user_id = _asset(conn)
    job_id = _enqueue_probe(conn, asset_id, project_id, user_id)
    storage = MagicMock()
    storage.download_to.side_effect = OSError("storage unavailable")
    handler = partial(handle_probe_asset, storage=storage, workdir=tmp_path)

    for job_status, asset_status in [("queued", "uploading"), ("queued", "uploading"), ("dead", "failed")]:
        conn.execute("update jobs set run_after = now() where id = %s", (job_id,))
        assert run_once(conn, "worker", {"probe_asset": handler})
        assert _outcome(conn, job_id, asset_id) == (job_status, "INTERNAL", asset_status)


def test_probe_can_succeed_after_retryable_error(conn, tmp_path: Path):
    asset_id, project_id, user_id = _asset(conn)
    job_id = _enqueue_probe(conn, asset_id, project_id, user_id)
    probe = MagicMock(side_effect=[JobError("INTERNAL"), MediaProbe("video", 4, 1920, 1080, True)])
    handler = partial(handle_probe_asset, storage=MagicMock(), workdir=tmp_path, probe=probe)

    assert run_once(conn, "worker", {"probe_asset": handler})
    assert _outcome(conn, job_id, asset_id) == ("queued", "INTERNAL", "uploading")
    conn.execute("update jobs set run_after = now() where id = %s", (job_id,))
    assert run_once(conn, "worker", {"probe_asset": handler})
    status, _, asset_status = _outcome(conn, job_id, asset_id)
    assert (status, asset_status) == ("done", "ready")


def test_last_probe_timeout_settles_upload(conn):
    asset_id, project_id, user_id = _asset(conn)
    job_id = _enqueue_probe(conn, asset_id, project_id, user_id)
    conn.execute("update jobs set max_attempts = 1 where id = %s", (job_id,))
    assert claim_job(conn, "worker", ("probe_asset",))
    conn.execute("update jobs set worker_deadline_at = now() - interval '1 second' where id = %s", (job_id,))
    assert reap_stale_jobs(conn) == 1
    assert _outcome(conn, job_id, asset_id) == ("dead", "JOB_EXECUTION_TIMEOUT", "failed")


@pytest.mark.parametrize(("initial", "probes", "expected"), [
    ("uploading", ["dead"], "failed"),
    ("uploading", ["failed"], "failed"),
    ("uploading", ["dead", "queued"], "uploading"),
    ("uploading", ["failed", "running"], "uploading"),
    ("uploading", [], "uploading"),
    ("ready", ["dead"], "ready"),
    ("expired", ["failed"], "expired"),
])
def test_repair_only_settles_stranded_uploads(conn, initial, probes, expected):
    asset_id, project_id, user_id = _asset(conn)
    conn.execute("update media_assets set status = %s where id = %s", (initial, asset_id))
    for status in probes:
        job_id = _enqueue_probe(conn, asset_id, project_id, user_id)
        conn.execute("update jobs set status = %s where id = %s", (status, job_id))

    repair = (DB_PKG / "migrations" / "0034_settle_failed_upload_probes.sql").read_text()
    conn.execute(repair)
    row = conn.execute("select status, updated_at from media_assets where id = %s", (asset_id,)).fetchone()
    assert row[0] == expected
    conn.execute(repair)
    assert conn.execute("select status, updated_at from media_assets where id = %s", (asset_id,)).fetchone() == row


def test_probe_rejects_job_with_wrong_owner_before_storage_download(conn, tmp_path: Path):
    asset_id, project_id, _ = _asset(conn)
    other_user = conn.execute("insert into auth.users (email) values ('other@probe.test') returning id").fetchone()[0]
    conn.execute("insert into profiles (user_id) values (%s)", (other_user,))
    job_id = _enqueue_probe(conn, asset_id, project_id, str(other_user))
    storage = MagicMock()

    handler = partial(handle_probe_asset, storage=storage, workdir=tmp_path)
    assert run_once(conn, "worker", {"probe_asset": handler})
    assert _outcome(conn, job_id, asset_id) == ("failed", "ASSET_INVALID", "uploading")
    storage.download_to.assert_not_called()
