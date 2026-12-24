from __future__ import annotations

import hashlib
import json
import logging
from collections.abc import Callable
from dataclasses import asdict
from datetime import datetime, timedelta
from typing import Any, NoReturn

import httpx
import psycopg
from psycopg.types.json import Jsonb

from app.candidate_ranking import MAX_COMPARISON_SIZE, MEDIA_RANKING_VERSION
from app.crypto import ApiKeyRecord, load_api_key
from app.errors import JobDeferred, JobError
from app.job_execution import (
    lock_project_attempt,
    park_pipeline_job,
    pipeline_progress,
    start_pipeline_job,
)
from app.pipeline_queue import finish_pipeline_job
from app.prompts.highlights_v1 import slice_transcript
from app.prompts.highlights_v2 import (
    PROMPT_VERSION,
    SCORING_VERSION,
    Candidate,
    build_prompt,
    parse_candidates,
    transcript_suggestions,
)
from app.providers import analysis_recovery as recovery
from app.providers.llm import (
    MAX_OUTPUT_TOKENS,
    TEMPERATURE,
    nebius_key_from_env,
    nine_router_key_from_env,
)
from app.providers.llm import call_llm as _call_llm
from app.providers.transcription import Word
from app.queue import Job
from app.storage import Storage, storage_from_env

log = logging.getLogger(__name__)
FIRST_WARM_PRIORITY = 5
TRANSCRIPT_FALLBACK_ORIGIN = "transcript_fallback"


def compute_input_hash(transcript_id: str, transcript_key: str, duration_sec: int, prompt_version: str,
                       routes: tuple[ApiKeyRecord, ...], provider_index: int) -> str:
    settings = [(key.provider, key.model, (key.base_url or '').rstrip('/')) for key in routes]
    fields = [transcript_id, transcript_key, duration_sec, prompt_version, SCORING_VERSION,
              MAX_OUTPUT_TOKENS, TEMPERATURE, settings, provider_index]
    return hashlib.sha256(json.dumps(fields, separators=(',', ':')).encode()).hexdigest()


def _write_candidates(
    conn: psycopg.Connection,
    project_id: str,
    source_id: str,
    llm_run_id: str,
    candidates: list[Candidate],
    words: list[Word],
    timing: str,
    job: Job,
    storage: Storage,
    *,
    origin: str | None = None,
) -> None:
    lock_project_attempt(conn, job, source_id=source_id)
    if origin == TRANSCRIPT_FALLBACK_ORIGIN and conn.execute(
        "select 1 from clip_candidates where project_id=%s limit 1", (project_id,)
    ).fetchone():
        finish_pipeline_job(conn, job)
        return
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
    warmup = conn.execute("select (settings->>'warmup')::int from generation_policy").fetchone()
    warm_count = min(len(candidates), warmup[0] if warmup else 0)
    comparison_size = min(warm_count, MAX_COMPARISON_SIZE)
    for index, c in enumerate(candidates):
        transcript: dict = {'timing': timing, 'scoringVersion': SCORING_VERSION}
        if c.start_block and c.end_block:
            transcript.update(startBlockId=c.start_block, endBlockId=c.end_block)
        if c.rubric is not None:
            transcript['rubric'] = c.rubric
        evidence = {'version': MEDIA_RANKING_VERSION, 'transcript': transcript}
        if origin is not None:
            evidence['origin'] = origin
        in_comparison = index < comparison_size
        if in_comparison:
            evidence['warmComparison'] = {'version': MEDIA_RANKING_VERSION, 'size': comparison_size}
        candidate_id = conn.execute(
            """
            insert into clip_candidates (project_id, llm_run_id, start_sec, end_sec,
                                         score, base_score, title, hook_text, reason,
                                         transcript_slice, analysis_evidence, preview_status)
            values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'deferred') returning id
            """,
            (
                project_id,
                llm_run_id,
                c.start_sec,
                c.end_sec,
                c.score,
                c.score,
                c.title,
                c.hook_text,
                c.reason,
                slice_transcript(words, c.start_sec, c.end_sec),
                Jsonb(evidence),
            ),
        ).fetchone()[0]
        if index < warm_count:
            payload = {'candidate_id': str(candidate_id), 'source_id': source_id, 'warm_analysis': in_comparison}
            priority = FIRST_WARM_PRIORITY if index == 0 else 0
            conn.execute("""insert into jobs (type, payload, project_id, user_id, priority)
                values ('render_candidate_preview', %s, %s, %s, %s)""",
                (Jsonb(payload), project_id, job.user_id, priority))
    finish_pipeline_job(conn, job, next_type='prepare_thumbnails',
        next_payload={'source_id': source_id, 'project_id': project_id, 'preview_strategy': 'on_demand'})
    for thumbnail_key in old_thumbnail_keys:
        try:
            storage.delete(thumbnail_key)
        except Exception:
            log.exception("gagal menghapus thumbnail kandidat lama %s", thumbnail_key)


