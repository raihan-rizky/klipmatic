import logging
from dataclasses import replace
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from app.errors import JobError
from app.handlers import fetch_segments, render_previews
from app.queue import Job, claim_job, defer_job
from tests.conftest import new_conn
from tests.pipeline_fakes import MemoryStorage, batch_options, claimed_job


def setup_project_with_candidates(conn, count: int):
    uid = conn.execute(
        "insert into auth.users (email) values (%s) returning id",
        (f"render-{count}@test.id",),
    ).fetchone()[0]
    conn.execute("insert into profiles (user_id) values (%s)", (uid,))
    sid = conn.execute(
        "insert into sources (kind, external_id, is_public, url_original, status, duration_sec) "
        "values ('youtube', %s, true, 'https://youtu.be/renders', 'ready', 600) returning id",
        (f"render-source-{count}",),
    ).fetchone()[0]
    pid = conn.execute(
        "insert into projects (user_id, source_id, title) "
        "values (%s, %s, 'Renders') returning id",
        (uid, sid),
    ).fetchone()[0]
    ids = []
    for index in range(count):
        ids.append(
            str(
                conn.execute(
                    "insert into clip_candidates "
                    "(project_id, start_sec, end_sec, score, title, hook_text, transcript_slice) "
                    "values (%s, %s, %s, %s, %s, 'hook', 'words') returning id",
                    (pid, index * 20, index * 20 + 15, 1 - index / 100, f"C{index}"),
                ).fetchone()[0]
            )
        )
    conn.commit()
    return str(uid), str(sid), str(pid), ids


def render_job(conn, uid: str, pid: str) -> Job:
    payload = {"project_id": pid}
    return claimed_job(conn, 'render_previews', payload, user_id=uid, project_id=pid)


def fake_extract_frames(_src: Path, _dest_dir: Path, _fps: float = 0.5, **kwargs) -> list[Path]:
    return []


def fake_crop(src: Path, dest: Path, _focus_x: float, **kwargs) -> Path:
    dest.write_bytes(b"cropped-" + src.read_bytes()[:4])
    return dest


def test_marks_candidates_ready_after_successful_render(conn, tmp_path):
    uid, _sid, pid, ids = setup_project_with_candidates(conn, count=2)
    storage = MagicMock()

    def fake_download(_url, start, end, dest, **kwargs):
        dest.write_bytes(b"video" + str(start).encode())
        return dest

    render_previews.handle_render_previews(
        conn,
        render_job(conn, uid, pid),
        storage=storage,
        download=fake_download,
        extract_frames=fake_extract_frames,
        compute_focus=lambda _frames: 0.5,
        crop=fake_crop,
        workdir=tmp_path,
        **batch_options(tmp_path),
    )

    rows = conn.execute(
        "select preview_status, preview_r2_key from clip_candidates "
        "where project_id = %s order by score desc, start_sec asc",
        (pid,),
    ).fetchall()
    assert [r[0] for r in rows] == ["ready", "ready"]
    for status, key in rows:
        assert status == "ready"
        assert key is not None and key.startswith("previews/")
        assert key.endswith(".mp4")
    assert storage.put_file.call_count == 2
    assert len(ids) == 2


def test_candidate_preview_job_renders_only_the_requested_range(conn, tmp_path):
    uid, sid, pid, ids = setup_project_with_candidates(conn, count=3)
    job = claimed_job(conn, 'render_candidate_preview',
        {'candidate_id': ids[2], 'source_id': sid}, user_id=uid, project_id=pid)
    storage = MagicMock()
    downloads = []

    def fake_download(_url, start, end, dest, **kwargs):
        downloads.append((start, end))
        dest.write_bytes(b'video')
        return dest

    def crop_after_source_is_ready(src, dest, focus, **kwargs):
        row = conn.execute('''select bytes from media_segments
            where source_id=%s and start_sec=40 and end_sec=55 and not is_fixture''', (sid,)).fetchone()
        assert row == (5,)
        conn.commit()
        return fake_crop(src, dest, focus, **kwargs)

    render_previews.handle_render_previews(conn, job, storage=storage, download=fake_download,
        extract_frames=fake_extract_frames, compute_focus=lambda _: .5, crop=crop_after_source_is_ready,
        workdir=tmp_path, **batch_options(tmp_path))

    assert downloads == [(40, 55)]
    assert [call.args[0].split('/')[0] for call in storage.put_file.call_args_list] == ['segments', 'previews']
    assert conn.execute('select preview_status from clip_candidates where project_id = %s order by score desc',
                        (pid,)).fetchall() == [('pending',), ('pending',), ('ready',)]


def test_editor_fetch_joins_a_warm_preview_transfer(conn, tmp_path):
    uid, sid, pid, ids = setup_project_with_candidates(conn, count=1)
    warm = claimed_job(conn, 'render_candidate_preview', {'source_id': sid, 'candidate_id': ids[0]},
                       user_id=uid, project_id=pid)
    editor = claimed_job(conn, 'fetch_segments', {'source_id': sid, 'ranges': [{'start_sec': 0, 'end_sec': 15}]},
                         user_id=uid, project_id=pid)
    storage = MemoryStorage()
    duplicate_download = MagicMock(side_effect=AssertionError('The editor opened a second transfer.'))

    def download_warm(_url, _start, _end, dest, **kwargs):
        with new_conn() as second_worker:
            with pytest.raises(JobError) as deferred:
                fetch_segments.handle_fetch_segments(second_worker, editor, storage=storage, download=duplicate_download,
                                                     workdir=tmp_path, **batch_options(tmp_path))
            assert deferred.value.waits_for_capacity
            assert deferred.value.retry_after is not None
            assert defer_job(second_worker, editor, retry_after=deferred.value.retry_after)
        dest.write_bytes(b'verified unbaked segment')

    render_previews.handle_render_previews(conn, warm, storage=storage, download=download_warm,
        extract_frames=fake_extract_frames, crop=fake_crop, workdir=tmp_path, **batch_options(tmp_path))
    assert conn.execute('select status, attempts from jobs where id=%s', (editor.id,)).fetchone() == ('queued', 0)
    conn.execute('update jobs set run_after=now() where id=%s', (editor.id,))
    conn.commit()
    successor = claim_job(conn, 'editor-after-preview', ('fetch_segments',))
    assert successor is not None and successor.id == editor.id
    fetch_segments.handle_fetch_segments(conn, successor, storage=storage, download=duplicate_download,
                                         workdir=tmp_path, **batch_options(tmp_path))
    assert conn.execute('select status from jobs where id=%s', (editor.id,)).fetchone() == ('done',)
    duplicate_download.assert_not_called()


