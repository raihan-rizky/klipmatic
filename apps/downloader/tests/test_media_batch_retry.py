import json
import subprocess
from dataclasses import replace
from types import SimpleNamespace

import pytest
from app.errors import JobError, StaleAttempt
from app.handlers.fetch_segments import handle_fetch_segments
from app.handlers.prepare_thumbnails import handle_prepare_thumbnails
from app.handlers.render_previews import handle_render_previews
from app.media_batch import verify_local_media
from app.pipeline_queue import finish_pipeline_job
from app.queue import claim_job, fail_job
from app.session_resources import SessionLimits

from tests.pipeline_fakes import MemoryStorage, SessionFactory, claimed_job

HANDLERS = {'fetch_segments': handle_fetch_segments, 'prepare_thumbnails': handle_prepare_thumbnails,
            'render_previews': handle_render_previews}


def test_shared_range_preview_rejects_a_decodable_video_without_audio(tmp_path):
    path = tmp_path / 'silent-preview.mp4'
    subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
                    'color=c=blue:s=90x160:r=24:d=1', '-c:v', 'libx264', '-threads', '1', str(path)],
                   check=True, timeout=60)
    with pytest.raises(JobError) as error:
        verify_local_media(path, kind='preview_with_audio', expected_duration=1)
    assert error.value.reason == 'MEDIA_INVALID'


def test_shared_range_preview_rejects_audio_ending_early(tmp_path):
    path = tmp_path / 'short-audio.mp4'
    subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
                    'color=c=blue:s=90x160:r=24:d=3', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
                    '-c:v', 'libx264', '-c:a', 'aac', '-threads', '1', str(path)], check=True, timeout=60)
    with pytest.raises(JobError) as error:
        verify_local_media(path, kind='preview_with_audio', expected_duration=3)
    assert error.value.reason == 'MEDIA_INVALID'


