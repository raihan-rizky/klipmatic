import base64
import hashlib
import hmac
import json
import os
import secrets
import sys
import time
from pathlib import Path


ORIGIN = "https://klipmatic-dev.abyte.my.id"


def jwt_component(data):
    encoded = json.dumps(data, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(encoded).decode().rstrip("=")


def anon_key(signing_secret):
    now = int(time.time())
    header = jwt_component({"alg": "HS256", "typ": "JWT"})
    claims = jwt_component({
        "iss": "supabase",
        "role": "anon",
        "iat": now,
        "exp": now + 10 * 365 * 24 * 60 * 60,
    })
    message = f"{header}.{claims}"
    signed = hmac.digest(signing_secret.encode(), message.encode(), hashlib.sha256)
    signature = base64.urlsafe_b64encode(signed).decode().rstrip("=")
    return f"{message}.{signature}"


def main():
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python3 deploy/init-dev-web.py PATH_TO_DEV_ENV")

    location = Path(sys.argv[1])
    jwt_secret = secrets.token_hex(32)
    values = {
        "APP_URL": ORIGIN,
        "SUPABASE_PUBLIC_URL": ORIGIN,
        "R2_PUBLIC_ENDPOINT": ORIGIN,
        "POSTGRES_PASSWORD": secrets.token_hex(24),
        "JWT_SECRET": jwt_secret,
        "SUPABASE_ANON_KEY": anon_key(jwt_secret),
        "MINIO_ACCESS_KEY": secrets.token_hex(12),
        "MINIO_SECRET_KEY": secrets.token_hex(24),
        "REALTIME_DB_ENC_KEY": secrets.token_hex(8),
        "REALTIME_SECRET_KEY_BASE": secrets.token_hex(64),
        "REALTIME_RELEASE_COOKIE": secrets.token_hex(32),
        "BYOK_MASTER_KEY": base64.b64encode(secrets.token_bytes(32)).decode(),
    }

    def open_private(path, flags):
        return os.open(path, flags, 0o600)

    with open(location, "x", encoding="utf-8", opener=open_private) as env_file:
        for key, value in values.items():
            env_file.write(f"{key}={value}\n")


if __name__ == "__main__":
    main()
