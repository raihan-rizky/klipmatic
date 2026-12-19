"""Fenced, resumable thumbnail/preview publication for a clipper project."""
import logging

from app.errors import JobError
from app.ffmpeg import sha256_file
from app.job_execution import lock_project_attempt, start_pipeline_job
from app.media_batch import MediaItem, batch_limits, run_media_batch, validate_range
from app.observability import emit
from app.pipeline_queue import finish_pipeline_job
from app.storage import storage_from_env

log = logging.getLogger(__name__)


def handle_candidate_batch(conn, job, *, kind, storage, workdir, limits, session_factory,
                           resolve_media, download, verify, process, select_range, preview_process=None):
    if kind not in {'thumbnail', 'preview'}:
        raise ValueError('Unknown candidate media kind')
    source_id = job.payload.get('source_id')
    if not start_pipeline_job(conn, job, source_id=source_id):
        return
    storage = storage or storage_from_env()
    source_id, url, duration = conn.execute('''select s.id,s.url_original,s.duration_sec
        from projects p join sources s on s.id=p.source_id where p.id=%s''', (job.project_id,)).fetchone()
    source_id = str(source_id)
    rows = conn.execute('''select id,start_sec,end_sec,thumbnail_status,thumbnail_r2_key,preview_status,preview_r2_key
        from clip_candidates where project_id=%s order by score desc,start_sec asc,id limit 10''',
        (job.project_id,)).fetchall()
    conn.commit()
    ranges = {str(row[0]): validate_range(row[1], row[2], duration) for row in rows}
    processors = {kind: process}
    if preview_process is not None:
        processors['preview'] = preview_process
    pending = {}
    items = []
    for cid, _, _, thumb_status, thumb_key, preview_status, preview_key in rows:
        cid = str(cid)
        outputs = {'thumbnail': (thumb_status, thumb_key), 'preview': (preview_status, preview_key)}
        missing = [name for name in processors if outputs[name][0] != 'ready'
                   or not outputs[name][1] or not storage.exists(outputs[name][1])]
        if missing:
            pending[cid] = missing
            start, end = select_range(*ranges[cid])
            items.append(MediaItem(cid, start, end))
    try:
        lock_project_attempt(conn, job, source_id=source_id)
        for item in items:
            for name in pending[item.key]:
                conn.execute(f'update clip_candidates set {name}_status=%s where id=%s and project_id=%s',
                    ('rendering' if name == 'preview' else 'pending', item.key, job.project_id))
        conn.commit()

        def failed(item, error, original):
            try:
                lock_project_attempt(conn, job, source_id=source_id)
                changed = []
                for name in pending[item.key]:
                    row = conn.execute(f'''update clip_candidates set {name}_status='failed'
                        where id=%s and project_id=%s and {name}_status<>'ready' returning id''',
                        (item.key, job.project_id)).fetchone()
                    if row:
                        changed.append(name)
                conn.commit()
                for name in changed:
                    emit(log, f'{name}.failed', level=logging.ERROR, candidate_id=item.key,
                        error_code=error.code, reason=error.reason, error_class=type(original).__name__,
                        exception=original)
            except BaseException:
                conn.rollback()
                raise

        def publish(item, output, session):
            digest = sha256_file(output.path)
            name = 'thumbnail' if output.kind == 'image' else 'preview'
            if name == 'thumbnail':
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
            changed = conn.execute(f'''update clip_candidates set {name}_status='ready',{name}_r2_key=%s
                where id=%s and project_id=%s and start_sec=%s and end_sec=%s returning id''',
                (key, item.key, job.project_id, start, end)).fetchone()
            if not changed:
                raise JobError('INTERNAL', 'The candidate changed during processing.', True, reason='STATE_CHANGED')
            conn.commit()
            if name == 'preview' and pending[item.key] == ['thumbnail', 'preview']:
                emit(log, 'source.candidate.range_reused', phase='previews', candidate_id=item.key)

        def process_missing(item, path, session):
            for name in pending[item.key]:
                yield processors[name](item, path, session)

        run_media_batch(conn, job, url, items, limits=limits or batch_limits(workdir),
            session_factory=session_factory, resolve_media=resolve_media, download=download,
            verify=verify, process=process_missing, publish=publish, failed=failed)
        lock_project_attempt(conn, job, source_id=source_id)
        finish_pipeline_job(conn, job, next_type='render_previews' if kind == 'thumbnail' else None,
            next_payload={'source_id': source_id, 'project_id': job.project_id})
    except BaseException:
        conn.rollback()
        raise
