"""Fenced, resumable thumbnail/preview publication for a clipper project."""
import logging
import tempfile
from pathlib import Path

from psycopg.types.json import Jsonb

from app.candidate_ranking import apply_media_evidence
from app.errors import JobError, StaleAttempt
from app.ffmpeg import sha256_file
from app.job_execution import lock_project_attempt, start_pipeline_job
from app.media_batch import (
    MediaItem,
    batch_limits,
    run_media_batch,
    safe_media_error,
    validate_range,
)
from app.observability import emit
from app.pipeline_queue import finish_pipeline_job
from app.segment_cache import (
    claim_segment_ranges,
    lookup_segment,
    publish_segment,
    segment_range,
)
from app.session_resources import ensure_capacity, resource_error
from app.storage import storage_from_env

log = logging.getLogger(__name__)


def handle_candidate_batch(conn, job, *, kind, storage, workdir, limits, session_factory,
                           resolve_media, download, verify, process, select_range, inspect=None):
    if kind not in {'thumbnail', 'preview'}:
        raise ValueError('Unknown candidate media kind')
    source_id = job.payload.get('source_id')
    if not start_pipeline_job(conn, job, source_id=source_id):
        return
    storage = storage or storage_from_env()
    limits = limits or batch_limits(workdir)
    source_id, url, duration = conn.execute('''select s.id,s.url_original,s.duration_sec
        from projects p join sources s on s.id=p.source_id where p.id=%s''', (job.project_id,)).fetchone()
    source_id = str(source_id)
    candidate_id = job.payload['candidate_id'] if job.type == 'render_candidate_preview' else None
    if candidate_id is None:
        rows = conn.execute(f'''select id,start_sec,end_sec,{kind}_status,{kind}_r2_key
            from clip_candidates where project_id=%s order by score desc,start_sec,id limit 10''',
            (job.project_id,)).fetchall()
    else:
        rows = conn.execute('''select id,start_sec,end_sec,preview_status,preview_r2_key
            from clip_candidates where project_id=%s and id=%s''',
            (job.project_id, candidate_id)).fetchall()
    conn.commit()
    ranges = {str(row[0]): validate_range(row[1], row[2], duration) for row in rows}
    items = []
    for cid, _, _, status, key in rows:
        if status == 'ready' and key and storage.exists(key):
            continue
        start, end = select_range(*ranges[str(cid)])
        items.append(MediaItem(str(cid), start, end))
    try:
        lock_project_attempt(conn, job, source_id=source_id)
        for item in items:
            conn.execute(f'update clip_candidates set {kind}_status=%s where id=%s and project_id=%s',
                ('rendering' if kind == 'preview' else 'pending', item.key, job.project_id))
        conn.commit()

        def failed(item, error, original):
            try:
                lock_project_attempt(conn, job, source_id=source_id)
                changed = conn.execute(f'''update clip_candidates set {kind}_status='failed'
                    where id=%s and project_id=%s and {kind}_status<>'ready' returning id''',
                    (item.key, job.project_id)).fetchone()
                conn.commit()
                if changed:
                    emit(log, f'{kind}.failed', level=logging.ERROR, candidate_id=item.key,
                        error_code=error.code, reason=error.reason, error_class=type(original).__name__,
                        exception=original)
            except BaseException:
                conn.rollback()
                raise

        def publish(item, output, session):
            digest = sha256_file(output.path)
            if kind == 'thumbnail':
                # Re-analysis deletes replaced thumbnails by key. A frame can
                # be identical across projects, so scope it to its candidate.
                key = f'candidate-thumbnails/{item.key}/{digest}.webp'
                content_type = 'image/webp'
            else:
                key = f'previews/{digest}.mp4'
                content_type = 'video/mp4'
            storage.put_file(key, output.path, content_type)
            lock_project_attempt(conn, job, source_id=source_id)
            start, end = ranges[item.key]
            changed = conn.execute(f'''update clip_candidates set {kind}_status='ready',{kind}_r2_key=%s
                where id=%s and project_id=%s and start_sec=%s and end_sec=%s returning id''',
                (key, item.key, job.project_id, start, end)).fetchone()
            if not changed:
                raise JobError('INTERNAL', 'The candidate changed during processing.', True, reason='STATE_CHANGED')
            conn.commit()

        def run(batch, process_media):
            run_media_batch(conn, job, url, batch, limits=limits,
                session_factory=session_factory, resolve_media=resolve_media, download=download,
                verify=verify, process=process_media, publish=publish, failed=failed)

        if candidate_id is not None and items:
            item = items[0]
            bounds = segment_range(*ranges[item.key], duration)

            def assert_candidate():
                if not conn.execute('''select 1 from clip_candidates
                    where id=%s and project_id=%s and start_sec=%s and end_sec=%s''',
                    (item.key, job.project_id, *bounds)).fetchone():
                    raise JobError('INTERNAL', 'The candidate changed during processing.', True, reason='STATE_CHANGED')

            def analyze_and_render(item, path, session):
                track = None
                if inspect is not None:
                    try:
                        track, evidence = inspect(item, path, session)
                    except StaleAttempt:
                        raise
                    except Exception as error:  # noqa: BLE001 - evidence can fail independently of playback
                        if session:
                            session.check_active()
                        log.warning('Optional candidate analysis unavailable: %s', type(error).__name__)
                    else:
                        lock_project_attempt(conn, job, source_id=source_id)
                        assert_candidate()
                        if track:
                            conn.execute('''update clip_candidates set reframe_path=%s
                                where id=%s and project_id=%s''', (Jsonb(track), item.key, job.project_id))
                        apply_media_evidence(conn, job, item.key, evidence)
                        conn.commit()
                    return process(item, path, session, reframe=track)
                return process(item, path, session)

            with claim_segment_ranges(conn, source_id, [bounds]) as release:
                cached = lookup_segment(conn, storage, source_id, bounds)
                if cached is None:
                    def prepare(item, path, session):
                        publish_segment(conn, job, storage, source_id, bounds, path, validate_owner=assert_candidate)
                        release(bounds)
                        return analyze_and_render(item, path, session)

                    run(items, prepare)
                else:
                    release(bounds)

            if cached is not None:
                ensure_capacity(limits)
                if cached.bytes*2 > limits.staging_bytes:
                    raise resource_error('STAGING_LIMIT')
                with tempfile.TemporaryDirectory(dir=workdir, prefix='clip-preview-') as directory:
                    path = Path(directory)/'segment.mp4'
                    try:
                        storage.download_to(cached.key, path)
                        verify(path, kind='video', expected_duration=item.end-item.start)
                        output = analyze_and_render(item, path, None)
                        verify(output.path, kind=output.kind, expected_duration=output.duration)
                        publish(item, output, None)
                    except StaleAttempt:
                        raise
                    except Exception as error:
                        failed(item, safe_media_error(error), error)
                        raise
        else:
            run(items, process)
        lock_project_attempt(conn, job, source_id=source_id)
        legacy_preview_batch = kind == 'thumbnail' and job.payload.get('preview_strategy') != 'on_demand'
        finish_pipeline_job(conn, job, next_type='render_previews' if legacy_preview_batch else None,
            next_payload={'source_id': source_id, 'project_id': job.project_id})
    except BaseException:
        conn.rollback()
        raise
