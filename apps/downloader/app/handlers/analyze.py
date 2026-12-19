from __future__ import annotations

import hashlib
import json
import logging
import os
from collections.abc import Callable
from typing import Any

import psycopg

from app.crypto import load_api_key
from app.errors import JobError
from app.job_execution import (
    lock_project_attempt,
    pipeline_progress,
    start_pipeline_job,
)
from app.pipeline_queue import finish_pipeline_job
from app.prompts.highlights_v1 import (
    PROMPT_VERSION,
    Candidate,
    build_prompt,
    parse_candidates,
    slice_transcript,
)
from app.providers.llm import call_llm as _call_llm
from app.providers.llm import nebius_key_from_env, nine_router_key_from_env
from app.providers.transcription import Word
from app.queue import Job
from app.storage import Storage, storage_from_env

log = logging.getLogger(__name__)


def _preview_warmup_count() -> int:
    try:
        configured = int(os.environ.get('PREVIEW_WARMUP_COUNT', '2'))
    except ValueError:
        return 2
    return max(0, min(10, configured))


def compute_input_hash(transcript_id: str, prompt_version: str, model: str) -> str:
    """Kunci cache analisis (spec §7 langkah 3).

    Transkrip, versi prompt, dan model yang sama selalu menghasilkan kunci
    yang sama, sehingga user kedua pada video publik yang sama tidak membayar
    apa pun ke provider LLM miliknya.
    """
    return hashlib.sha256(
        f'{transcript_id}|{prompt_version}|{model}'.encode()
    ).hexdigest()


def _write_candidates(
    conn: psycopg.Connection,
    project_id: str,
    source_id: str,
    llm_run_id: str,
    candidates: list[Candidate],
    words: list[Word],
    job: Job,
    storage: Storage,
) -> None:
    lock_project_attempt(conn, job, source_id=source_id)
    # Job dapat dicoba ulang setelah kegagalan sementara. Tanpa pembersihan
    # ini, percobaan kedua menambahkan satu set kandidat lagi ke proyek yang
    # sama alih-alih menggantikannya.
    # Catatan: preview_r2_key sengaja TIDAK dihapus di sini. Kunci preview
    # bersifat content-addressed sehingga dapat dipakai bersama oleh kandidat
    # identik di proyek lain; menghapusnya saat re-analysis bisa merusak
    # preview proyek lain. Aturan lifecycle 7 hari pada prefix previews/
    # (scripts/r2_lifecycle.py) yang membersihkan objek yatim.
    old_thumbnail_keys = [
        row[0]
        for row in conn.execute(
            "select distinct thumbnail_r2_key from clip_candidates "
            "where project_id = %s and thumbnail_r2_key is not null",
            (project_id,),
        ).fetchall()
    ]
    conn.execute("delete from clip_candidates where project_id = %s", (project_id,))
    for c in candidates:
        conn.execute(
            """
            insert into clip_candidates (project_id, llm_run_id, start_sec, end_sec,
                                         score, title, hook_text, reason, transcript_slice, preview_status)
            values (%s, %s, %s, %s, %s, %s, %s, %s, %s, 'deferred')
            """,
            (
                project_id,
                llm_run_id,
                c.start_sec,
                c.end_sec,
                c.score,
                c.title,
                c.hook_text,
                c.reason,
                slice_transcript(words, c.start_sec, c.end_sec),
            ),
        )
    reuse_range = conn.execute('select kind from sources where id=%s', (source_id,)).fetchone() == ('youtube',)
    conn.execute("""
        insert into jobs (type, payload, project_id, user_id)
        select 'render_candidate_preview',
          jsonb_build_object('candidate_id', id::text, 'source_id', %s::text, 'reuse_candidate_range', %s::boolean),
          project_id, %s::uuid
        from clip_candidates where project_id = %s
        order by score desc, start_sec, id limit %s
        """, (source_id, reuse_range, job.user_id, project_id, _preview_warmup_count()))
    next_payload = {'source_id': source_id, 'project_id': project_id, 'preview_strategy': 'on_demand'}
    if reuse_range:
        next_payload['reuse_candidate_range'] = True
    finish_pipeline_job(conn, job, next_type='prepare_thumbnails', next_payload=next_payload)
    for thumbnail_key in old_thumbnail_keys:
        try:
            storage.delete(thumbnail_key)
        except Exception:
            log.exception("gagal menghapus thumbnail kandidat lama %s", thumbnail_key)


