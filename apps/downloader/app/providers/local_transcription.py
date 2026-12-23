from __future__ import annotations

import os
from collections.abc import Iterator, Mapping
from functools import lru_cache
from itertools import chain
from pathlib import Path

import numpy as np

from app.providers.transcription import TranscriptResult, Word, cache_model

DEFAULT_MODEL = "small"
SAMPLE_RATE = 16_000
WINDOW_SECONDS = 180
OVERLAP_SECONDS = 2


def _env(source: Mapping[str, str] | None) -> Mapping[str, str]:
    return source if source is not None else os.environ


@lru_cache(maxsize=2)
def _load_model(model_name: str, device: str, compute_type: str):
    from faster_whisper import WhisperModel

    return WhisperModel(model_name, device=device, compute_type=compute_type)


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
    start = max(float(getattr(segment, "start", 0.0)), 0.0)
    end = max(float(getattr(segment, "end", start)), start)
    words = [
        Word(
            str(getattr(word, "word", "") or "").strip(),
            max(float(getattr(word, "start", start)), 0.0),
            max(float(getattr(word, "end", end)), start),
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
) -> TranscriptResult:
    """Transcribe the recording in bounded windows with source-relative word times."""
    e = _env(env)
    model_name = e.get("LOCAL_WHISPER_MODEL", DEFAULT_MODEL)
    device = e.get("LOCAL_WHISPER_DEVICE", "cpu")
    compute_type = e.get("LOCAL_WHISPER_COMPUTE_TYPE", "int8")
    language = e.get("LOCAL_WHISPER_LANGUAGE", "id")
    whisper = model or _load_model(model_name, device, compute_type)

    words: list[Word] = []
    text_parts: list[str] = []
    detected_language = None
    for samples, window_start, start, end in _audio_windows(audio):
        segments, info = whisper.transcribe(samples, language=language, word_timestamps=True, vad_filter=True)
        detected_language = detected_language or getattr(info, "language", None)
        window_end = window_start + len(samples) / SAMPLE_RATE
        for segment in segments:
            text = str(getattr(segment, "text", "") or "").strip()
            parsed = _segment_words(segment, text)
            owned = []
            for word in parsed:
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
        model=cache_model(e),
        cost_usd=0.0,
        timing_precision="word",
    )
