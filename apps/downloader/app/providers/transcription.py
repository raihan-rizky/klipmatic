from __future__ import annotations

import json
import logging
import os
import time
from collections.abc import Mapping
from contextlib import contextmanager
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from functools import partial
from hashlib import sha256
from pathlib import Path

import httpx

from app.errors import JobError, StaleAttempt
from app.observability import elapsed_ms, emit

log = logging.getLogger(__name__)

DEFAULT_CACHE_MODEL = "whisper-large-v3-turbo"


@dataclass(frozen=True)
class ProviderConfig:
    """Satu penyedia transkripsi OpenAI-compatible.

    Seluruhnya berasal dari environment; tidak ada nama penyedia yang
    di-hardcode di source. Mengganti atau menambah penyedia adalah perubahan
    konfigurasi, bukan perubahan kode. Lihat
    docs/adr/0001-transcription-provider.md.
    """

    name: str
    url: str
    key: str
    model: str
    usd_per_min: float


@dataclass(frozen=True)
class Word:
    text: str
    start: float
    end: float


@dataclass(frozen=True)
class WhisperWindowResult:
    words: tuple[Word, ...]
    text: str
    language: str | None


@dataclass(frozen=True)
class TranscriptResult:
    language: str
    text: str
    words: list[Word]
    provider: str
    model: str
    cost_usd: float
    timing_precision: str = "word"
    local_fallback: bool = False


def valid_word_timing(words: list[Word], duration_sec: int) -> bool:
    if not words or duration_sec <= 0:
        return False
    previous = 0.0
    for word in words:
        if not isinstance(word, Word):
            return False
        start, end = word.start, word.end
        if (not isinstance(word.text, str) or not word.text.strip()
                or type(start) not in (int, float) or type(end) not in (int, float)
                or not previous <= start < end <= duration_sec):
            return False
        previous = start
    return True


def _env(source: Mapping[str, str] | None) -> Mapping[str, str]:
    return source if source is not None else os.environ


def cache_model(env: Mapping[str, str] | None = None) -> str:
    """Nama model logis yang dicatat di tabel transcripts.

    Kunci cache transkrip adalah (source_id, model). Bila nilainya mengikuti
    id model masing-masing penyedia, fallback ke penyedia lain akan meleset
    dari cache dan menagih ulang untuk sumber yang sama. Karena itu dipakai
    satu nama logis yang stabil lintas penyedia.
    """
    return _env(env).get("TRANSCRIBE_CACHE_MODEL") or DEFAULT_CACHE_MODEL


def load_providers(env: Mapping[str, str] | None = None) -> list[ProviderConfig]:
    e = _env(env)
    names = [n.strip() for n in e.get("TRANSCRIBE_PROVIDERS", "").split(",") if n.strip()]

    out: list[ProviderConfig] = []
    for name in names:
        prefix = f"TRANSCRIBE_{name.upper()}_"
        url, key, model = e.get(f"{prefix}URL"), e.get(f"{prefix}KEY"), e.get(f"{prefix}MODEL")
        if not (url and key and model):
            # Dilewati, bukan digagalkan: lazim menyiapkan beberapa penyedia
            # di .env tetapi baru mengisi kredensial sebagian.
            log.warning("provider transkripsi %s dilewati, konfigurasinya belum lengkap", name)
            continue
        try:
            usd_per_min = float(e.get(f"{prefix}USD_PER_MIN", "0") or 0)
        except ValueError:
            usd_per_min = 0.0
        out.append(
            ProviderConfig(name=name, url=url, key=key, model=model, usd_per_min=usd_per_min)
        )

    if not out:
        raise JobError(
            "TRANSCRIBE_FAILED",
            "tidak ada penyedia transkripsi yang terkonfigurasi; "
            "isi TRANSCRIBE_PROVIDERS beserta URL, KEY, dan MODEL masing-masing",
            terminal=False,
        )
    return out


def estimate_cost(cfg: ProviderConfig, duration_sec: int) -> float:
    return cfg.usd_per_min * duration_sec / 60.0


