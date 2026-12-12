from __future__ import annotations

import tempfile
from collections.abc import Callable
from contextlib import nullcontext
from pathlib import Path

import psycopg

from app.errors import JobError
from app.job_execution import (
    lock_project_attempt,
    pipeline_progress,
    start_pipeline_job,
)
from app.pipeline_queue import finish_pipeline_job
from app.providers.transcription import TranscriptResult, cache_model
from app.providers.transcription import transcribe as _transcribe
from app.queue import Job
from app.storage import Storage, storage_from_env
from app.transcripts import store_transcript, upload_transcript


def handle_transcribe(
    conn: psycopg.Connection, job: Job, *, storage: Storage | None = None,
    transcribe_fn: Callable[..., TranscriptResult] = _transcribe, workdir: Path | None = None,
) -> None:
    source_id = str(job.payload['source_id'])
    if not start_pipeline_job(conn, job, source_id=source_id):
        return
    storage = storage or storage_from_env()
    row = conn.execute('select status,audio_r2_key,duration_sec from sources where id=%s', (source_id,)).fetchone()
    if not row or row[0] != 'ready':
        raise JobError('INTERNAL', 'Source is not ready for transcription.', terminal=True)
    _, audio_key, duration_sec = row
    existing = conn.execute('select r2_key from transcripts where source_id=%s and model=%s',
        (source_id, cache_model())).fetchone()
    conn.commit()
    if existing and storage.exists(existing[0]):
        lock_project_attempt(conn, job, source_id=source_id)
        finish_pipeline_job(conn, job, next_type='analyze', next_payload=job.payload)
        return
    if not audio_key or not storage.exists(audio_key):
        raise JobError('INTERNAL', 'Source has neither a valid transcript nor audio.', terminal=True)

    pipeline_progress(conn, job, 10, phase='transcribing')
    with (nullcontext(workdir) if workdir else tempfile.TemporaryDirectory(prefix='cc-transcribe-')) as directory:
        audio = Path(directory)/'audio.opus'
        storage.download_to(audio_key, audio)
        pipeline_progress(conn, job, 30)
        result = transcribe_fn(audio, duration_sec or 0)
        pipeline_progress(conn, job, 85)
        key = upload_transcript(storage, source_id, result)
    try:
        lock_project_attempt(conn, job, source_id=source_id)
        store_transcript(conn, storage, source_id, result, uploaded_key=key, commit=False)
        finish_pipeline_job(conn, job, next_type='analyze', next_payload=job.payload)
    except BaseException:
        conn.rollback()
        raise
