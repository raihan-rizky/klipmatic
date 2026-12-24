from __future__ import annotations

import asyncio
import logging
import os
import time
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

import httpx

from app.crypto import ApiKeyRecord
from app.errors import JobError
from app.observability import elapsed_ms, emit
from app.source_errors import retry_after

log = logging.getLogger(__name__)

GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta"
ANTHROPIC_BASE = "https://api.anthropic.com/v1"
NEBIUS_BASE = "https://api.tokenfactory.nebius.com/v1"
NEBIUS_DEFAULT_MODEL = "meta-llama/Llama-3.3-70B-Instruct"
NINE_ROUTER_MODEL = "cx/gpt-6-luna"
MAX_OUTPUT_TOKENS = 8192
TEMPERATURE = 0.4


@dataclass(frozen=True)
class GenerationSettings:
    max_output_tokens: int = 16384
    temperature: float = 0.6
    reasoning_effort: str | None = None

    def __post_init__(self):
        if not 1024 <= self.max_output_tokens <= 32768 or not 0 <= self.temperature <= 1:
            raise ValueError("Invalid composition generation settings")


def nebius_key_from_env(
    env: Mapping[str, str] | None = None,
) -> ApiKeyRecord | None:
    """Membuat credential server-side LLM dari environment.

    LLM_* adalah konfigurasi provider aktif. NEBIUS_* dipertahankan sebagai
    fallback kompatibilitas agar deployment lama tidak langsung rusak.
    """
    source = env if env is not None else os.environ
    legacy_nebius = bool(source.get("NEBIUS_API_KEY") and not source.get("LLM_API_KEY"))
    secret = (source.get("LLM_API_KEY") or source.get("NEBIUS_API_KEY") or "").strip()
    if not secret:
        return None
    base_url = (
        source.get("LLM_BASE_URL")
        or source.get("NEBIUS_BASE_URL")
        or NEBIUS_BASE
    ).strip() or NEBIUS_BASE
    model = (
        source.get("LLM_MODEL")
        or source.get("NEBIUS_MODEL")
        or NEBIUS_DEFAULT_MODEL
    ).strip() or NEBIUS_DEFAULT_MODEL
    return ApiKeyRecord(
        id="env:nebius" if legacy_nebius else "env:llm",
        provider="openai_compat",
        base_url=base_url,
        model=model,
        secret=secret,
    )


def nine_router_key_from_env(
    env: Mapping[str, str] | None = None,
) -> ApiKeyRecord | None:
    """Return the pinned server-side 9Router GPT-6 Luna credential if valid."""
    source = env if env is not None else os.environ
    secret = (source.get("HYPERFRAMES_9ROUTER_API_KEY") or "").strip()
    base_url = (source.get("HYPERFRAMES_9ROUTER_BASE_URL") or "").strip()
    if not secret or not base_url:
        return None
    try:
        url = urlsplit(base_url)
        valid_url = url.scheme in ("http", "https") and url.hostname and not (
            url.username or url.password or url.query or url.fragment
        )
        _ = url.port
    except ValueError:
        valid_url = False
    if not valid_url:
        return None
    return ApiKeyRecord(
        id="env:9router",
        provider="openai_compat",
        base_url=base_url.rstrip("/"),
        model=NINE_ROUTER_MODEL,
        secret=secret,
    )


def _request(key: ApiKeyRecord, prompt: str, settings: GenerationSettings | None = None) -> tuple[str, dict[str, str], dict[str, Any]]:
    """Menyusun URL, header, dan body untuk provider yang dipilih user."""
    temperature = settings.temperature if settings else TEMPERATURE
    max_tokens = settings.max_output_tokens if settings else MAX_OUTPUT_TOKENS
    if key.provider == "gemini":
        base = (key.base_url or GEMINI_BASE).rstrip("/")
        return (
            f"{base}/models/{key.model}:generateContent",
            {"x-goog-api-key": key.secret, "content-type": "application/json"},
            {
                "contents": [{"parts": [{"text": prompt}]}],
                "generationConfig": {
                    "temperature": temperature,
                    "maxOutputTokens": max_tokens,
                    "responseMimeType": "application/json",
                },
            },
        )

    if key.provider == "openai_compat":
        if not key.base_url:
            raise JobError(
                "BYOK_INVALID", "base_url wajib diisi untuk openai_compat", terminal=True
            )
        payload = {
            "model": key.model,
            "messages": [{"role": "user", "content": prompt}],
            "temperature": temperature,
            "max_tokens": max_tokens,
            "response_format": {"type": "json_object"},
        }
        if settings and settings.reasoning_effort:
            payload["reasoning_effort"] = settings.reasoning_effort
        return (
            f"{key.base_url.rstrip('/')}/chat/completions",
            {"authorization": f"Bearer {key.secret}", "content-type": "application/json"},
            payload,
        )

    if key.provider == "anthropic_compat":
        base = (key.base_url or ANTHROPIC_BASE).rstrip("/")
        return (
            f"{base}/messages",
            {
                "x-api-key": key.secret,
                "anthropic-version": "2023-06-01",
                "content-type": "application/json",
            },
            {
                "model": key.model,
                "max_tokens": max_tokens,
                "temperature": temperature,
                "messages": [{"role": "user", "content": prompt}],
            },
        )

    raise JobError("BYOK_INVALID", f"provider tidak dikenal: {key.provider}", terminal=True)