def _candidates_from_output(output: dict[str, Any], duration_sec: int) -> list[Candidate]:
    return parse_candidates(json.dumps(output), duration_sec)


def handle_analyze(
    conn: psycopg.Connection,
    job: Job,
    *,
    storage: Storage | None = None,
    call: Callable[..., str] = _call_llm,
) -> None:
    source_id: str = job.payload["source_id"]
    project_id: str = job.payload["project_id"]
    if not start_pipeline_job(conn, job, source_id=source_id):
        return
    storage = storage or storage_from_env()

    src = conn.execute("select duration_sec from sources where id = %s", (source_id,)).fetchone()
    if src is None:
        raise JobError("INTERNAL", f"source {source_id} tidak ditemukan", terminal=True)
    duration_sec = int(src[0] or 0)

    tr = conn.execute(
        "select id, r2_key from transcripts where source_id = %s limit 1", (source_id,)
    ).fetchone()
    if tr is None:
        raise JobError("INTERNAL", "transkrip belum tersedia", terminal=True)
    transcript_id, transcript_key = str(tr[0]), tr[1]

    pipeline_progress(conn, job, 10, phase='analyzing')
    body = json.loads(storage.get_bytes(transcript_key).decode("utf-8"))
    words = [Word(w["text"], float(w["start"]), float(w["end"])) for w in body["words"]]

    # LLM_* env adalah default operator. Jika kosong, coba BYOK user terlebih
    # dahulu, lalu gunakan 9Router sebagai default terakhir.
    key = nebius_key_from_env()
    if key is None:
        try:
            key = load_api_key(conn, job.user_id or "")
        except JobError as error:
            if error.code != "BYOK_INVALID":
                raise
            key = nine_router_key_from_env()
            if key is None:
                raise
    input_hash = compute_input_hash(transcript_id, PROMPT_VERSION, key.model)

    # Cache lapis LLM (spec §8). Cakupannya mengikuti sumber, sehingga hasil
    # pada sumber publik dapat dipakai bersama tanpa membocorkan sumber privat.
    cached = conn.execute(
        "select id, output from llm_runs where input_hash = %s", (input_hash,)
    ).fetchone()
    if cached:
        pipeline_progress(conn, job, 90)
        _write_candidates(
            conn,
            project_id,
            source_id,
            str(cached[0]),
            _candidates_from_output(cached[1], duration_sec),
            words,
            job,
            storage,
        )
        return

    pipeline_progress(conn, job, 30)
    prompt = build_prompt(words, duration_sec)
    try:
        raw = call(key, prompt)
    except Exception as error:
        router_key = nine_router_key_from_env()
        if router_key is None or router_key.id == key.id:
            raise
        log.warning(
            "clip analysis provider failed; falling back to 9Router GPT-6 Luna (%s)",
            type(error).__name__,
        )
        key = router_key
        input_hash = compute_input_hash(transcript_id, PROMPT_VERSION, key.model)
        cached = conn.execute(
            "select id, output from llm_runs where input_hash = %s", (input_hash,)
        ).fetchone()
        if cached:
            pipeline_progress(conn, job, 90)
            _write_candidates(
                conn,
                project_id,
                source_id,
                str(cached[0]),
                _candidates_from_output(cached[1], duration_sec),
                words,
                job,
                storage,
            )
            return
        raw = call(key, prompt)

    pipeline_progress(conn, job, 70)
    candidates = parse_candidates(raw, duration_sec)  # melempar LLM_BAD_OUTPUT

    output = {
        "candidates": [
            {
                "start_sec": c.start_sec,
                "end_sec": c.end_sec,
                "score": c.score,
                "title": c.title,
                "hook_text": c.hook_text,
                "reason": c.reason,
            }
            for c in candidates
        ]
    }
    lock_project_attempt(conn, job, source_id=source_id)
    run = conn.execute(
        """
        insert into llm_runs (source_id, provider, model, prompt_version, input_hash, output)
        values (%s, %s, %s, %s, %s, %s::jsonb)
        on conflict (input_hash) do update set updated_at = now()
        returning id, output
        """,
        (source_id, key.provider, key.model, PROMPT_VERSION, input_hash, json.dumps(output)),
    ).fetchone()
    _write_candidates(
        conn,
        project_id,
        source_id,
        str(run[0]),
        _candidates_from_output(run[1], duration_sec),
        words,
        job,
        storage,
    )
