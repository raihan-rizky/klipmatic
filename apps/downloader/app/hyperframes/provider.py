from app.crypto import ApiKeyRecord
from app.errors import JobError
from app.providers.llm import nine_router_key_from_env


def hyperframe_provider() -> ApiKeyRecord:
    key = nine_router_key_from_env()
    if key is None:
        raise JobError("HYPERFRAMES_PROVIDER_CONFIG", "Konfigurasi layanan Hyperframes belum lengkap.", terminal=True)
    return key
