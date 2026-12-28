"""Credential resolution for personally funded generation."""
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
