from __future__ import annotations

import tempfile
from collections.abc import Callable
from contextlib import nullcontext
from datetime import UTC, datetime, timedelta
from pathlib import Path

import psycopg

from app.errors import JobDeferred, JobError
from app.ffmpeg import sha256_file
from app.job_execution import (
    lock_project_attempt,
    park_pipeline_job,
    pipeline_progress,
    start_pipeline_job,
)
from app.pipeline_queue import finish_pipeline_job
from app.providers.transcription import (
    LocalWhisperBusy,
    TranscriptResult,
    cache_model,
    valid_word_timing,
)
from app.providers.transcription import transcribe as _transcribe
from app.queue import Job
from app.storage import Storage, storage_from_env
from app.transcription_checkpoints import delete_source_checkpoints
from app.transcripts import store_transcript, upload_transcript, valid_saved_transcript


def handle_transcribe(
    conn: psycopg.Connection, job: Job, *, storage: Storage | None = None,
    transcribe_fn: Callable[..., TranscriptResult] = _transcribe, workdir: Path | None = None,
) -> None:
    source_id = str(job.payload['source_id'])
    if not start_pipeline_job(conn, job, source_id=source_id):
        return
    storage = storage or storage_from_env()
    row = conn.execute('select status,audio_r2_key,duration_sec,audio_sha256 from sources where id=%s',
                       (source_id,)).fetchone()
    if not row or row[0] != 'ready':
        raise JobError('INTERNAL', 'Source is not ready for transcription.', terminal=True)
    _, audio_key, duration_sec, audio_digest = row
    duration_sec = duration_sec or 0
    existing = conn.execute('select r2_key from transcripts where source_id=%s and model=%s',
        (source_id, cache_model())).fetchone()
    conn.commit()
    if existing and valid_saved_transcript(storage, existing[0], duration_sec):
        lock_project_attempt(conn, job, source_id=source_id)
        delete_source_checkpoints(conn, job.project_id, source_id)
        finish_pipeline_job(conn, job, next_type='analyze', next_payload=job.payload)
        return
    if not audio_key or not storage.exists(audio_key):
        raise JobError('TRANSCRIBE_FAILED', 'Source has neither a valid transcript nor audio.', terminal=True)

    pipeline_progress(conn, job, 10, phase='transcribing')
    with (nullcontext(workdir) if workdir else tempfile.TemporaryDirectory(prefix='cc-transcribe-')) as directory:
        audio = Path(directory)/'audio.opus'
        storage.download_to(audio_key, audio)
        if not audio.is_file() or not audio.stat().st_size or (audio_digest and sha256_file(audio) != audio_digest):
            raise JobError('TRANSCRIBE_FAILED', 'Stored audio failed validation.')
        pipeline_progress(conn, job, 30)
        try:
            if transcribe_fn is _transcribe:
                result = transcribe_fn(audio, duration_sec, conn=conn, job=job, verified_audio_digest=audio_digest)
            else:
                result = transcribe_fn(audio, duration_sec)
        except LocalWhisperBusy:
            park_pipeline_job(conn, job, reason='LOCAL_CAPACITY', retry_at=datetime.now(UTC)+timedelta(seconds=3))
            raise JobDeferred() from None
        if not valid_word_timing(result.words, duration_sec):
            raise JobError('TRANSCRIBE_FAILED', 'Transcription produced no usable timed words.')
        pipeline_progress(conn, job, 85)
        key = upload_transcript(storage, source_id, result)
    try:
        lock_project_attempt(conn, job, source_id=source_id)
        current = conn.execute('''select status, audio_r2_key, audio_sha256, duration_sec from sources
            where id=%s for share''', (source_id,)).fetchone()
        if current != ('ready', audio_key, audio_digest, duration_sec):
            raise JobError('TRANSCRIBE_FAILED', 'Source audio changed during transcription.')
        store_transcript(conn, storage, source_id, result, uploaded_key=key, commit=False)
        delete_source_checkpoints(conn, job.project_id, source_id)
        finish_pipeline_job(conn, job, next_type='analyze', next_payload=job.payload)
    except BaseException:
        conn.rollback()
        raise
