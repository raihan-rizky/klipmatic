import pytest

from app.errors import JobError
from app.hyperframes.provider import hyperframe_provider


@pytest.fixture
def router(monkeypatch):
    monkeypatch.setenv("HYPERFRAMES_9ROUTER_API_KEY", "fixture-router-key")
    monkeypatch.setenv("HYPERFRAMES_9ROUTER_BASE_URL", "http://router.test/v1/")


def test_hyperframes_pins_luna_even_with_other_models_configured(router, monkeypatch):
    monkeypatch.setenv("HYPERFRAMES_9ROUTER_MODEL", "previous-router-model")
    monkeypatch.setenv("LLM_API_KEY", "other-key")
    monkeypatch.setenv("LLM_MODEL", "other-model")
    monkeypatch.setenv("NEBIUS_API_KEY", "legacy-key")

    key = hyperframe_provider()
    assert (key.id, key.provider, key.base_url, key.model) == (
        "env:9router", "openai_compat", "http://router.test/v1", "cx/gpt-6-luna"
    )
    assert key.secret == "fixture-router-key"
    assert key.secret not in repr(key)


@pytest.mark.parametrize("name", ["API_KEY", "BASE_URL"])
def test_missing_router_configuration_fails_before_dispatch(router, monkeypatch, name):
    monkeypatch.delenv("HYPERFRAMES_9ROUTER_" + name)
    monkeypatch.setenv("LLM_API_KEY", "other-key")
    with pytest.raises(JobError) as failure:
        hyperframe_provider()
    assert failure.value.code == "HYPERFRAMES_PROVIDER_CONFIG"


@pytest.mark.parametrize("url", ["file:///router", "http://router.test:bad/v1", "http://router.test/v1?key=test"])
def test_invalid_router_url_is_rejected(router, monkeypatch, url):
    monkeypatch.setenv("HYPERFRAMES_9ROUTER_BASE_URL", url)
    with pytest.raises(JobError) as failure:
        hyperframe_provider()
    assert failure.value.code == "HYPERFRAMES_PROVIDER_CONFIG"
