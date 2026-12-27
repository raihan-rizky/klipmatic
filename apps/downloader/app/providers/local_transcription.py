from __future__ import annotations

import os
from collections.abc import Iterator, Mapping
from functools import lru_cache
from itertools import chain
from math import isfinite
from pathlib import Path

import numpy as np

from app.providers.transcription import LocalWhisperConfigError, TranscriptResult, Word

DEFAULT_MODEL = "small"
FALLBACK_MODEL = "tiny"
FALLBACK_MODEL_REVISION = "d90ca5fe260221311c53c58e660288d3deb8d356"
LARGER_MODELS = frozenset({
    "base", "base.en", "small", "small.en", "medium", "medium.en",
    "large", "large-v1", "large-v2", "large-v3", "large-v3-turbo", "turbo",
    "distil-small.en", "distil-medium.en", "distil-large-v2", "distil-large-v3", "distil-large-v3.5",
})
SAMPLE_RATE = 16_000
WINDOW_SECONDS = 180
OVERLAP_SECONDS = 2


def _env(source: Mapping[str, str] | None) -> Mapping[str, str]:
    return source if source is not None else os.environ


def _int_env(env: Mapping[str, str], key: str, default: int, minimum: int) -> int:
    raw = env.get(key)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError as error:
        raise LocalWhisperConfigError(f"{key} must be an integer") from error
    if value < minimum:
        raise LocalWhisperConfigError(f"{key} must be at least {minimum}")
    return value


@lru_cache(maxsize=1)
def _load_model(model_name: str, device: str, compute_type: str, local_files_only: bool):
    from faster_whisper import WhisperModel

    return WhisperModel(model_name, device=device, compute_type=compute_type, local_files_only=local_files_only)


def has_smaller_local_model(env: Mapping[str, str]) -> bool:
    return env.get("LOCAL_WHISPER_MODEL", DEFAULT_MODEL) in LARGER_MODELS


def release_local_model() -> None:
    _load_model.cache_clear()


def provision_fallback_model(path: str) -> None:
    from faster_whisper import download_model

    download_model(FALLBACK_MODEL, output_dir=path, revision=FALLBACK_MODEL_REVISION)
    _load_model(path, "cpu", "int8", True)
    release_local_model()


def _pcm_blocks(audio: Path) -> Iterator[np.ndarray]:
    import av

    resampler = av.AudioResampler(format="s16", layout="mono", rate=SAMPLE_RATE)
    fifo = av.AudioFifo()
    block_size = WINDOW_SECONDS * SAMPLE_RATE
    with av.open(str(audio), mode="r", metadata_errors="ignore") as container:
        for decoded in chain(container.decode(audio=0), (None,)):
            for frame in resampler.resample(decoded):
                frame.pts = None
                fifo.write(frame)
                while fifo.samples >= block_size:
                    yield fifo.read(block_size).to_ndarray()[0]

        if fifo.samples:
            yield fifo.read(fifo.samples).to_ndarray()[0]


def _audio_windows(audio: Path) -> Iterator[tuple[np.ndarray, float, float, float]]:
    blocks = _pcm_blocks(audio)
    block = next(blocks, None)
    if block is None:
        return
    overlap = OVERLAP_SECONDS * SAMPLE_RATE
    empty = np.empty(0, dtype=np.int16)
    prefix = empty
    position = 0
    for next_block in chain(blocks, (None,)):
        suffix = next_block[:overlap] if next_block is not None else empty
        samples = np.concatenate((prefix, block, suffix), dtype=np.float32)
        samples /= 32768
        window_start = (position - len(prefix)) / SAMPLE_RATE
        start = position / SAMPLE_RATE
        position += len(block)
        yield samples, window_start, start, position / SAMPLE_RATE
        prefix = block[-overlap:].copy()
        block = next_block


def _distribute(text: str, start: float, end: float) -> list[Word]:
    tokens = text.split()
    if not tokens or end <= start:
        return []
    width = (end - start) / len(tokens)
    return [
        Word(token, start + index * width, start + (index + 1) * width)
        for index, token in enumerate(tokens)
    ]


def _segment_words(segment, text: str) -> list[Word]:
    start = float(getattr(segment, "start", 0.0))
    end = float(getattr(segment, "end", start))
    words = [
        Word(
            str(getattr(word, "word", "") or "").strip(),
            float(getattr(word, "start", start)),
            float(getattr(word, "end", end)),
        )
        for word in (getattr(segment, "words", None) or [])
        if str(getattr(word, "word", "") or "").strip()
    ]
    return words or _distribute(text, start, end)


def transcribe_local(
    audio: Path,
    duration_sec: int,
    *,
    env: Mapping[str, str] | None = None,
    model=None,
    fallback: bool = False,
) -> TranscriptResult:
    """Transcribe the recording in bounded windows with source-relative word times."""
    e = _env(env)
    model_name = FALLBACK_MODEL if fallback else e.get("LOCAL_WHISPER_MODEL", DEFAULT_MODEL)
    model_source = (e.get("LOCAL_WHISPER_FALLBACK_PATH") or model_name) if fallback else model_name
    device = e.get("LOCAL_WHISPER_DEVICE", "cpu")
    compute_type = e.get("LOCAL_WHISPER_COMPUTE_TYPE", "int8")
    language = e.get("LOCAL_WHISPER_LANGUAGE", "id")
    beam_size = _int_env(e, "LOCAL_WHISPER_BEAM_SIZE", 5, 1)
    vad_min_silence_ms = _int_env(e, "LOCAL_WHISPER_VAD_MIN_SILENCE_MS", 2000, 0)
    whisper = model if model is not None else _load_model(model_source, device, compute_type, fallback)

    words: list[Word] = []
    text_parts: list[str] = []
    detected_language = None
    for samples, window_start, start, end in _audio_windows(audio):
        segments, info = whisper.transcribe(
            samples,
            language=language,
            beam_size=beam_size,
            word_timestamps=True,
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": vad_min_silence_ms},
        )
        detected_language = detected_language or getattr(info, "language", None)
        window_end = window_start + len(samples) / SAMPLE_RATE
        for segment in segments:
            text = str(getattr(segment, "text", "") or "").strip()
            parsed = _segment_words(segment, text)
            owned = []
            for word in parsed:
                if not (isfinite(word.start) and isfinite(word.end) and 0 <= word.start <= word.end):
                    raise ValueError("Local Whisper produced invalid word timestamps.")
                word_start = window_start + word.start
                word_end = min(window_start + word.end, window_end)
                if word_start < word_end and start <= (word_start + word_end) / 2 < end:
                    owned.append(Word(word.text, word_start, word_end))
            words.extend(owned)
            if owned:
                text_parts.append(text if text and len(owned) == len(parsed) else " ".join(word.text for word in owned))

    if not words:
        raise RuntimeError("local Whisper tidak menghasilkan word timestamp")
    words.sort(key=lambda word: word.start)
    return TranscriptResult(
        language=detected_language or language,
        text=" ".join(text_parts) or " ".join(word.text for word in words),
        words=words,
        provider="local_whisper",
        model=Path(model_name).name if Path(model_name).is_absolute() else model_name,
        cost_usd=0.0,
        timing_precision="word",
        local_fallback=fallback,
    )
