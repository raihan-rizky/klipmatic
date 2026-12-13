import os
from urllib.parse import urlsplit

from app.crypto import ApiKeyRecord
from app.errors import JobError


def hyperframe_provider() -> ApiKeyRecord:
    secret = os.environ.get("HYPERFRAMES_9ROUTER_API_KEY", "").strip()
    base = os.environ.get("HYPERFRAMES_9ROUTER_BASE_URL", "").strip()
    try:
        url = urlsplit(base)
        valid_url = url.scheme in ("http", "https") and url.hostname and not (
            url.username or url.password or url.query or url.fragment
        )
        _ = url.port  # Check the port before a dispatch is recorded.
    except ValueError:
        valid_url = False
    if not (secret and valid_url):
        raise JobError("HYPERFRAMES_PROVIDER_CONFIG", "Konfigurasi layanan Hyperframes belum lengkap.", terminal=True)
    return ApiKeyRecord("env:9router", "openai_compat", base.rstrip("/"), "cx/gpt-6-luna", secret)
