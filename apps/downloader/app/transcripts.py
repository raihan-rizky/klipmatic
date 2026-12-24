from __future__ import annotations

import hashlib
import json
import math

import psycopg
from botocore.exceptions import ClientError

from app.providers.transcription import (
    TranscriptResult,
    Word,
    cache_model,
    valid_word_timing,
)
from app.providers.youtube_captions import _merged_coverage, _thresholds
from app.storage import Storage


def valid_transcript(result, duration_sec: int) -> bool:
    """Require real timed coverage before a free transcript replaces audio."""
    if not isinstance(result, TranscriptResult) or not result.text.strip() or duration_sec <= 0:
        return False
    coverage, minimum = _thresholds(None)
    if len(result.words) < minimum or not result.provider or not result.model:
        return False
    intervals, previous = [], -1.0
    try:
        for word in result.words:
            start, end = float(word.start), float(word.end)
            if (not word.text.strip() or not math.isfinite(start) or not math.isfinite(end)
                    or start < 0 or start < previous or end <= start or end > duration_sec+2):
                return False
            previous = start
            intervals.append((start, min(end, duration_sec)))
        return _merged_coverage(intervals)/duration_sec >= coverage
    except (TypeError, ValueError, AttributeError):
        return False


def valid_saved_transcript(storage: Storage, key: str, duration_sec: int) -> bool:
    if duration_sec <= 0:
        return False
    try:
        data = storage.get_bytes(key)
    except FileNotFoundError:
        return False
    except ClientError as error:
        if error.response.get("Error", {}).get("Code") in {"404", "NoSuchKey", "NotFound"}:
            return False
        raise
    try:
        body = json.loads(data)
        words = [Word(word["text"], word["start"], word["end"]) for word in body["words"]]
    except (ValueError, TypeError, KeyError):
        return False
    # Older transcribers used audio timings with an integer video duration.
    timing_limit = duration_sec if "local_fallback" in body else duration_sec + 1
    return valid_word_timing(words, timing_limit) and words[0].start < duration_sec


def serialize_transcript(result: TranscriptResult) -> bytes:
    body = {
        "language": result.language,
        "text": result.text,
        "provider": result.provider,
        "model": result.model,
        "timing_precision": result.timing_precision,
        "words": [{"text": w.text, "start": w.start, "end": w.end} for w in result.words],
    }
    if result.provider == "local_whisper":
        body["local_fallback"] = result.local_fallback
    return json.dumps(body, ensure_ascii=False).encode("utf-8")


def upload_transcript(storage: Storage, source_id: str, result: TranscriptResult) -> str:
    body = serialize_transcript(result)
    key = f'transcripts/{source_id}/{cache_model()}/{hashlib.sha256(body).hexdigest()}.json'
    storage.put_bytes(key, body, 'application/json')
    return key


def store_transcript(
    conn: psycopg.Connection,
    storage: Storage,
    source_id: str,
    result: TranscriptResult,
    *,
    uploaded_key: str | None = None,
    commit: bool = True,
) -> str:
    model = cache_model()
    key = uploaded_key or upload_transcript(storage, source_id, result)
    conn.execute(
        """
        insert into transcripts (source_id, provider, model, language, r2_key,
                                 word_count, cost_usd)
        values (%s, %s, %s, %s, %s, %s, %s)
        on conflict (source_id, model) do update set provider=excluded.provider,
            language=excluded.language,r2_key=excluded.r2_key,
            word_count=excluded.word_count,cost_usd=excluded.cost_usd
        """,
        (
            source_id,
            result.provider,
            model,
            result.language,
            key,
            len(result.words),
            result.cost_usd,
        ),
    )
    if commit:
        conn.commit()
    return key