def _extract_text(provider: str, body: dict[str, Any]) -> str:
    """Mengambil teks dari tiga bentuk respons yang berbeda.

    Semua akses dibungkus: respons yang dihentikan safety filter membalas 200
    tanpa isi, dan pengaksesan indeks secara langsung akan melempar IndexError
    yang berujung ke kode INTERNAL alih-alih pesan yang berguna bagi user.
    """
    try:
        if provider == "gemini":
            return body["candidates"][0]["content"]["parts"][0]["text"]
        if provider == "openai_compat":
            return body["choices"][0]["message"]["content"]
        if provider == "anthropic_compat":
            return "".join(
                block["text"] for block in body["content"] if block.get("type") == "text"
            )
    except (KeyError, IndexError, TypeError):
        pass
    raise JobError("LLM_BAD_OUTPUT", f"respons {provider} tidak memuat teks", terminal=False)


class LlmResponse(str):
    def __new__(cls, text: str, usage: dict):
        result = super().__new__(cls, text)
        result.usage = usage
        return result


async def _post_analysis(url: str, headers: dict[str, str], payload: dict[str, Any], timeout: float) -> httpx.Response:
    async with asyncio.timeout(timeout):
        async with httpx.AsyncClient(timeout=timeout) as client:
            return await client.post(url, headers=headers, json=payload)


def call_llm(key: ApiKeyRecord, prompt: str, *, http: httpx.Client | None = None,
             settings: GenerationSettings | None = None, analysis_timeout: float | None = None) -> str:
    """Memanggil provider LLM milik user dan mengembalikan teks mentahnya.

    Badan respons error sengaja tidak pernah disertakan ke pesan exception:
    sebagian gateway memantulkan kembali kredensial di dalamnya.
    """
    url, headers, payload = _request(key, prompt, settings)
    started = time.monotonic()
    try:
        if http is not None:
            timeout = 180 if analysis_timeout is None else analysis_timeout
            resp = http.post(url, headers=headers, json=payload, timeout=timeout)
        elif analysis_timeout is not None:
            resp = asyncio.run(_post_analysis(url, headers, payload, analysis_timeout))
        else:
            with httpx.Client(timeout=180) as client:
                resp = client.post(url, headers=headers, json=payload, timeout=180)
    except Exception as error:
        emit(
            log,
            "provider.request.failed",
            level=logging.ERROR,
            provider=key.provider,
            operation="generate",
            error_code="TRANSPORT",
            error_class=type(error).__name__,
            duration_ms=elapsed_ms(started),
        )
        raise

    if resp.status_code in (401, 403) or (resp.status_code == 429 and analysis_timeout is None):
        error = JobError(
            "BYOK_INVALID",
            f"provider {key.provider} menolak kredensial (HTTP {resp.status_code})",
            terminal=True,
        )
        emit(
            log,
            "provider.request.failed",
            level=logging.WARNING,
            provider=key.provider,
            operation="generate",
            status_code=resp.status_code,
            error_code=error.code,
            duration_ms=elapsed_ms(started),
        )
        raise error
    if resp.status_code != 200:
        error = JobError(
            "LLM_BAD_OUTPUT",
            f"provider {key.provider} membalas HTTP {resp.status_code}",
            terminal=False,
            http_status=resp.status_code,
            retry_after=retry_after(resp.headers.get("Retry-After")) if analysis_timeout is not None else None,
        )
        emit(
            log,
            "provider.request.failed",
            level=logging.WARNING,
            provider=key.provider,
            operation="generate",
            status_code=resp.status_code,
            error_code=error.code,
            duration_ms=elapsed_ms(started),
        )
        raise error

    try:
        body = resp.json()
        if settings:
            finish = (body.get("choices") or [{}])[0].get("finish_reason") if key.provider == "openai_compat" else (body.get("candidates") or [{}])[0].get("finishReason") if key.provider == "gemini" else body.get("stop_reason")
            if finish in ("length", "MAX_TOKENS", "max_tokens"):
                raise JobError("LLM_TRUNCATED", "The composition response exceeded the model output limit.", terminal=False)
        text = _extract_text(key.provider, body)
    except JobError as error:
        emit(
            log,
            "provider.request.failed",
            level=logging.WARNING,
            provider=key.provider,
            operation="generate",
            status_code=resp.status_code,
            error_code=error.code,
            duration_ms=elapsed_ms(started),
        )
        raise
    except (ValueError, TypeError, AttributeError) as error:
        raise JobError("LLM_BAD_OUTPUT", "The provider returned an invalid response.", terminal=False) from error
    if not isinstance(text, str) or not text.strip():
        error = JobError(
            "LLM_BAD_OUTPUT", f"respons {key.provider} kosong", terminal=False
        )
        emit(
            log,
            "provider.request.failed",
            level=logging.WARNING,
            provider=key.provider,
            operation="generate",
            status_code=resp.status_code,
            error_code=error.code,
            duration_ms=elapsed_ms(started),
        )
        raise error
    emit(
        log,
        "provider.request.completed",
        provider=key.provider,
        operation="generate",
        status_code=resp.status_code,
        result_count=len(text),
        duration_ms=elapsed_ms(started),
    )
    reported = body.get("usageMetadata" if key.provider == "gemini" else "usage") or {}
    fields = ("prompt_tokens", "completion_tokens", "total_tokens", "input_tokens", "output_tokens", "promptTokenCount", "candidatesTokenCount", "totalTokenCount", "cost", "total_cost", "cost_usd")
    usage = {name: reported[name] for name in fields if isinstance(reported.get(name), (int, float)) and not isinstance(reported.get(name), bool) and 0 <= reported[name] < 1e15} if isinstance(reported, dict) else {}
    return LlmResponse(text, usage)
