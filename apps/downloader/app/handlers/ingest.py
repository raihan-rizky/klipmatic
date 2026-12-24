from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import psycopg

from app.errors import JobDeferred, JobError
from app.ffmpeg import extract_audio as _extract_audio
from app.ffmpeg import sha256_file
from app.job_execution import (
    lock_project_attempt,
    pipeline_progress,
    remaining_source_leases,
    start_pipeline_job,
)
from app.pipeline_queue import finish_pipeline_job
from app.providers.transcription import cache_model
from app.providers.youtube_captions import caption_first_enabled
from app.providers.youtube_captions import (
    fetch_youtube_caption as _fetch_youtube_caption,
)
from app.providers.youtube_transcript_api import (
    fetch_youtube_transcript as _fetch_youtube_transcript,
)
from app.queue import Job
from app.source_session import job_source_session
from app.source_urls import source_access_url
from app.storage import Storage, storage_from_env
from app.transcripts import (
    store_transcript,
    upload_transcript,
    valid_saved_transcript,
    valid_transcript,
)
from app.ytdlp import download_audio as _download_audio
from app.ytdlp import probe_with_fallback as _probe
from app.ytdlp import resolve_media as _resolve_media


def _find_reusable_source(conn, kind, external_id, user_id, storage):
    rows = conn.execute('''select s.id,s.audio_r2_key,t.r2_key,s.duration_sec from sources s
        left join transcripts t on t.source_id=s.id and t.model=%s
        where s.kind=%s and s.external_id=%s and s.status='ready' and not s.is_fixture and s.duration_sec>0
          and (s.is_public or s.owner_user_id=%s) order by s.is_public desc,s.id''',
        (cache_model(), kind, external_id, user_id)).fetchall()
    conn.commit()
    for sid, audio, transcript, duration in rows:
        if (audio and storage.exists(audio)) or (transcript and valid_saved_transcript(storage, transcript, duration)):
            return str(sid)
    return None


def _finish_cached(conn, job, source_id, reusable):
    try:
        lock_project_attempt(conn, job, source_id=source_id)
        row = conn.execute("""select id from sources where id=%s and status='ready'
            and not is_fixture and duration_sec>0 and (is_public or owner_user_id=%s) for share""",
            (reusable, job.user_id)).fetchone()
        if not row:
            raise JobError('INTERNAL', 'Cached source changed.', reason='STATE_UNAVAILABLE')
        if reusable != source_id:
            conn.execute('update projects set source_id=%s,updated_at=now() where id=%s', (reusable, job.project_id))
            conn.execute('''delete from sources where id=%s and not exists
                (select 1 from projects where source_id=%s)''', (source_id, source_id))
        finish_pipeline_job(conn, job, next_type='transcribe',
            next_payload={'source_id': reusable, 'project_id': job.project_id})
    except BaseException:
        conn.rollback()
        raise


def _fallback(call, *args, **kwargs):
    try:
        return call(*args, **kwargs)
    except JobError as error:
        if (error.blocks_source_fallback
                or (error.code != 'SOURCE_BLOCKED' and error.reason not in
                    {'EXTRACTOR', 'SOURCE_HTTP', 'SOURCE_NETWORK', 'SOURCE_TIMEOUT'})):
            raise
        return None


def _schedule_caption_recovery(conn, job: Job, source_id: str, error: JobError) -> bool:
    lock_project_attempt(conn, job, source_id=source_id)
    if remaining_source_leases(conn, job) < 1:
        return False
    row = conn.execute('''insert into download_session_state(job_id,worker_id,caption_recovery_attempt)
        values (%s,%s,%s) on conflict(job_id) do update
        set caption_recovery_attempt=excluded.caption_recovery_attempt,updated_at=clock_timestamp()
        where download_session_state.caption_recovery_attempt is null returning job_id''',
        (job.id, job.worker_id, job.attempts + 1)).fetchone()
    if row is None:
        return False
    conn.execute('''update jobs set status='queued',locked_at=null,locked_by=null,worker_deadline_at=null,
        worker_resource_key=null,worker_queue_ready_at=null,queue_checkpoint=0,error_code=null,error_msg=null,
        run_after=greatest(clock_timestamp()+interval '5 minutes',%s::timestamptz), updated_at=clock_timestamp(),
        execution_meta=jsonb_build_object('phase','retry_wait','reason','CAPTION_RATE_LIMIT',
            'http_status',429,'updated_at',clock_timestamp()) where id=%s''', (error.retry_after, job.id))
    conn.commit()
    return True


