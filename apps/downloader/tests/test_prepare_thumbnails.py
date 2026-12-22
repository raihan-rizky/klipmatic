import logging
from pathlib import Path
from unittest.mock import MagicMock
from uuid import UUID

import app.handlers.prepare_thumbnails as thumbnails
import pytest
from app.errors import JobError
from app.handlers import render_previews
from app.media_batch import MediaOutput
from app.queue import Job, claim_job, fail_job

from tests.pipeline_fakes import MemoryStorage, batch_options, claimed_job


def setup_project_with_candidates(conn, count: int):
    uid = conn.execute(
        "insert into auth.users (email) values (%s) returning id",
        (f"thumb-{count}@test.id",),
    ).fetchone()[0]
    conn.execute("insert into profiles (user_id) values (%s)", (uid,))
    sid = conn.execute(
        "insert into sources (kind, external_id, is_public, url_original, status, duration_sec) "
        "values ('youtube', %s, true, 'https://youtu.be/thumbs', 'ready', 600) returning id",
        (f"thumb-source-{count}",),
    ).fetchone()[0]
    pid = conn.execute(
        "insert into projects (user_id, source_id, title) "
        "values (%s, %s, 'Thumbs') returning id",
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


def thumbnail_job(conn, uid: str, sid: str, pid: str) -> Job:
    payload = {"source_id": sid, "project_id": pid}
    return claimed_job(conn, 'prepare_thumbnails', payload, user_id=uid, project_id=pid)


def fake_extract(_src: Path, dest: Path, **kwargs) -> Path:
    dest.write_bytes(b"webp")
    return dest


def test_thumbnail_time_uses_twenty_percent_capped_at_two_seconds():
    assert thumbnails.thumbnail_time(10, 15) == pytest.approx(11)
    assert thumbnails.thumbnail_time(10, 80) == pytest.approx(12)


@pytest.mark.parametrize('tied', [False, True], ids=['distinct-scores', 'tied-scores'])
def test_handler_prepares_only_ranked_top_ten(conn, tmp_path, tied):
    uid, sid, pid, ids = setup_project_with_candidates(conn, count=12)
    if tied:
        for position, candidate_id in enumerate(ids):
            conn.execute('update clip_candidates set id=%s, score=.5, start_sec=0 where id=%s',
                         (UUID(int=len(ids)-position), candidate_id))
        conn.commit()
    downloaded = []
    storage = MagicMock()

    def fake_download(_url, start, end, dest, **kwargs):
        downloaded.append((start, end))
        dest.write_bytes(b"video")
        return dest

    thumbnails.handle_prepare_thumbnails(
        conn,
        thumbnail_job(conn, uid, sid, pid),
        storage=storage,
        download=fake_download,
        extract=fake_extract,
        workdir=tmp_path,
        **batch_options(tmp_path),
    )
    rows = conn.execute(
        "select thumbnail_status from clip_candidates where project_id=%s "
        "order by score desc, start_sec asc, id",
        (pid,),
    ).fetchall()
    assert [row[0] for row in rows[:10]] == ["ready"] * 10
    assert [row[0] for row in rows[10:]] == ["pending"] * 2
    assert len(downloaded) == 10
    assert storage.put_file.call_count == 10
    # Re-analysis deletes replaced thumbnails. Identical frames in distinct
    # candidates must be independently deletable.
    assert len({call.args[0] for call in storage.put_file.call_args_list}) == 10
    assert all(call.args[2] == "image/webp" for call in storage.put_file.call_args_list)


def test_one_thumbnail_failure_preserves_success_and_retries_job(conn, tmp_path, caplog):
    caplog.set_level(logging.INFO)
    uid, sid, pid, _ = setup_project_with_candidates(conn, count=2)
    calls = 0

    def flaky_download(_url, _start, _end, dest, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise JobError("SOURCE_BLOCKED", "temporary")
        dest.write_bytes(b"video")
        return dest

    with pytest.raises(JobError):
        thumbnails.handle_prepare_thumbnails(
            conn, thumbnail_job(conn, uid, sid, pid), storage=MagicMock(),
            download=flaky_download, extract=fake_extract, workdir=tmp_path,
            **batch_options(tmp_path),
        )
    states = [
        row[0]
        for row in conn.execute(
            "select thumbnail_status from clip_candidates where project_id=%s "
            "order by score desc",
            (pid,),
        ).fetchall()
    ]
    assert states == ["failed", "ready"]
    events = [
        (record.event_name, record.event_fields)
        for record in caplog.records
        if hasattr(record, "event_name")
        and record.event_name == "thumbnail.failed"
    ]
    assert len(events) == 1
    assert events[0][1]["error_code"] == "SOURCE_BLOCKED"
    assert events[0][1]["error_class"] == "JobError"
    assert events[0][1]["candidate_id"]
    assert "temporary" not in caplog.text


def test_handler_rejects_job_for_different_owner(conn, tmp_path):
    uid, sid, pid, _ = setup_project_with_candidates(conn, count=1)
    other = conn.execute(
        "insert into auth.users (email) values ('other-thumb@test.id') returning id"
    ).fetchone()[0]
    conn.execute("insert into profiles (user_id) values (%s)", (other,))
    conn.commit()
    job = thumbnail_job(conn, str(other), sid, pid)

    with pytest.raises(JobError) as error:
        thumbnails.handle_prepare_thumbnails(
            conn, job, storage=MagicMock(), workdir=tmp_path
        )

    assert error.value.terminal is True
    assert uid != str(other)


@pytest.fixture
def shared_range(conn, tmp_path, monkeypatch):
    uid, sid, pid, ids = setup_project_with_candidates(conn, count=1)
    conn.execute("update sources set url_original='https://youtu.be/srREmJr8BwI' where id=%s", (sid,))
    conn.commit()
    job = claimed_job(conn, 'prepare_thumbnails',
                      {'source_id': sid, 'project_id': pid, 'reuse_candidate_range': True},
                      user_id=uid, project_id=pid)
    storage = MemoryStorage()
    calls = []

    def download(_url, start, end, dest, *, session, media):
        assert session.source_closed and media is not None
        calls.append(('range', start, end))
        dest.write_bytes(b'authorized video with audio')

    def extract(src, dest, *, session, at_sec=0):
        assert src.read_bytes() == b'authorized video with audio'
        calls.append(('thumbnail', src, at_sec))
        dest.write_bytes(b'webp')

    def render(item, src, session, *, require_audio):
        assert src.read_bytes() == b'authorized video with audio' and require_audio
        calls.append(('preview', src))
        output = src.parent / 'preview.mp4'
        output.write_bytes(b'vertical video with audio')
        return MediaOutput(output, 'preview_with_audio', item.end-item.start)

    monkeypatch.setattr(render_previews, 'render_candidate_preview', render, raising=False)
    options = batch_options(tmp_path)
    return job, ids[0], calls, {'storage': storage, 'download': download, 'extract': extract, **options}, render


@pytest.mark.parametrize('thumbnail_first', [False, True])
def test_warmup_shares_one_range_and_deferred_candidates_only_get_thumbnails(conn, tmp_path, thumbnail_first):
    uid, sid, pid, ids = setup_project_with_candidates(conn, count=2)
    conn.execute("update clip_candidates set preview_status='deferred' where project_id=%s", (pid,))
    conn.commit()
    common = {'source_id': sid, 'reuse_candidate_range': True}
    warmup = claimed_job(conn, 'render_candidate_preview', {**common, 'candidate_id': ids[0]},
                         user_id=uid, project_id=pid)
    batch = claimed_job(conn, 'prepare_thumbnails', {**common, 'preview_strategy': 'on_demand'},
                        user_id=uid, project_id=pid)
    transfers, captures = [], []

    def download(_url, start, end, dest, **kwargs):
        transfers.append((start, end))
        dest.write_bytes(b'clip')

    def extract(src, dest, *, session, at_sec=0):
        captures.append(at_sec)
        dest.write_bytes(b'webp')

    def crop(src, dest, focus, **kwargs):
        dest.write_bytes(b'preview')

    options = dict(storage=MemoryStorage(), download=download, **batch_options(tmp_path))

    def prepare():
        thumbnails.handle_prepare_thumbnails(conn, batch, extract=extract, **options)

    def preview():
        render_previews.handle_render_previews(conn, warmup, extract_thumbnail=extract,
            extract_frames=lambda *args, **kwargs: [], compute_focus=lambda _: .5, crop=crop, **options)

    for run in ((prepare, preview) if thumbnail_first else (preview, prepare)):
        run()
    assert sorted(transfers) == [(0, 15), (22, 23)]
    assert sorted(captures) == [0, 2]
    assert conn.execute("""select thumbnail_status, preview_status from clip_candidates
        where project_id=%s order by score desc""", (pid,)).fetchall() == [('ready', 'ready'), ('ready', 'deferred')]
    assert conn.execute("select count(*) from jobs where project_id=%s", (pid,)).fetchone() == (2,)


def test_new_youtube_analysis_publishes_both_outputs_from_one_range(conn, shared_range):
    job, cid, calls, options, _ = shared_range
    thumbnails.handle_prepare_thumbnails(conn, job, **options)
    row = conn.execute("""select thumbnail_status,thumbnail_r2_key,preview_status,preview_r2_key
        from clip_candidates where id=%s""", (cid,)).fetchone()
    assert row[::2] == ('ready', 'ready')
    assert options['storage'].get_bytes(row[1]) == b'webp'
    assert options['storage'].get_bytes(row[3]) == b'vertical video with audio'
    assert calls[0] == ('range', 0, 15)
    assert calls[1] == ('thumbnail', calls[2][1], 2)
    assert [call[0] for call in calls] == ['range', 'thumbnail', 'preview']
    assert not calls[1][1].exists()
    assert conn.execute("select count(*) from jobs where continuation_of=%s", (job.id,)).fetchone() == (1,)
    conn.commit()

    continuation = claim_job(conn, 'fixture-worker', ('render_previews',))
    render_previews.handle_render_previews(conn, continuation, storage=options['storage'],
                                         session_factory=options['session_factory'], limits=options['limits'])
    assert len(options['session_factory'].sessions) == 1
    assert conn.execute("select status,attempts from jobs where id=%s", (continuation.id,)).fetchone() == ('done', 1)


def test_shared_range_retry_preserves_a_published_thumbnail(conn, shared_range, monkeypatch):
    job, cid, calls, options, render = shared_range

    def fail_render(*_args, **_kwargs):
        raise JobError('INTERNAL', reason='MEDIA_PROCESSING')

    monkeypatch.setattr(render_previews, 'render_candidate_preview', fail_render)
    with pytest.raises(JobError, match='Media processing did not complete'):
        thumbnails.handle_prepare_thumbnails(conn, job, **options)
    status, key, preview = conn.execute("""select thumbnail_status,thumbnail_r2_key,preview_status
        from clip_candidates where id=%s""", (cid,)).fetchone()
    assert (status, preview) == ('ready', 'failed')
    assert conn.execute("select count(*) from jobs where continuation_of=%s", (job.id,)).fetchone() == (0,)
    conn.commit()
    fail_job(conn, job.id, 'INTERNAL', 'fixture failure', terminal=False,
             worker_id=job.worker_id, attempt=job.attempts, reason='MEDIA_PROCESSING')
    conn.execute("update jobs set run_after=clock_timestamp() where id=%s", (job.id,))
    conn.commit()

    monkeypatch.setattr(render_previews, 'render_candidate_preview', render)
    retry = claim_job(conn, 'fixture-worker', ('prepare_thumbnails',))
    thumbnails.handle_prepare_thumbnails(conn, retry, **options)
    assert (retry.id, retry.attempts) == (job.id, 2)
    assert [call[0] for call in calls] == ['range', 'thumbnail', 'range', 'preview']
    assert conn.execute("""select thumbnail_status,thumbnail_r2_key,preview_status
        from clip_candidates where id=%s""", (cid,)).fetchone() == ('ready', key, 'ready')
