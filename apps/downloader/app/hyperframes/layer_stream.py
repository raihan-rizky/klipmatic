from __future__ import annotations

import json
from collections.abc import Iterable, Iterator

import httpx

from app.crypto import ApiKeyRecord
from app.errors import JobError
from app.providers.llm import GenerationSettings, _request

MAX_RESPONSE_BYTES = 256 * 1024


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
    except ValueError as error:
        raise JobError("COMPOSITION_INVALID", "Satu catatan lapisan belum lengkap atau tidak valid.", terminal=True) from error
    if not isinstance(value, dict):
        raise JobError("COMPOSITION_INVALID", "Catatan lapisan harus berupa objek.", terminal=True)
    return value


def output_chunks(response: httpx.Response) -> Iterator[str]:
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
            if event.get("error"):
                raise JobError("LAYER_PROVIDER_FAILED", "Layanan generasi berhenti sebelum selesai.", terminal=True)
            choice = (event.get("choices") or [{}])[0]
            content = (choice.get("delta") or {}).get("content")
            if isinstance(content, str) and content:
                yield content
            if choice.get("finish_reason") == "length":
                raise JobError("LAYER_STREAM_INCOMPLETE", "Hasil generasi mencapai batas keluaran.", terminal=True)


def provider_records(key: ApiKeyRecord, prompt: str, *, http: httpx.Client | None = None) -> Iterator[dict]:
    url, headers, body = _request(key, prompt, GenerationSettings(reasoning_effort="max"))
    body.pop("response_format", None)
    body["stream"] = True
    try:
        if http is not None:
            with http.stream("POST", url, headers=headers, json=body) as response:
                if response.status_code != 200:
                    raise JobError("LAYER_PROVIDER_FAILED", "Layanan generasi gagal membuka aliran hasil.", terminal=True)
                yield from records(output_chunks(response))
            return
        with httpx.Client(timeout=httpx.Timeout(240, connect=12)) as client:
            yield from provider_records(key, prompt, http=client)
    except (httpx.HTTPError, ValueError) as error:
        raise JobError("LAYER_STREAM_INCOMPLETE", "Aliran generasi terputus. Lapisan yang sudah siap tetap tersedia.", terminal=True) from error
