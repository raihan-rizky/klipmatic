"""Fenced, resumable thumbnail/preview publication for a clipper project."""
import logging

from app.errors import JobError
from app.ffmpeg import sha256_file
from app.job_execution import lock_project_attempt, start_pipeline_job
from app.media_batch import MediaItem, MediaOutput, batch_limits, run_media_batch, validate_range
from app.observability import emit
from app.pipeline_queue import finish_pipeline_job
from app.storage import storage_from_env

log = logging.getLogger(__name__)


def thumbnail_time(start: float, end: float) -> float:
    return start + min(2.0, (end-start)*.20)


def render_thumbnail(item, path, session, *, extract, full_range):
    output = path.parent/'thumbnail.webp'
    if full_range:
        extract(path, output, at_sec=thumbnail_time(item.start, item.end)-item.start, session=session)
    else:
        extract(path, output, session=session)
    return MediaOutput(output, 'image')


def handle_candidate_batch(conn, job, *, storage, workdir, limits, session_factory,
                           resolve_media, download, verify, processors, select_range):
    if not processors or not processors.keys() <= {'thumbnail', 'preview'}:
        raise ValueError('Unknown candidate media kind')
    source_id = job.payload.get('source_id')
    if not start_pipeline_job(conn, job, source_id=source_id):
        return
    storage = storage or storage_from_env()
    source_id, url, duration = conn.execute('''select s.id,s.url_original,s.duration_sec
        from projects p join sources s on s.id=p.source_id where p.id=%s''', (job.project_id,)).fetchone()
    source_id = str(source_id)
    candidate_id = job.payload['candidate_id'] if job.type == 'render_candidate_preview' else None
    # Read the warmup owner and the published keys in one snapshot. A concurrent
    # warmup owns both outputs until its ready keys are visible or it fails.
    on_demand = job.type == 'prepare_thumbnails' and job.payload.get('preview_strategy') == 'on_demand'
    rows = conn.execute('''with ranked as (
            select id,project_id,start_sec,end_sec,score,thumbnail_status,thumbnail_r2_key,preview_status,preview_r2_key
            from clip_candidates where project_id=%s and (%s::uuid is null or id=%s)
            order by score desc,start_sec,id limit 10
        )
        select id,start_sec,end_sec,thumbnail_status,thumbnail_r2_key,preview_status,preview_r2_key
        from ranked c where not %s or not exists (
            select 1 from jobs j where j.project_id=c.project_id and j.type='render_candidate_preview'
              and j.status in ('queued','running') and j.payload->>'candidate_id'=c.id::text
              and j.payload->>'reuse_candidate_range'='true'
        ) order by score desc,start_sec,id''', (job.project_id, candidate_id, candidate_id, on_demand)).fetchall()
    conn.commit()
    ranges = {str(row[0]): validate_range(row[1], row[2], duration) for row in rows}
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
        legacy_preview_batch = job.type == 'prepare_thumbnails' and not on_demand
        finish_pipeline_job(conn, job, next_type='render_previews' if legacy_preview_batch else None,
            next_payload={'source_id': source_id, 'project_id': job.project_id})
    except BaseException:
        conn.rollback()
        raise