def parse_response(provider: str, body: dict, model: str) -> TranscriptResult:
    raw_words = body.get("words")
    if not raw_words:
        # Tanpa word timestamp, caption karaoke (P2) dan Editor C (P3) tidak
        # mungkin dibangun. Lebih baik gagal di sini dan mencoba penyedia lain
        # daripada menyimpan transkrip yang tidak dapat dipakai tahap berikutnya.
        raise JobError(
            "TRANSCRIBE_FAILED",
            f"{provider} tidak mengembalikan word-level timestamp",
            terminal=False,
        )
    words = [
        Word(text=w["word"], start=float(w["start"]), end=float(w["end"]))
        for w in raw_words
        if w.get("word") is not None
    ]
    return TranscriptResult(
        language=body.get("language") or "id",
        text=body.get("text") or "".join(w.text for w in words),
        words=words,
        provider=provider,
        model=model,
        cost_usd=0.0,  # diisi transcribe() dari tarif penyedia yang dipakai
    )


def _call(cfg: ProviderConfig, audio: Path, model: str, http: httpx.Client) -> TranscriptResult:
    resp = http.post(
        cfg.url,
        headers={"Authorization": f"Bearer {cfg.key}"},
        files={"file": (audio.name, audio.read_bytes(), "audio/ogg")},
        data={
            "model": cfg.model,
            "response_format": "verbose_json",
            "timestamp_granularities[]": "word",
            "language": "id",
        },
        timeout=600,
    )
    if resp.status_code != 200:
        # Badan respons sengaja tidak disertakan: sebagian gateway memantulkan
        # kembali header permintaan, termasuk Authorization.
        raise JobError(
            "TRANSCRIBE_FAILED",
            f"{cfg.name} membalas HTTP {resp.status_code}",
            terminal=False,
        )
    return parse_response(cfg.name, resp.json(), model)


class LocalWhisperBusy(Exception):
    pass


class LocalWhisperConfigError(ValueError):
    pass


@contextmanager
def local_whisper_slot(conn, job):
    if conn is None:
        yield
        return
    worker = (job.worker_id or 'local-worker').rsplit(':', 1)[0]
    acquired = conn.execute('select pg_try_advisory_lock(59204,hashtext(%s))', (worker,)).fetchone()[0]
    conn.commit()
    if not acquired:
        raise LocalWhisperBusy()
    try:
        yield
    finally:
        conn.execute('select pg_advisory_unlock(59204,hashtext(%s))', (worker,))
        conn.commit()


def _try_local_transcription(local_fn, audio, duration_sec, env, *, fallback=False) -> TranscriptResult | None:
    try:
        result = (local_fn(audio, duration_sec, env=env, fallback=True) if fallback
                  else local_fn(audio, duration_sec, env=env))
    except StaleAttempt:
        raise
    except LocalWhisperConfigError as error:
        raise JobError("TRANSCRIBE_FAILED", str(error), terminal=True) from error
    except (RuntimeError, MemoryError, OSError, TypeError, ValueError, httpx.HTTPError):
        return None
    if not isinstance(result, TranscriptResult) or not valid_word_timing(result.words, duration_sec + 1):
        return None

    # Video metadata stores a whole number of seconds.
    words = []
    for word in result.words:
        if word.end >= duration_sec + 1:
            return None
        if word.start < duration_sec:
            words.append(Word(word.text, word.start, min(word.end, duration_sec)))
    if not words:
        return None
    return replace(result, words=words) if words != result.words else result