def test_marks_candidate_rendering_before_download(conn, tmp_path):
    """Status rendering sudah terlihat sebelum I/O kandidat dimulai."""
    uid, _sid, pid, ids = setup_project_with_candidates(conn, count=1)
    seen_statuses: list[str] = []

    def observe_then_download(_url, _start, _end, dest, **kwargs):
        row = conn.execute(
            "select preview_status from clip_candidates where id = %s", (ids[0],)
        ).fetchone()
        seen_statuses.append(str(row[0]))
        dest.write_bytes(b"video")
        return dest

    render_previews.handle_render_previews(
        conn,
        render_job(conn, uid, pid),
        storage=MagicMock(),
        download=observe_then_download,
        extract_frames=fake_extract_frames,
        compute_focus=lambda _frames: 0.5,
        crop=fake_crop,
        workdir=tmp_path,
        **batch_options(tmp_path),
    )

    assert seen_statuses == ["rendering"]


def test_failed_candidate_does_not_abort_batch(conn, tmp_path):
    uid, _sid, pid, ids = setup_project_with_candidates(conn, count=2)
    storage = MagicMock()
    calls = {"n": 0}

    def flaky_download(_url, start, _end, dest, **kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("boom")
        dest.write_bytes(b"video" + str(start).encode())
        return dest

    with pytest.raises(JobError):
        render_previews.handle_render_previews(
            conn, render_job(conn, uid, pid), storage=storage, download=flaky_download,
            extract_frames=fake_extract_frames, compute_focus=lambda _frames: 0.5,
            crop=fake_crop, workdir=tmp_path, **batch_options(tmp_path),
        )

    rows = conn.execute(
        "select id, preview_status, preview_r2_key from clip_candidates "
        "where project_id = %s order by score desc, start_sec asc",
        (pid,),
    ).fetchall()
    by_id = {str(r[0]): (r[1], r[2]) for r in rows}
    # Kandidat pertama (score tertinggi) gagal, kedua tetap ready.
    assert by_id[ids[0]][0] == "failed"
    assert by_id[ids[0]][1] is None
    assert by_id[ids[1]][0] == "ready"
    assert by_id[ids[1]][1] is not None


def test_failed_candidate_emits_structured_safe_event(conn, tmp_path, caplog):
    uid, _sid, pid, ids = setup_project_with_candidates(conn, count=1)
    caplog.set_level(logging.INFO)

    def failed_download(*_args, **kwargs):
        raise RuntimeError("boom")

    with pytest.raises(JobError):
        render_previews.handle_render_previews(
            conn, render_job(conn, uid, pid), storage=MagicMock(), download=failed_download,
            workdir=tmp_path, **batch_options(tmp_path),
        )

    record = next(
        record
        for record in caplog.records
        if getattr(record, "event_name", None) == "preview.failed"
    )
    assert record.event_fields["candidate_id"] == ids[0]
    assert record.event_fields["error_code"] == "INTERNAL"
    assert record.event_fields["error_class"] == "RuntimeError"
    assert record.safe_trace


def test_uploads_content_addressed_key(conn, tmp_path):
    """Key R2 berbasis isi, jadi dua kandidat identik berbagi satu objek."""
    uid, _sid, pid, _ids = setup_project_with_candidates(conn, count=2)
    storage = MagicMock()

    def fake_download(_url, _start, _end, dest, **kwargs):
        dest.write_bytes(b"identik")  # isi sama → hash sama
        return dest

    render_previews.handle_render_previews(
        conn,
        render_job(conn, uid, pid),
        storage=storage,
        download=fake_download,
        extract_frames=fake_extract_frames,
        compute_focus=lambda _frames: 0.5,
        crop=lambda _src, dest, _fx, **kwargs: (dest.write_bytes(b"sama") or dest),
        workdir=tmp_path,
        **batch_options(tmp_path),
    )

    keys = [call.args[0] for call in storage.put_file.call_args_list]
    assert len(set(keys)) == 1  # kedua kandidat berbagi key yang sama


def test_project_not_owned_raises_terminal(conn, tmp_path):
    uid, _sid, pid, _ids = setup_project_with_candidates(conn, count=1)
    other_uid = conn.execute(
        "insert into auth.users (email) values ('other@test.id') returning id"
    ).fetchone()[0]
    conn.execute("insert into profiles (user_id) values (%s)", (other_uid,))
    conn.commit()

    job = render_job(conn, uid, pid)
    job = replace(job, user_id=str(other_uid))

    try:
        render_previews.handle_render_previews(
            conn, job, storage=MagicMock(), workdir=tmp_path,
        )
        assert False, "seharusnya melempar JobError"
    except JobError as exc:
        assert exc.terminal is True
