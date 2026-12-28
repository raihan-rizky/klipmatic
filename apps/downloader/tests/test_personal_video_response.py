import json

import httpx
import pytest

from app.crypto import ApiKeyRecord
from app.errors import JobError
from app.hyperframes import personal_keys as keys
from app.hyperframes.layer_response import provider_records


RECORDS = [{"type": "layer", "layer": {"id": "title"}}]
CONTENT = json.dumps({"records": RECORDS})


@pytest.mark.parametrize("provider,payload,total", [
    ("gemini", {"candidates": [{"finishReason": "STOP", "content": {"parts": [
        {"thought": True, "text": "internal"}, {"text": CONTENT},
    ]}}], "usageMetadata": {"totalTokenCount": 25}}, 25),
    ("anthropic_compat", {"content": [{"type": "thinking", "thinking": "internal"}, {"type": "text", "text": CONTENT}],
                          "stop_reason": "end_turn", "usage": {"input_tokens": 12, "output_tokens": 5}}, 17),
    ("openai_compat", {"choices": [{"finish_reason": "stop", "message": {"content": CONTENT}}],
                       "usage": {"total_tokens": 9}}, 9),
])
def test_personal_dispatch_uses_one_complete_response(provider, payload, total, monkeypatch):
    requests = []

    def handle(request):
        requests.append(request)
        return httpx.Response(200, json=payload)

    monkeypatch.setattr(keys.socket, "getaddrinfo", lambda *args, **kwargs: [(0, 0, 0, "", ("8.8.8.8", 443))])
    key = ApiKeyRecord("id", provider, "https://provider.example/v1", "Chosen", "fixture")
    usage = []
    assert provider_records(key, "video", personal=True, output_limit=2048, on_usage=usage.append,
                            idle_seconds=480, response_seconds=900, transport=httpx.MockTransport(handle)) == RECORDS
    assert usage == [total]
    request, = requests
    assert request.extensions["timeout"]["read"] == 480
    assert request.url.host == "8.8.8.8" and request.headers["host"] == "provider.example"
    assert request.extensions["sni_hostname"] == "provider.example"
    assert not json.loads(request.content).get("stream")
    if provider == "gemini":
        assert request.url.path.endswith("/models/Chosen:generateContent")
        assert request.headers["x-goog-api-key"] == "fixture"
    else:
        assert json.loads(request.content)["model"] == "Chosen"


def test_non_public_endpoint_stops_before_dispatch(monkeypatch):
    monkeypatch.setattr(keys.socket, "getaddrinfo", lambda *args, **kwargs: [(0, 0, 0, "", ("127.0.0.1", 443))])
    with pytest.raises(JobError):
        keys.pinned_url("https://provider.example/v1")


def test_claimed_one_time_key_can_only_be_resolved_once(monkeypatch, tmp_path):
    from types import SimpleNamespace
    from unittest.mock import Mock
    grant = "00000000-0000-4000-8000-000000000001"
    conn = Mock()
    conn.execute.return_value.fetchone.return_value = (grant, "gemini", "https://example.test", "Chosen", None, None, None, None)
    monkeypatch.setattr(keys, "HANDOFF", tmp_path)
    monkeypatch.setenv("BYOK_MASTER_KEY", "fixture")
    monkeypatch.setattr(keys, "open_api_key", lambda *args: "fixture")
    (tmp_path / grant).write_text('{"encryptedKey":"fixture","keyIv":"fixture","keyTag":"fixture"}')
    job = SimpleNamespace(payload={"run_id":grant},user_id="owner")
    assert keys.load_personal_key(conn, job).model == "Chosen"
    assert not (tmp_path / grant).exists()
    with pytest.raises(JobError):
        keys.load_personal_key(conn, job)


def test_crash_recovery_requires_a_new_personal_confirmation(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import Mock
    from app.hyperframes import metering
    conn = Mock()
    reserved = Mock()
    reserved.fetchone.return_value = ("origin", True, 1000000, False, 600, 1200)
    already_dispatched = Mock()
    already_dispatched.fetchone.return_value = None
    conn.execute.side_effect = [reserved, already_dispatched]
    monkeypatch.setattr(metering, "assert_lease", lambda *_: None)
    with pytest.raises(JobError) as error:
        metering.reserve_call(conn, SimpleNamespace(user_id="owner", payload={"run_id":"run"}), "prompt", personal=True)
    assert error.value.code == "KEY_REQUIRED"
    conn.rollback.assert_called_once()
    conn.commit.assert_not_called()



def test_gemini_refusal_ends_attempt(monkeypatch):
    monkeypatch.setattr(keys.socket, "getaddrinfo", lambda *args, **kwargs: [(0, 0, 0, "", ("8.8.8.8", 443))])
    key = ApiKeyRecord("id", "gemini", "https://provider.example/v1", "Chosen", "fixture")
    transport = httpx.MockTransport(lambda _: httpx.Response(200, json={"promptFeedback": {"blockReason": "SAFETY"}}))
    with pytest.raises(JobError) as error:
        provider_records(key, "prompt", personal=True, transport=transport)
    assert error.value.code == "CONTENT_BLOCKED"
