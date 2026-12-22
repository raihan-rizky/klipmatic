from __future__ import annotations

import asyncio
import json
import os
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager

import httpx

from app.crypto import ApiKeyRecord
from app.errors import JobError
from app.hyperframes.reference_style import attach_images
from app.providers.llm import GenerationSettings, _request

MAX_RESPONSE_BYTES = 256 * 1024
PROVIDER_IDLE_SECONDS = 10 * 60
PROVIDER_RESPONSE_SECONDS = 20 * 60
EFFORTS = ("none", "low", "medium", "high", "xhigh", "max")


def layer_effort(mode: str, *, default: str = "max") -> str:
    setting = os.getenv(f"HYPERFRAMES_LAYER_{mode.upper()}_EFFORT", default).strip()
    return setting if setting in EFFORTS else default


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


class LayerRecordError(JobError):
    def __init__(self, message="Satu catatan lapisan belum lengkap atau tidak valid."):
        super().__init__("COMPOSITION_INVALID", message, terminal=True)


def storyboard_records(chunks: Iterable[str]) -> Iterator[dict]:
    parts: list[str] = []
    count = 0
    depth = 0
    quoted = escaped = False
    for chunk in chunks:
        count += len(chunk.encode("utf-8"))
        if count > MAX_RESPONSE_BYTES:
            raise JobError("COMPOSITION_INVALID", "Respons lapisan terlalu panjang.", terminal=True)
        start = 0
        for index, char in enumerate(chunk):
            if depth == 0:
                if char.isspace():
                    continue
                if char != "{":
                    raise LayerRecordError("Catatan lapisan harus berupa objek JSON.")
                depth = 1
                start = index
            elif quoted:
                if char == '"' and not escaped:
                    quoted = False
                escaped = char == "\\" and not escaped
            elif char == '"':
                quoted = True
            elif char == "{":
                depth += 1
            elif char == "}":
                depth -= 1
                if depth == 0:
                    parts.append(chunk[start:index + 1])
                    yield record("".join(parts))
                    parts.clear()
        if depth:
            parts.append(chunk[start:])
    if depth:
        raise LayerRecordError()


def usage_total(usage) -> int | None:
    if not isinstance(usage, dict):
        return None
    total = usage.get("total_tokens")
    if total is None:
        parts = (usage.get("prompt_tokens"), usage.get("completion_tokens"))
        if not all(type(n) is int and n >= 0 for n in parts):
            return None
        total = sum(parts)
    return total if type(total) is int and 0 < total <= 2147483647 else None


@contextmanager
def stream_response(url, headers, body, *, idle_seconds, response_seconds,
                    trust_env=True, extensions=None, transport=None):
    # Drive the async transport from the synchronous worker and cap each wait by the same deadline.
    with asyncio.Runner() as runner:
        loop = runner.get_loop()

        async def within_deadline(operation, *args, **kwargs):
            if loop.time() >= deadline:
                raise TimeoutError
            async with asyncio.timeout_at(deadline):
                return await operation(*args, **kwargs)

        def iterate(chunks):
            while True:
                try:
                    yield runner.run(within_deadline(anext, chunks))
                except StopAsyncIteration:
                    return

        client = httpx.AsyncClient(trust_env=trust_env, transport=transport,
                                   timeout=httpx.Timeout(connect=12, read=idle_seconds, write=90, pool=90))
        try:
            request = client.build_request("POST", url, headers=headers, json=body, extensions=extensions)
            deadline = loop.time() + response_seconds
            response = runner.run(within_deadline(client.send, request, stream=True))
            try:
                yield response, iterate
            finally:
                runner.run(response.aclose())
        finally:
            runner.run(client.aclose())


def output_chunks(response: httpx.Response, lines: Iterable[str], on_text: Callable[[], None] | None = None,
                  on_usage: Callable[[int], None] | None = None) -> Iterator[str]:
    if "text/event-stream" not in response.headers.get("content-type", ""):
        raise JobError("LAYER_STREAM_UNAVAILABLE", "Layanan generasi tidak mengirim hasil lapisan secara bertahap.", terminal=True)
    data: list[str] = []
    received = 0
    for line in lines:
        received += len(line) + 1
        if received > 8 * 1024 * 1024:
            raise JobError("LAYER_STREAM_INCOMPLETE", "Aliran melampaui batas layanan.", terminal=True)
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
            tokens = usage_total(event.get("usage"))
            if tokens and on_usage:
                on_usage(tokens)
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


def provider_records(key: ApiKeyRecord, prompt: str, *, effort: str = "max", multiline_objects: bool = False, images=(),
                     output_limit: int = 16384, on_usage: Callable[[int], None] | None = None,
                     on_text: Callable[[], None] | None = None, idle_seconds: float = PROVIDER_IDLE_SECONDS,
                     response_seconds: float = PROVIDER_RESPONSE_SECONDS,
                     transport: httpx.AsyncBaseTransport | None = None) -> Iterator[dict]:
    url, headers, body = _request(key, prompt, GenerationSettings(reasoning_effort=effort, max_output_tokens=output_limit))
    body.pop("response_format", None)
    attach_images(body, key.provider, images)
    body["stream"] = True
    body["stream_options"] = {"include_usage": True}
    try:
        with stream_response(url, headers, body, idle_seconds=idle_seconds, response_seconds=response_seconds,
                             transport=transport) as (response, iterate):
            if images and response.status_code in (400, 415, 422):
                raise JobError("LAYER_PROVIDER_FAILED", "The model could not accept the style reference images.", terminal=True)
            if response.status_code != 200:
                raise JobError("LAYER_PROVIDER_FAILED", "Layanan generasi gagal membuka aliran hasil.", terminal=True)
            decode = storyboard_records if multiline_objects else records
            chunks = output_chunks(response, iterate(response.aiter_lines()), on_text, on_usage)
            try:
                yield from decode(chunks)
            except GeneratorExit:
                # The scene may be complete before the provider's final usage frame.
                if on_usage:
                    try:
                        for _ in chunks:
                            pass
                    except (httpx.HTTPError, TimeoutError, ValueError, JobError):
                        pass
                raise
    except (httpx.TimeoutException, TimeoutError):
        raise JobError("LAYER_STREAM_INCOMPLETE", "Waktu respons model habis. Lapisan yang sudah siap tetap tersedia.", terminal=True) from None
    except (httpx.HTTPError, ValueError) as error:
        raise JobError("LAYER_STREAM_INCOMPLETE", "Aliran generasi terputus. Lapisan yang sudah siap tetap tersedia.", terminal=True) from error
