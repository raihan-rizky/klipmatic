"""Credential resolution and provider-native streaming for personally funded runs."""
import ipaddress
import json
import os
import re
import socket
import time
from pathlib import Path

import httpx

from app.crypto import ApiKeyRecord, open_api_key
from app.errors import JobError
from app.hyperframes.layer_stream import (
    PROVIDER_IDLE_SECONDS, PROVIDER_RESPONSE_SECONDS, output_chunks, records, storyboard_records, stream_response,
)
from app.hyperframes.reference_style import attach_images

HANDOFF = Path("/run/klipmatic-video-keys")


def key_error():
    return JobError("KEY_REQUIRED", "Select your API key again or retry with Luna.", terminal=True)


def load_personal_key(conn, job):
    row = conn.execute("""
        select a.id,a.provider,a.endpoint,a.model,a.saved_key,k.encrypted_key,k.key_iv,k.key_tag
        from video_key_actions a left join api_keys k on k.id=a.saved_key and k.user_id=a.owner_id
          and k.key_iv=a.key_version and k.provider=a.provider and k.base_url is not distinct from a.saved_endpoint
        where a.run_id=%s and a.owner_id=%s and a.dispatched_at is null
          and (a.saved_key is not null or a.expires_at>now())
    """, (job.payload["run_id"], job.user_id)).fetchone()
    if not row:
        raise key_error()
    grant, provider, endpoint, model, saved, ciphertext, iv, tag = row
    try:
        if not saved:
            path = HANDOFF / str(grant)
            sealed = json.loads(path.read_bytes())
            path.unlink()
            ciphertext, iv, tag = sealed["encryptedKey"], sealed["keyIv"], sealed["keyTag"]
        secret = open_api_key(ciphertext, iv, tag, os.environ["BYOK_MASTER_KEY"])
    except Exception:
        raise key_error() from None
    return ApiKeyRecord(str(grant), provider, endpoint, model, secret)


def sweep_handoffs(conn):
    if not HANDOFF.is_dir():
        return
    conn.execute("delete from video_key_actions where run_id is null and expires_at<=now()")
    paths = [p for p in HANDOFF.iterdir() if re.fullmatch(r"[0-9a-f-]{36}", p.name)]
    if not paths:
        return
    live = conn.execute("""
        select a.id::text from video_key_actions a left join generation_usage u on u.run_id=a.run_id
        where a.id=any(%s::uuid[]) and a.expires_at>now() and a.dispatched_at is null
          and coalesce(u.status,'held')='held'
    """, ([p.name for p in paths],)).fetchall()
    keep = {row[0] for row in live}
    # Allow a concurrent web request to finish recording a newly staged file.
    cutoff = time.time() - 30
    for path in paths:
        try:
            if path.name not in keep and path.stat().st_mtime < cutoff:
                path.unlink(missing_ok=True)
        except FileNotFoundError:
            continue


def pinned_url(url):
    target = httpx.URL(url)
    if target.scheme != "https" or target.userinfo or not target.host:
        raise key_error()
    ips = [ipaddress.ip_address(info[4][0]) for info in socket.getaddrinfo(target.host, target.port or 443, type=socket.SOCK_STREAM)]
    if not ips or any(not ip.is_global or ip.is_multicast or getattr(ip, "ipv4_mapped", None)
                      or (ip.version == 6 and (ip not in ipaddress.ip_network("2000::/3") or ip.sixtofour or ip.teredo)) for ip in ips):
        raise key_error()
    return target.copy_with(host=str(ips[0])), target