@pytest.fixture(params=list(HANDLERS))
def batch(request, conn, tmp_path):
    kind = request.param
    uid = conn.execute("insert into auth.users(email) values ('batch@test.id') returning id").fetchone()[0]
    conn.execute('insert into profiles(user_id) values (%s)', (uid,))
    sid = conn.execute("""insert into sources(kind,external_id,is_public,url_original,status,duration_sec)
        values ('youtube','srREmJr8BwI',true,'https://youtu.be/srREmJr8BwI','ready',120) returning id""").fetchone()[0]
    pid = conn.execute("insert into projects(user_id,source_id,title) values (%s,%s,'batch') returning id", (uid, sid)).fetchone()[0]
    candidates = [str(conn.execute("""insert into clip_candidates
        (project_id,start_sec,end_sec,score,title,hook_text,transcript_slice)
        values (%s,%s,%s,%s,'candidate','hook','words') returning id""",
        (pid, i*10, i*10+3, 1-i/10)).fetchone()[0]) for i in range(2)]
    conn.execute("""insert into transcripts(source_id,provider,model,language,r2_key,word_count)
        values (%s,'youtube_caption','caption-hybrid-v1','id','transcripts/available.json',40)""", (sid,))
    conn.commit()
    uid, sid, pid = map(str, (uid, sid, pid))
    payload = {'source_id': sid, 'project_id': pid}
    if kind == 'fetch_segments':
        payload['ranges'] = [{'start_sec': 0, 'end_sec': 3}, {'start_sec': 10, 'end_sec': 13}]
    job = claimed_job(conn, kind, payload, project_id=pid, user_id=uid)
    state = SimpleNamespace(kind=kind, uid=uid, sid=sid, pid=pid, candidates=candidates, job=job,
        storage=MemoryStorage(), factory=SessionFactory(tmp_path), calls=[], resolutions=[],
        blocked={1}, always_block=False, expired=False, bad_media=False)

    def resolve(url, *, kind, session):
        assert kind == 'video' and not session.source_closed
        media = object()
        state.resolutions.append((session, media))
        return media

    def download(url, start, end, dest, *, session, media):
        assert session.source_closed and (session, media) == state.resolutions[-1]
        index = int(float(start)//10)
        state.calls.append((index, session.attempt, str(session.profile)))
        if index in state.blocked and (state.always_block or session.attempt == 1):
            if state.expired:
                raise JobError('INTERNAL', reason='SESSION_EXPIRED')
            raise JobError('SOURCE_BLOCKED', reason='SOURCE_HTTP', http_status=403)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(b'video:'+str(start).encode())
        return dest

    def verify(path, *, kind, expected_duration=None, session=None):
        assert path.is_file() and path.stat().st_size > 0
        assert session is None or session.source_closed
        if state.bad_media:
            raise JobError('INTERNAL', 'Invalid media.', reason='MEDIA_INVALID')

    def extract(src, dest, **kwargs):
        assert all(s.source_closed for s in state.factory.sessions)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(b'image:'+src.read_bytes())
        return dest

    def crop(src, dest, focus, **kwargs):
        assert all(s.source_closed for s in state.factory.sessions)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(b'cropped:'+src.read_bytes())
        return dest

    state.options = {'storage': state.storage, 'session_factory': state.factory,
        'resolve_media': resolve, 'download': download, 'verify': verify,
        'limits': SessionLimits(root=tmp_path/'sessions', disk_path=__import__('pathlib').Path('/work'), min_memory_bytes=0),
        'workdir': tmp_path}
    if kind == 'prepare_thumbnails':
        state.options['extract'] = extract
    if kind == 'render_previews':
        state.options.update(extract_frames=lambda *args, **kwargs: [], compute_focus=lambda frames: .5, crop=crop)
    return state


def run(conn, batch):
    HANDLERS[batch.kind](conn, batch.job, **batch.options)


def settle_and_reclaim(conn, batch, error):
    job = batch.job
    decision = fail_job(conn, job.id, error.code, 'sanitized failure', error.terminal,
        worker_id=job.worker_id, attempt=job.attempts, reason=error.reason, http_status=error.http_status)
    if decision.status == 'queued':
        conn.execute('update jobs set run_after=now() where id=%s', (job.id,))
        conn.commit()
        batch.job = claim_job(conn, job.worker_id, (job.type,))
    return decision


def outputs(conn, batch):
    if batch.kind == 'fetch_segments':
        return [(str(row[0]), 'ready') for row in conn.execute(
            'select r2_key from media_segments where source_id=%s order by start_sec', (batch.sid,)).fetchall()]
    field = 'thumbnail' if batch.kind == 'prepare_thumbnails' else 'preview'
    return conn.execute(f'select {field}_r2_key,{field}_status from clip_candidates where project_id=%s order by start_sec', (batch.pid,)).fetchall()


def test_partial_batch_retry_preserves_completed_output(conn, batch):
    with pytest.raises(JobError) as failure:
        run(conn, batch)
    original = [row for row in outputs(conn, batch) if row[1] == 'ready']
    assert len(original) == 1
    settle_and_reclaim(conn, batch, failure.value)
    run(conn, batch)
    ready = [row for row in outputs(conn, batch) if row[1] == 'ready']
    assert len(ready) == 2 and original[0] in ready
    assert [item[0] for item in batch.calls].count(0) == 1
    assert [item[0] for item in batch.calls].count(1) == 2
    assert len(batch.resolutions) == 2
    assert len({str(s.profile) for s in batch.factory.sessions}) == 2
    assert conn.execute('select status from jobs where id=%s', (batch.job.id,)).fetchone() == ('done',)


def test_persistent_media_block_never_reports_ready(conn, batch, monkeypatch):
    monkeypatch.setenv('GUEST_FALLBACK_ON_SOURCE_BLOCKED', 'true')
    batch.blocked, batch.always_block = {0, 1}, True
    for attempt in range(1, 4):
        assert batch.job.attempts == attempt
        with pytest.raises(JobError) as failure:
            run(conn, batch)
        decision = settle_and_reclaim(conn, batch, failure.value)
    assert decision.status == 'dead'
    assert not [row for row in outputs(conn, batch) if row[1] == 'ready']
    assert not batch.storage.objects
    assert len(batch.factory.sessions) == 3


def test_all_cached_outputs_open_no_browser(conn, batch):
    batch.blocked = set()
    run(conn, batch)
    before = outputs(conn, batch)
    batch.job = claimed_job(conn, batch.kind, batch.job.payload, project_id=batch.pid, user_id=batch.uid)
    run(conn, batch)
    assert outputs(conn, batch) == before
    assert len(batch.factory.sessions) == len(batch.resolutions) == 1
    assert len(batch.calls) == 2


def test_stale_worker_after_upload_cannot_publish(conn, batch):
    original = batch.storage.put_file

    def reclaim(key, path, content_type):
        original(key, path, content_type)
        conn.execute("update jobs set locked_by='replacement',attempts=2 where id=%s", (batch.job.id,))
        conn.commit()

    batch.storage.put_file = reclaim
    batch.blocked = set()
    with pytest.raises(StaleAttempt):
        run(conn, batch)
    conn.rollback()
    assert not [row for row in outputs(conn, batch) if row[1] == 'ready']


def test_invalid_range_opens_no_browser(conn, batch):
    if batch.kind == 'fetch_segments':
        payload = {**batch.job.payload, 'ranges': [{'start_sec': 0, 'end_sec': 999}]}
        conn.execute('update jobs set payload=%s::jsonb where id=%s', (json.dumps(payload), batch.job.id))
        batch.job = replace(batch.job, payload=payload)
    else:
        conn.execute('update clip_candidates set end_sec=999 where id=%s', (batch.candidates[1],))
    conn.commit()
    with pytest.raises(JobError) as failure:
        run(conn, batch)
    assert failure.value.terminal
    assert not batch.factory.sessions and not batch.calls


def test_batch_capacity_checked_before_browser(conn, batch):
    batch.options['limits'] = replace(batch.options['limits'], staging_bytes=1024)
    with pytest.raises(JobError) as failure:
        run(conn, batch)
    assert failure.value.code == 'RESOURCE_LIMIT'
    assert not batch.factory.sessions


def test_invalid_media_is_not_published(conn, batch):
    batch.blocked, batch.bad_media = set(), True
    with pytest.raises(JobError):
        run(conn, batch)
    assert not [row for row in outputs(conn, batch) if row[1] == 'ready']
    assert not batch.storage.objects


def test_expired_transfer_retries_with_new_resolution(conn, batch):
    batch.expired = True
    with pytest.raises(JobError) as failure:
        run(conn, batch)
    settle_and_reclaim(conn, batch, failure.value)
    run(conn, batch)
    assert len(batch.resolutions) == 2
    assert batch.resolutions[0][1] is not batch.resolutions[1][1]
    assert len([row for row in outputs(conn, batch) if row[1] == 'ready']) == 2


def test_later_batch_never_reuses_ingest_session(conn, batch):
    ingest = claimed_job(conn, 'ingest', {'source_id': batch.sid, 'project_id': batch.pid},
        project_id=batch.pid, user_id=batch.uid)
    with batch.factory(conn, ingest, 'https://youtu.be/srREmJr8BwI') as original:
        original.close_source()
    finish_pipeline_job(conn, ingest)
    conn.execute('update jobs set locked_by=%s where id=%s', (ingest.worker_id, batch.job.id))
    conn.commit()
    batch.job = replace(batch.job, worker_id=ingest.worker_id)
    batch.blocked = set()
    run(conn, batch)
    later = batch.factory.sessions[-1]
    assert later.profile != original.profile
    assert original.egress_fingerprint in later.exclusions
    assert batch.resolutions[0][0] is later
