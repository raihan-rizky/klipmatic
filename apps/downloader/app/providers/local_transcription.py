from __future__ import annotations

import os
from collections.abc import Iterator, Mapping
from dataclasses import dataclass, replace
from functools import lru_cache
from hashlib import file_digest, sha256
from itertools import chain
from math import isfinite
from pathlib import Path
from typing import TYPE_CHECKING

from app.providers.transcription import (
    LocalWhisperConfigError,
    TranscriptResult,
    WhisperWindowResult,
    Word,
)

if TYPE_CHECKING:
    import numpy as np

    from app.transcription_checkpoints import TranscriptionCheckpoints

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


@dataclass(frozen=True)
class WhisperProfile:
    model_name: str
    model_source: str
    model_path: str
    artifact_id: str
    device: str
    compute_type: str
    language: str
    beam_size: int
    vad_min_silence_ms: int
    fallback: bool
    error: Exception | None = None

    def configuration(self) -> tuple:
        return (self.model_name, self.model_source, self.device, self.compute_type, self.language,
                self.beam_size, self.vad_min_silence_ms, self.fallback)


def _whisper_settings(env: Mapping[str, str], fallback: bool) -> WhisperProfile:
    name = FALLBACK_MODEL if fallback else env.get("LOCAL_WHISPER_MODEL", DEFAULT_MODEL)
    source = (env.get("LOCAL_WHISPER_FALLBACK_PATH") or name) if fallback else name
    return WhisperProfile(
        model_name=Path(name).name if Path(name).is_absolute() else name,
        model_source=source,
        model_path=source,
        artifact_id="",
        device=env.get("LOCAL_WHISPER_DEVICE", "cpu"),
        compute_type=env.get("LOCAL_WHISPER_COMPUTE_TYPE", "int8"),
        language=env.get("LOCAL_WHISPER_LANGUAGE", "id"),
        beam_size=_int_env(env, "LOCAL_WHISPER_BEAM_SIZE", 5, 1),
        vad_min_silence_ms=_int_env(env, "LOCAL_WHISPER_VAD_MIN_SILENCE_MS", 2000, 0),
        fallback=fallback,
    )


def _model_fingerprint(directory: Path) -> str:
    files = [directory / name for name in ("model.bin", "config.json", "tokenizer.json", "preprocessor_config.json")]
    files.extend(sorted(directory.glob("vocabulary.*")))
    digest = sha256()
    for path in files:
        digest.update(path.name.encode("utf-8") + b"\0")
        if path.is_file():
            with path.open("rb") as model_file:
                digest.update(file_digest(model_file, "sha256").digest())
    return digest.hexdigest()


def _resolve_model_artifact(source: str, fallback: bool) -> tuple[Path, str]:
    path = Path(source)
    if path.is_dir():
        return path, _model_fingerprint(path)

    from faster_whisper import download_model

    try:
        path = Path(download_model(source, local_files_only=True))
        if not (path / "model.bin").is_file():
            raise FileNotFoundError("The cached Whisper model is incomplete.")
    except FileNotFoundError:
        if fallback:
            raise
        path = Path(download_model(source, local_files_only=False))
    if path.parent.name == "snapshots" and (path / "tokenizer.json").is_file():
        return path, path.name
    return path, _model_fingerprint(path)


def resolve_whisper_profile(env: Mapping[str, str], *, fallback: bool = False) -> WhisperProfile:
    profile = _whisper_settings(env, fallback)
    try:
        path, artifact_id = _resolve_model_artifact(profile.model_path, fallback)
    except (OSError, RuntimeError, ValueError) as error:
        return replace(profile, artifact_id="unavailable", error=error)
    return replace(profile, model_path=str(path), artifact_id=artifact_id)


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
    import numpy as np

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


def _transcribe_window(whisper, samples: np.ndarray, profile: WhisperProfile,
                       window_start: float, start: float, end: float) -> WhisperWindowResult:
    segments, info = whisper.transcribe(
        samples,
        language=profile.language,
        beam_size=profile.beam_size,
        word_timestamps=True,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": profile.vad_min_silence_ms},
    )
    window_end = window_start + len(samples) / SAMPLE_RATE
    words = []
    text_parts = []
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
    words.sort(key=lambda word: word.start)
    return WhisperWindowResult(tuple(words), " ".join(text_parts), getattr(info, "language", None))


def transcribe_local(
    audio: Path,
    duration_sec: int,
    *,
    env: Mapping[str, str] | None = None,
    model=None,
    fallback: bool = False,
    profile: WhisperProfile | None = None,
    checkpoints: TranscriptionCheckpoints | None = None,
) -> TranscriptResult:
    """Transcribe the recording in bounded windows with source-relative word times."""
    local_files_only = profile is not None or fallback
    settings = profile or _whisper_settings(_env(env), fallback)
    if settings.error is not None:
        raise settings.error

    whisper = model
    words: list[Word] = []
    text_parts: list[str] = []
    detected_language = None
    for index, (samples, window_start, start, end) in enumerate(_audio_windows(audio)):
        bounds = (index, round(start * SAMPLE_RATE), round(end * SAMPLE_RATE))
        window = checkpoints.restore(*bounds) if checkpoints is not None else None
        if window is None:
            if whisper is None:
                whisper = _load_model(settings.model_path, settings.device, settings.compute_type, local_files_only)
            window = _transcribe_window(whisper, samples, settings, window_start, start, end)
            if checkpoints is not None:
                checkpoints.save(*bounds, window)
        detected_language = detected_language or window.language
        words.extend(window.words)
        if window.text:
            text_parts.append(window.text)

    if not words:
        raise RuntimeError("local Whisper tidak menghasilkan word timestamp")
    words.sort(key=lambda word: word.start)
    return TranscriptResult(
        language=detected_language or settings.language,
        text=" ".join(text_parts) or " ".join(word.text for word in words),
        words=words,
        provider="local_whisper",
        model=settings.model_name,
        cost_usd=0.0,
        timing_precision="word",
        local_fallback=settings.fallback,
    )
