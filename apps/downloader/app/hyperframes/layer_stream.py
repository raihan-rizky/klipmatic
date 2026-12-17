from __future__ import annotations

import json
import os
from collections.abc import Callable, Iterable, Iterator

import httpx

from app.crypto import ApiKeyRecord
from app.errors import JobError
from app.providers.llm import GenerationSettings, _request

MAX_RESPONSE_BYTES = 256 * 1024
EFFORTS = ("none", "low", "medium", "high", "xhigh", "max")


def layer_effort(mode: str) -> str:
    setting = os.getenv(f"HYPERFRAMES_LAYER_{mode.upper()}_EFFORT", "max").strip()
    return setting if setting in EFFORTS else "max"


def records(chunks: Iterable[str]) -> Iterator[dict]:
    buffer = ""
    count = 0
    for chunk in chunks:
        count += len(chunk.encode("utf-8"))
        if count > MAX_RESPONSE_BYTES:
            raise JobError("COMPOSITION_INVALID", "Respons lapisan terlalu panjang.", terminal=True)
        buffer += chunk
        while "\n" in buffer:
            line, buffer = buffer.split("\n", 1)
            if line.strip():
                yield record(line)
    if buffer.strip():
        yield record(buffer)


def record(line: str) -> dict:
    try:
        value = json.loads(line)
    except (ValueError, RecursionError):
        value = None
    return value if isinstance(value, dict) else {"type": "invalid_record"}


def output_chunks(response: httpx.Response, on_text: Callable[[], None] | None = None) -> Iterator[str]:
    if "text/event-stream" not in response.headers.get("content-type", ""):
        raise JobError("LAYER_STREAM_UNAVAILABLE", "Layanan generasi tidak mengirim hasil lapisan secara bertahap.", terminal=True)
    data: list[str] = []
    for line in response.iter_lines():
        if line.startswith("data:"):
            data.append(line[5:].removeprefix(" "))
        elif not line and data:
            payload = "\n".join(data)
            data.clear()
            if payload == "[DONE]":
                return
            event = json.loads(payload)
            if not isinstance(event, dict) or event.get("error"):
                raise JobError("LAYER_PROVIDER_FAILED", "Layanan generasi berhenti sebelum selesai.", terminal=True)
            choices = event.get("choices")
            if choices is None or choices == []:
                continue
            if not isinstance(choices, list) or not isinstance(choices[0], dict):
                raise JobError("LAYER_STREAM_INCOMPLETE", "The generation stream returned an invalid event.", terminal=True)
            choice = choices[0]
            delta = choice.get("delta") or {}
            if not isinstance(delta, dict):
                raise JobError("LAYER_STREAM_INCOMPLETE", "The generation stream returned an invalid chunk.", terminal=True)
            content = delta.get("content")
            if isinstance(content, str) and content:
                if on_text and content.strip():
                    on_text()
                    on_text = None
                yield content
            if choice.get("finish_reason") in ("length", "content_filter"):
                raise JobError("LAYER_STREAM_INCOMPLETE", "Hasil generasi mencapai batas keluaran.", terminal=True)


def provider_records(key: ApiKeyRecord, prompt: str, *, effort: str = "max",
                     on_text: Callable[[], None] | None = None, http: httpx.Client | None = None) -> Iterator[dict]:
    if http is None:
        with httpx.Client(timeout=httpx.Timeout(240, connect=12)) as client:
            yield from provider_records(key, prompt, effort=effort, on_text=on_text, http=client)
        return
    url, headers, body = _request(key, prompt, GenerationSettings(reasoning_effort=effort))
    body.pop("response_format", None)
    body["stream"] = True
    try:
        with http.stream("POST", url, headers=headers, json=body) as response:
            if response.status_code != 200:
                raise JobError("LAYER_PROVIDER_FAILED", "Layanan generasi gagal membuka aliran hasil.", terminal=True)
            yield from records(output_chunks(response, on_text))
    except (httpx.HTTPError, ValueError) as error:
        raise JobError("LAYER_STREAM_INCOMPLETE", "Aliran generasi terputus. Lapisan yang sudah siap tetap tersedia.", terminal=True) from error
