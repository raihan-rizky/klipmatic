import os
from urllib.parse import urlsplit

import psycopg

from app.crypto import ApiKeyRecord, find_api_key
from app.errors import JobError
from app.providers.llm import nebius_key_from_env

ROUTER_ID = "env:9router"


def hyperframe_provider(conn: psycopg.Connection, user_id: str) -> ApiKeyRecord:
    selected = nebius_key_from_env() or find_api_key(conn, user_id)
    if selected is not None:
        return selected

    secret = os.environ.get("HYPERFRAMES_9ROUTER_API_KEY", "").strip()
    base = os.environ.get("HYPERFRAMES_9ROUTER_BASE_URL", "").strip()
    model = os.environ.get("HYPERFRAMES_9ROUTER_MODEL", "").strip()
    if not any((secret, base, model)):
        raise JobError("BYOK_INVALID", "Simpan API key untuk membuat video.", terminal=True)
    try:
        url = urlsplit(base)
        valid_url = url.scheme in ("http", "https") and url.hostname and not (
            url.username or url.password or url.query or url.fragment
        )
        _ = url.port  # Check the port before a dispatch is recorded.
    except ValueError:
        valid_url = False
    if not (secret and model and valid_url):
        raise JobError("HYPERFRAMES_PROVIDER_CONFIG", "Konfigurasi layanan Hyperframes belum lengkap.", terminal=True)
    return ApiKeyRecord(ROUTER_ID, "openai_compat", base.rstrip("/"), model, secret)