def native_text(events, provider, usage):
    input_tokens = 0
    for event in events:
        if event.get("error") or event.get("type") == "error":
            raise JobError("LAYER_PROVIDER_FAILED", "Provider stopped generation.", terminal=True)
        if provider == "gemini":
            total = event.get("usageMetadata", {}).get("totalTokenCount")
            if usage and isinstance(total, int) and total > 0:
                usage(total)
            if event.get("promptFeedback", {}).get("blockReason"):
                raise JobError("CONTENT_BLOCKED", "The provider declined this prompt.", terminal=True)
            for candidate in event.get("candidates", [])[:1]:
                if candidate.get("finishReason") not in (None, "STOP"):
                    raise JobError("LAYER_STREAM_INCOMPLETE", "The provider stopped before the scene was complete.", terminal=True)
                for part in candidate.get("content", {}).get("parts", []):
                    if not part.get("thought") and isinstance(part.get("text"), str):
                        yield part["text"]
        elif event.get("type") == "message_start":
            initial = event["message"].get("usage", {})
            input_tokens = sum(initial.get(k, 0) for k in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"))
        elif event.get("type") == "content_block_delta" and event.get("delta", {}).get("type") == "text_delta":
            yield event["delta"]["text"]
        elif event.get("type") == "message_delta":
            output = event.get("usage", {}).get("output_tokens")
            if usage and isinstance(output, int):
                usage(input_tokens + output)
            if event.get("delta", {}).get("stop_reason") in ("max_tokens", "refusal"):
                raise JobError("LAYER_STREAM_INCOMPLETE", "The provider stopped before the scene was complete.", terminal=True)


def bounded_lines(response, chunks):
    if response.headers.get("content-encoding", "identity").lower() != "identity":
        raise ValueError("Unexpected stream encoding")
    pending = b""
    size = 0
    for chunk in chunks:
        size += len(chunk)
        if size > 8 * 1024 * 1024:
            raise ValueError("Stream limit")
        lines = (pending + chunk).split(b"\n")
        pending = lines.pop()
        if len(pending) > 1024 * 1024:
            raise ValueError("Frame limit")
        for line in lines:
            yield line.rstrip(b"\r").decode("utf-8")
    if pending:
        yield pending.rstrip(b"\r").decode("utf-8")


def events(lines):
    data = []
    for line in lines:
        if line.startswith("data:"):
            data.append(line[5:].lstrip())
        elif not line and data:
            yield json.loads("\n".join(data))
            data.clear()


def personal_records(key, prompt, *, output_limit, on_usage, on_text=None, multiline_objects=False, effort=None, images=(),
                     idle_seconds=PROVIDER_IDLE_SECONDS, response_seconds=PROVIDER_RESPONSE_SECONDS):
    headers = {"Accept-Encoding": "identity"}
    if key.provider == "gemini":
        if not re.fullmatch(r"[\w.-]+", key.model):
            raise key_error()
        url = f"{key.base_url}/models/{key.model}:streamGenerateContent?alt=sse"
        headers["x-goog-api-key"] = key.secret
        body = {"contents": [{"parts": [{"text": prompt}]}], "generationConfig": {"maxOutputTokens": output_limit}}
    else:
        body = {"model": key.model, "stream": True, "messages": [{"role": "user", "content": prompt}], "max_tokens": output_limit}
        if key.provider == "anthropic_compat":
            url = key.base_url + "/messages"
            headers.update({"x-api-key": key.secret, "anthropic-version": "2023-06-01"})
        else:
            url = key.base_url + "/chat/completions"
            headers["Authorization"] = "Bearer " + key.secret
            if httpx.URL(key.base_url).host == "api.openai.com":
                body["max_completion_tokens"] = body.pop("max_tokens")
                body["stream_options"] = {"include_usage": True}
    attach_images(body, key.provider, images)
    try:
        pinned, original = pinned_url(url)
        headers["Host"] = original.netloc.decode()
        with stream_response(pinned, headers, body, idle_seconds=idle_seconds, response_seconds=response_seconds,
                             trust_env=False, extensions={"sni_hostname": original.host}) as (response, iterate):
            if images and response.status_code in (400, 415, 422):
                raise JobError("LAYER_PROVIDER_FAILED", "Choose a model that accepts the style reference images.", terminal=True)
            if response.status_code != 200 or "text/event-stream" not in response.headers.get("content-type", ""):
                raise JobError("LAYER_PROVIDER_FAILED", "Check the selected model and your provider balance.", terminal=True)
            lines = bounded_lines(response, iterate(response.aiter_bytes()))
            chunks = (output_chunks(response, lines, on_usage=on_usage) if key.provider == "openai_compat"
                      else native_text(events(lines), key.provider, on_usage))

            def observed():
                first = True
                for chunk in chunks:
                    if first and chunk.strip() and on_text:
                        on_text()
                        first = False
                    yield chunk

            try:
                yield from (storyboard_records if multiline_objects else records)(observed())
            except GeneratorExit:
                try:
                    for _ in chunks:
                        pass
                except (httpx.TimeoutException, TimeoutError):
                    pass
                raise
    except (httpx.TimeoutException, TimeoutError):
        raise JobError("LAYER_STREAM_INCOMPLETE", "Provider response timed out. Ready layers are saved.", terminal=True) from None
    except (httpx.HTTPError, OSError, ValueError, KeyError, TypeError, AttributeError):
        raise JobError("LAYER_STREAM_INCOMPLETE", "Provider response interrupted. Ready layers are saved.", terminal=True) from None