def _candidates_from_output(output: dict[str, Any]) -> list[Candidate]:
    return [Candidate(**candidate) for candidate in output['candidates']]


def handle_analyze(
    conn: psycopg.Connection,
    job: Job,
    *,
    storage: Storage | None = None,
    call: Callable[[ApiKeyRecord, str], str] | None = None,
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

    tr = conn.execute("""select id,r2_key from transcripts where source_id=%s
        order by created_at desc, id desc limit 1""", (source_id,)).fetchone()
    if tr is None:
        raise JobError("INTERNAL", "transkrip belum tersedia", terminal=True)
    transcript_id, transcript_key = str(tr[0]), tr[1]

    pipeline_progress(conn, job, 10, phase='analyzing')
    body = json.loads(storage.get_bytes(transcript_key).decode("utf-8"))
    words = [Word(w["text"], float(w["start"]), float(w["end"])) for w in body["words"]]
    estimated = body.get('timing_precision') == 'estimated' or body.get('provider') == 'youtube_caption'
    timing = 'estimated' if estimated else 'word'

    # LLM_* env adalah default operator. Jika kosong, coba BYOK user terlebih
    # dahulu, lalu gunakan 9Router sebagai default terakhir.
    router_key = nine_router_key_from_env()
    key = nebius_key_from_env()
    if key is None:
        try:
            key = load_api_key(conn, job.user_id or "")
        except JobError as error:
            if error.code != "BYOK_INVALID":
                raise
            if router_key is None:
                raise
            key = router_key
    fallback = router_key if router_key is not None and router_key.id != key.id else None
    routes = (key, fallback) if fallback else (key,)
    hashes = tuple(
        compute_input_hash(transcript_id, transcript_key, duration_sec, PROMPT_VERSION, routes, index)
        for index in range(len(routes))
    )

    def cached(index: int):
        return conn.execute(
            "select id, output from llm_runs where input_hash=%s", (hashes[index],)
        ).fetchone()

    def publish(run):
        output = run[1]
        _write_candidates(conn, project_id, source_id, str(run[0]), _candidates_from_output(output),
                          words, timing, job, storage, origin=output.get("origin"))

    primary = cached(0)
    if primary:
        pipeline_progress(conn, job, 90)
        publish(primary)
        return

    pipeline_progress(conn, job, 30)
    prompt = build_prompt(words, duration_sec)
    route_keys = tuple(_route_key(key) for key in routes)
    scope = _digest((hashes[0], route_keys))
    window = recovery.open_window(conn, job, source_id, scope)
    waits: list[datetime] = []
    setup_error = None
    for index, (key, route_key) in enumerate(zip(routes, route_keys, strict=True)):
        existing = cached(index)
        if existing:
            publish(existing)
            return
        if window.expired or window.calls >= recovery.MAX_CALLS:
            continue
        if route_key in window.ineligible:
            continue
        if window.lease_until is not None:
            waits.append(min(window.lease_until, window.now + timedelta(seconds=recovery.FOLLOWER_POLL_SECONDS)))
            break
        local_key = _digest((window.id, route_key))
        retry_at = recovery.cooldown(conn, route_key, local_key)
        if retry_at is not None:
            window = recovery.begin_wait(conn, job, window)
            waits.append(retry_at)
            continue

        timeout = recovery.reserve_dispatch(conn, job, window)
        if timeout <= 0:
            window = recovery.begin_wait(conn, job, window)
            continue
        try:
            raw = call(key, prompt.text) if call else _call_llm(key, prompt.text, analysis_timeout=timeout)
            candidates = parse_candidates(raw, duration_sec, prompt)
            if not candidates:
                raise JobError("LLM_BAD_OUTPUT", "The provider returned no usable clip suggestions.")
        except (JobError, httpx.TransportError, httpx.InvalidURL, TimeoutError) as error:
            ineligible = isinstance(error, (httpx.InvalidURL, httpx.UnsupportedProtocol)) or (
                isinstance(error, JobError) and error.code == "BYOK_INVALID"
            )
            if ineligible:
                setup_error = error if isinstance(error, JobError) else None
            upstream = not isinstance(error, JobError) or bool(error.http_status or error.retry_after)
            failed_route = route_key if upstream else local_key
            window = recovery.finish_dispatch(
                conn, job, source_id, window.id,
                ineligible_route=route_key if ineligible else None,
                failed_route=None if ineligible else failed_route,
                retry_after=error.retry_after if isinstance(error, JobError) else None,
            ) or recovery.open_window(conn, job, source_id, scope)
            retry_at = recovery.cooldown(conn, route_key, local_key)
            if not ineligible and retry_at is not None:
                waits.append(retry_at)
            continue

        reserved = recovery.finish_dispatch(conn, job, source_id, window.id)
        if reserved is None:
            window = recovery.open_window(conn, job, source_id, scope)
            retry_at = min(window.lease_until or window.now, window.now + timedelta(seconds=recovery.FOLLOWER_POLL_SECONDS))
            _park(conn, job, min(retry_at, window.cutoff) if window.cutoff else retry_at)
        window = reserved
        if window.expired:
            break
        publish(_store_result(conn, source_id, key.provider, key.model, hashes[index], candidates))
        return

    if all(route_key in window.ineligible for route_key in route_keys):
        conn.commit()
        raise setup_error or JobError("BYOK_INVALID", "A provider rejected the configured credentials.", terminal=True)
    if not window.expired:
        if window.calls >= recovery.MAX_CALLS:
            window = recovery.begin_wait(conn, job, window)
            waits = []
        if window.cutoff is not None:
            waits.append(window.cutoff)
        if waits:
            _park(conn, job, min(waits))
        raise JobError("LLM_BAD_OUTPUT", "The provider returned no usable clip suggestions.")

    candidates = transcript_suggestions(prompt.blocks)
    if not candidates:
        raise JobError("NO_HIGHLIGHTS", "The transcript has no usable clip window.", terminal=True)
    revision = _digest((transcript_id, transcript_key, duration_sec))
    fallback_hash = _digest((TRANSCRIPT_FALLBACK_ORIGIN, revision, PROMPT_VERSION, SCORING_VERSION))
    publish(_store_result(
        conn, source_id, "local", TRANSCRIPT_FALLBACK_ORIGIN, fallback_hash, candidates,
        origin=TRANSCRIPT_FALLBACK_ORIGIN, transcriptRevision=revision,
    ))


def _digest(fields) -> str:
    return hashlib.sha256(json.dumps(fields, separators=(",", ":")).encode()).hexdigest()


def _route_key(key: ApiKeyRecord) -> str:
    return _digest((key.id, key.provider, (key.base_url or "").rstrip("/")))


def _park(conn: psycopg.Connection, job: Job, retry_at: datetime) -> NoReturn:
    park_pipeline_job(conn, job, reason="PROVIDER_WAIT", retry_at=retry_at)
    raise JobDeferred()


def _store_result(conn, source_id, provider, model, input_hash, candidates, **evidence):
    output = {"candidates": [asdict(candidate) for candidate in candidates], **evidence}
    return conn.execute(
        """
        insert into llm_runs (source_id, provider, model, prompt_version, input_hash, output)
        values (%s, %s, %s, %s, %s, %s)
        on conflict (input_hash) do update set updated_at = now()
        returning id, output
        """,
        (source_id, provider, model, PROMPT_VERSION, input_hash, Jsonb(output)),
    ).fetchone()