def handle_ingest(
    conn: psycopg.Connection, job: Job, *, storage: Storage | None = None,
    probe: Callable = _probe, download_audio: Callable = _download_audio,
    extract_audio: Callable = _extract_audio, caption_fn: Callable = _fetch_youtube_caption,
    transcript_fallback_fn: Callable = _fetch_youtube_transcript,
    session_factory: Callable = job_source_session, resolve_media: Callable = _resolve_media,
    workdir: Path | None = None,
) -> None:
    # workdir remains a compatible injection point; attempt staging is always
    # owned by the session factory so its resource and cleanup limits apply.
    source_id = str(job.payload['source_id'])
    if not start_pipeline_job(conn, job, source_id=source_id):
        return
    storage = storage or storage_from_env()
    kind, external_id, url, recovery_attempt = conn.execute('''select s.kind,s.external_id,s.url_original,
        d.caption_recovery_attempt from sources s left join download_session_state d on d.job_id=%s where s.id=%s''',
        (job.id, source_id)).fetchone()
    conn.commit()
    reusable = _find_reusable_source(conn, kind, external_id, job.user_id, storage)
    if reusable:
        _finish_cached(conn, job, source_id, reusable)
        return

    caption_error = None
    try:
        if recovery_attempt is not None and recovery_attempt != job.attempts:
            raise JobError('SOURCE_BLOCKED', 'Caption audio recovery was exhausted.', True, reason='RATE_LIMIT')
        recovery_reason = 'CAPTION_AUDIO_RECOVERY' if recovery_attempt is not None else None
        transcript = transcript_key = audio_key = digest = None
        url = source_access_url(url)
        with session_factory(conn, job, url) as session:
            # Keep the validated video URL for later preview and segment jobs.
            resolved_url = getattr(session, 'resolved_url', None)
            if resolved_url:
                url = resolved_url
            pipeline_progress(conn, job, 5, phase='resolving', reason=recovery_reason)
            meta = probe(url, session=session)
            if meta.is_fixture or meta.duration_sec <= 0:
                raise JobError('INTERNAL', 'Source metadata is invalid.', True, reason='EXTRACTOR')
            if kind == 'youtube' and recovery_attempt is None:
                pipeline_progress(conn, job, 15, phase='captions')
                try:
                    if caption_first_enabled():
                        transcript = _fallback(caption_fn, url, meta.duration_sec, session.staging_dir, session=session)
                    if not valid_transcript(transcript, meta.duration_sec):
                        transcript = _fallback(transcript_fallback_fn, url, meta.duration_sec, session=session)
                except JobError as error:
                    if error.http_status == 429 and not error.terminal:
                        caption_error = error
                    raise
                if not valid_transcript(transcript, meta.duration_sec):
                    transcript = None

            if transcript is not None:
                session.close_source()
                pipeline_progress(conn, job, 85)
                transcript_key = upload_transcript(storage, source_id, transcript)
            else:
                media = resolve_media(url, kind='audio', session=session)
                session.close_source()
                pipeline_progress(conn, job, 20, phase='downloading', reason=recovery_reason)
                previous = -1

                def progress(percent):
                    nonlocal previous
                    value = 20+percent*55//100
                    if value != previous:
                        pipeline_progress(conn, job, value)
                        previous = value

                raw, opus = session.staging_dir/'audio.raw', session.staging_dir/'audio.opus'
                download_audio(url, raw, progress, session=session, media=media)
                session.check_active()
                extract_audio(raw, opus, session=session)
                if not opus.is_file() or opus.stat().st_size == 0:
                    raise JobError('INTERNAL', 'Audio conversion produced no media.', reason='EXTRACTOR')
                digest = sha256_file(opus)
                audio_key = f'audio/{digest}.opus'
                pipeline_progress(conn, job, 85)
                if not storage.exists(audio_key):
                    storage.put_file(audio_key, opus, 'audio/ogg')
                session.check_active()

        # Network and session cleanup are complete before taking result locks.
        lock_project_attempt(conn, job, source_id=source_id)
        conn.execute('select pg_advisory_xact_lock(hashtextextended(%s,0))', (kind+':'+external_id,))
        conn.execute("""update sources set title=%s,channel=%s,duration_sec=%s,thumbnail_url=%s,
            provider=%s,is_fixture=false,audio_r2_key=%s,audio_sha256=%s,
            url_original=coalesce(%s,url_original),status='ready',error_code=null,updated_at=now() where id=%s""",
            (meta.title, meta.channel, meta.duration_sec, meta.thumbnail_url, meta.provider, audio_key, digest,
             resolved_url, source_id))
        if transcript is not None:
            store_transcript(conn, storage, source_id, transcript, uploaded_key=transcript_key, commit=False)
        if meta.availability == 'public' and kind != 'other' and not external_id.startswith('short:'):
            # A concurrent public source may have won promotion. Keep our valid
            # private result rather than repointing to an unchecked cache object.
            conn.execute('''update sources set is_public=true,owner_user_id=null where id=%s
                and not exists (select 1 from sources where kind=%s and external_id=%s and is_public and id<>%s)''',
                (source_id, kind, external_id, source_id))
        else:
            conn.execute('update sources set is_public=false,owner_user_id=%s where id=%s', (job.user_id, source_id))
        finish_pipeline_job(conn, job, next_type='transcribe', next_payload=job.payload)
    except JobError as error:
        conn.rollback()
        if error.waits_for_capacity:
            raise
        try:
            deferred = error is caption_error and _schedule_caption_recovery(conn, job, source_id, error)
            if not deferred:
                if error is caption_error or recovery_attempt is not None:
                    error.terminal = True
                lock_project_attempt(conn, job, source_id=source_id)
                conn.execute("update sources set status='failed',error_code=%s,updated_at=now() where id=%s", (error.code, source_id))
                conn.commit()
        except BaseException:
            conn.rollback()
            raise
        if deferred:
            raise JobDeferred() from None
        raise
    except BaseException:
        conn.rollback()
        raise
