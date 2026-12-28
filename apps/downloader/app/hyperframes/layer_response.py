from __future__ import annotations

import asyncio
import json
import os
import re
from collections.abc import Callable

import httpx

from app.crypto import ApiKeyRecord
from app.errors import JobError
from app.hyperframes.personal_keys import key_error, pinned_url
from app.hyperframes.reference_style import attach_images
from app.providers.llm import GenerationSettings, _request

JSON_RESPONSE = (
    'Return one JSON object with a "records" array containing the objects described below, in order. '
    'The first record must be {"type":"estimate","lowerSeconds":<integer>,"upperSeconds":<integer>}. '
    'This single JSON document replaces newline-delimited JSON. Use JSON only.'
)
MAX_RESPONSE_BYTES = 256 * 1024
MAX_HTTP_BYTES = 8 * 1024 * 1024
PROVIDER_IDLE_SECONDS = 10 * 60
PROVIDER_RESPONSE_SECONDS = 20 * 60
EFFORTS = ("none", "low", "medium", "high", "xhigh", "max")


def layer_effort(mode: str, *, default: str = "max") -> str:
    setting = os.getenv(f"HYPERFRAMES_LAYER_{mode.upper()}_EFFORT", default).strip()
    return setting if setting in EFFORTS else default


def invalid_response() -> JobError:
    return JobError("DRAFT_RESPONSE_INVALID", "The model did not return a complete draft. Try generating again.", terminal=True)


def decode_records(content: str) -> list[dict]:
    if not isinstance(content, str) or len(content.encode("utf-8")) > MAX_RESPONSE_BYTES:
        raise invalid_response()
    fenced = re.fullmatch(r"```(?:json)?[ \t]*\r?\n(.*)\r?\n```", content.strip(), flags=re.DOTALL | re.IGNORECASE)
    try:
        obj = json.loads(fenced[1] if fenced else content)
    except (ValueError, RecursionError):
        raise invalid_response() from None
    records = obj.get("records") if isinstance(obj, dict) else None
    if not isinstance(records, list) or not records or not all(isinstance(item, dict) for item in records):
        raise invalid_response()
    return records


def usage_total(usage, total_key, input_keys, output_key):
    total = usage.get(total_key)
    if total is None:
        tokens = [usage.get(key, 0) for key in (*input_keys, output_key)]
        if not all(type(n) is int and n >= 0 for n in tokens):
            return None
        total = sum(tokens)
    return total if type(total) is int and 0 < total <= 2147483647 else None


def provider_content(data, provider, on_usage) -> str:
    if not isinstance(data, dict):
        raise invalid_response()
    if data.get("error"):
        raise JobError("LAYER_PROVIDER_FAILED", "The model could not generate a draft.", terminal=True)
    if provider == "gemini":
        tokens = usage_total(data.get("usageMetadata") or {}, "totalTokenCount", ("promptTokenCount",), "candidatesTokenCount")
        if tokens and on_usage:
            on_usage(tokens)
        if (data.get("promptFeedback") or {}).get("blockReason"):
            raise JobError("CONTENT_BLOCKED", "The provider declined this prompt.", terminal=True)
        candidate = data["candidates"][0]
        reason = candidate.get("finishReason")
        if reason == "MAX_TOKENS":
            raise invalid_response()
        if reason not in (None, "STOP"):
            raise JobError("CONTENT_BLOCKED", "The provider declined this draft.", terminal=True)
        return "".join(part["text"] for part in candidate["content"]["parts"]
                       if not part.get("thought") and isinstance(part.get("text"), str))

    usage = data.get("usage") or {}
    if provider == "anthropic_compat":
        tokens = usage_total(usage, "total_tokens", ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"),
                             "output_tokens")
        if tokens and on_usage:
            on_usage(tokens)
        if data.get("stop_reason") == "refusal":
            raise JobError("CONTENT_BLOCKED", "The provider declined this draft.", terminal=True)
        if data.get("stop_reason") not in (None, "end_turn", "stop_sequence"):
            raise invalid_response()
        return "".join(part["text"] for part in data["content"] if part.get("type") == "text")

    tokens = usage_total(usage, "total_tokens", ("prompt_tokens",), "completion_tokens")
    if tokens and on_usage:
        on_usage(tokens)
    choice = data["choices"][0]
    message = choice["message"]
    if choice.get("finish_reason") == "content_filter" or message.get("refusal"):
        raise JobError("CONTENT_BLOCKED", "The provider declined this draft.", terminal=True)
    if choice.get("finish_reason") not in (None, "stop"):
        raise invalid_response()
    return message["content"]


async def request_document(url, headers, body, *, idle_seconds, response_seconds, trust_env, extensions, transport):
    timeout = httpx.Timeout(connect=12, read=idle_seconds, write=90, pool=90)
    async with asyncio.timeout(response_seconds):
        async with httpx.AsyncClient(timeout=timeout, trust_env=trust_env, transport=transport) as client:
            async with client.stream("POST", url, headers=headers, json=body, extensions=extensions) as response:
                if response.status_code != 200:
                    raise JobError("LAYER_PROVIDER_FAILED", "Check the selected model and try generating again.", terminal=True)
                if response.headers.get("content-encoding", "identity").lower() != "identity":
                    raise invalid_response()
                received = bytearray()
                async for chunk in response.aiter_bytes():
                    if len(received) + len(chunk) > MAX_HTTP_BYTES:
                        raise invalid_response()
                    received.extend(chunk)
    return json.loads(received)


def provider_records(key: ApiKeyRecord, prompt: str, *, personal: bool = False, effort: str = "max", images=(),
                     output_limit: int = 16384, on_usage: Callable[[int], None] | None = None,
                     idle_seconds: float = PROVIDER_IDLE_SECONDS, response_seconds: float = PROVIDER_RESPONSE_SECONDS,
                     transport: httpx.AsyncBaseTransport | None = None) -> list[dict]:
    if personal and key.provider == "gemini" and not re.fullmatch(r"[\w.-]+", key.model):
        raise key_error()
    settings = GenerationSettings(reasoning_effort=None if personal else effort, max_output_tokens=output_limit)
    url, headers, body = _request(key, prompt, settings)
    if key.provider == "openai_compat":
        body.pop("response_format", None)
        if personal and httpx.URL(url).host == "api.openai.com":
            body["max_completion_tokens"] = body.pop("max_tokens")
    if personal:
        body.pop("temperature", None)
        if key.provider == "gemini":
            body["generationConfig"].pop("temperature", None)
    attach_images(body, key.provider, images)
    headers["accept-encoding"] = "identity"
    extensions = None
    try:
        if personal:
            url, original = pinned_url(url)
            headers["host"] = original.netloc.decode()
            extensions = {"sni_hostname": original.host}
        data = asyncio.run(request_document(url, headers, body, idle_seconds=idle_seconds,
                                            response_seconds=response_seconds, trust_env=not personal,
                                            extensions=extensions, transport=transport))
        return decode_records(provider_content(data, key.provider, on_usage))
    except (httpx.TimeoutException, TimeoutError):
        raise JobError("DRAFT_PROVIDER_TIMEOUT", "The model took too long to respond. Try generating again.", terminal=True) from None
    except (httpx.HTTPError, OSError):
        raise JobError("LAYER_PROVIDER_FAILED", "Could not reach the model. Try generating again.", terminal=True) from None
    except (ValueError, KeyError, TypeError, IndexError, AttributeError, RecursionError):
        raise invalid_response() from None
