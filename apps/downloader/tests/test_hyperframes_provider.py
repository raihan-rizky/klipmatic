import pytest

from app.crypto import ApiKeyRecord
from app.errors import JobError


@pytest.fixture
def router(monkeypatch):
    from app.hyperframes import provider

    for name in ("LLM_API_KEY", "NEBIUS_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("HYPERFRAMES_9ROUTER_API_KEY", "fixture-router-key")
    monkeypatch.setenv("HYPERFRAMES_9ROUTER_BASE_URL", "http://router.test/v1")
    monkeypatch.setenv("HYPERFRAMES_9ROUTER_MODEL", "fixture-model")
    monkeypatch.setattr(provider, "find_api_key", lambda *_: None)
    return provider


def test_new_owner_uses_complete_router_configuration(router):
    key = router.hyperframe_provider(None, "owner")
    assert (key.id, key.provider, key.base_url, key.model) == (
        "env:9router", "openai_compat", "http://router.test/v1", "fixture-model"
    )
    assert key.secret == "fixture-router-key"
    assert key.secret not in repr(key)


def test_explicit_operator_then_owner_then_default(router, monkeypatch):
    personal = ApiKeyRecord("owner-key", "gemini", None, "gemini", "fixture")
    monkeypatch.setattr(router, "find_api_key", lambda *_: personal)
    assert router.hyperframe_provider(None, "owner") is personal
    monkeypatch.setenv("NEBIUS_API_KEY", "legacy-fixture")
    assert router.hyperframe_provider(None, "owner").id == "env:nebius"
    monkeypatch.setenv("LLM_API_KEY", "operator-fixture")
    assert router.hyperframe_provider(None, "owner").id == "env:llm"


@pytest.mark.parametrize("name", ["API_KEY", "BASE_URL", "MODEL"])
def test_partial_router_config_fails_before_dispatch(router, monkeypatch, name):
    monkeypatch.delenv("HYPERFRAMES_9ROUTER_" + name)
    with pytest.raises(JobError) as error:
        router.hyperframe_provider(None, "owner")
    assert error.value.code == "HYPERFRAMES_PROVIDER_CONFIG"


def test_failed_personal_key_lookup_is_not_missing(router, monkeypatch):
    def broken_key(*_):
        raise JobError("INTERNAL", "failed to decrypt")
    monkeypatch.setattr(router, "find_api_key", broken_key)
    with pytest.raises(JobError, match="failed to decrypt"):
        router.hyperframe_provider(None, "owner")