def _transcribe_required_local(local_fn, audio: Path, duration_sec: int, env: Mapping[str, str],
                               conn, job, verified_audio_digest: str | None) -> tuple[TranscriptResult | None, int]:
    from app.providers.local_transcription import (
        OVERLAP_SECONDS,
        SAMPLE_RATE,
        WINDOW_SECONDS,
        has_smaller_local_model,
        release_local_model,
        resolve_whisper_profile,
        transcribe_local,
    )

    can_fallback = has_smaller_local_model(env)
    checkpoints = None
    alternate = None
    fallback_fn = local_fn
    if (conn is not None and job is not None and job.type == "transcribe"
            and duration_sec > WINDOW_SECONDS and local_fn is transcribe_local):
        from app.ffmpeg import sha256_file
        from app.transcription_checkpoints import TranscriptionCheckpoints

        try:
            primary = resolve_whisper_profile(env)
            alternate = resolve_whisper_profile(env, fallback=True) if can_fallback else None
        except LocalWhisperConfigError as error:
            raise JobError("TRANSCRIBE_FAILED", str(error), terminal=True) from error
        window_rules = (1, SAMPLE_RATE, WINDOW_SECONDS, OVERLAP_SECONDS)
        profile_key = sha256(json.dumps(
            (window_rules, primary.configuration(), alternate.configuration() if alternate else None),
            separators=(",", ":"),
        ).encode()).hexdigest()
        checkpoints = TranscriptionCheckpoints.open(
            conn, job, str(job.payload["source_id"]), verified_audio_digest or sha256_file(audio),
            duration_sec, profile_key, primary_artifact_id=primary.artifact_id,
            fallback_artifact_id=alternate.artifact_id if alternate else None,
        )
        local_fn = partial(local_fn, profile=primary, checkpoints=checkpoints)
        fallback_fn = partial(fallback_fn, profile=alternate, checkpoints=checkpoints)

    if checkpoints is None or checkpoints.active_profile == "primary":
        result = _try_local_transcription(local_fn, audio, duration_sec, env)
        if result is not None:
            return result, 1
        release_local_model()
        if not can_fallback:
            if checkpoints is not None:
                checkpoints.close()
            return None, 1
        deadline = job.deadline_at if job is not None else None
        if deadline is not None and datetime.now(UTC) >= deadline:
            return None, 1
        if checkpoints is not None and alternate is not None:
            checkpoints.select_fallback(alternate.artifact_id)

    try:
        result = _try_local_transcription(fallback_fn, audio, duration_sec, env, fallback=True)
    finally:
        release_local_model()
    if result is None and checkpoints is not None:
        checkpoints.close()
    return result, 2


def transcribe(
    audio: Path,
    duration_sec: int,
    *,
    http: httpx.Client | None = None,
    providers: list[ProviderConfig] | None = None,
    env: Mapping[str, str] | None = None,
    local_fn=None,
    conn=None,
    job=None,
    optional: bool = False,
    verified_audio_digest: str | None = None,
) -> TranscriptResult:
    """Transcribe locally by default; use HTTP providers only when explicit.

    The legacy HTTP provider chain remains available for explicit migration
    compatibility, but a free deployment needs no URL, key, or subscription.
    """
    e = _env(env)
    configured_names = e.get("TRANSCRIBE_PROVIDERS", "").strip()
    if providers is None and not configured_names:
        from app.providers.local_transcription import transcribe_local

        local_fn = local_fn or transcribe_local
        started = time.monotonic()
        with local_whisper_slot(conn, job):
            if optional:
                result = local_fn(audio, duration_sec, env=e)
                attempt = 1
            else:
                result, attempt = _transcribe_required_local(
                    local_fn, audio, duration_sec, e, conn, job, verified_audio_digest,
                )
                if result is None:
                    raise JobError("TRANSCRIBE_FAILED", "Local Whisper produced no usable timed words.", terminal=True)
        emit(
            log,
            "provider.request.completed",
            provider=result.provider,
            operation="transcribe",
            attempt=attempt,
            result_count=len(result.words),
            duration_ms=elapsed_ms(started),
        )
        return result

    chain = providers if providers is not None else load_providers(e)
    model = cache_model(env)
    client = http or httpx.Client(timeout=600)

    errors: list[str] = []
    for attempt, cfg in enumerate(chain, start=1):
        started = time.monotonic()
        try:
            result = _call(cfg, audio, model, client)
            if job is not None and not optional and not valid_word_timing(result.words, duration_sec):
                raise JobError("TRANSCRIBE_FAILED", f"{cfg.name} produced no usable timed words.", terminal=False)
            final = TranscriptResult(
                language=result.language,
                text=result.text,
                words=result.words,
                provider=cfg.name,
                model=model,
                cost_usd=estimate_cost(cfg, duration_sec),
            )
            emit(
                log,
                "provider.request.completed",
                provider=cfg.name,
                operation="transcribe",
                attempt=attempt,
                result_count=len(final.words),
                duration_ms=elapsed_ms(started),
            )
            return final
        except JobError as error:
            emit(
                log,
                "provider.request.failed",
                level=logging.WARNING,
                provider=cfg.name,
                operation="transcribe",
                attempt=attempt,
                error_code=error.code,
                duration_ms=elapsed_ms(started),
            )
            errors.append(f"{cfg.name}: {error}")

    raise JobError("TRANSCRIBE_FAILED", "; ".join(errors), terminal=False)
