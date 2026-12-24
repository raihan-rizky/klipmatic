import httpx
import pytest

from app.crypto import ApiKeyRecord
from app.errors import JobError
from app.hyperframes import personal_stream as stream


@pytest.mark.parametrize("provider,events,total", [
    ("gemini", [{"candidates": [{"content": {"parts": [{"text": '{"type":"done"}'}]}}]}, {"usageMetadata": {"totalTokenCount": 25}}], 25),
    ("anthropic_compat", [{"type": "message_start", "message": {"usage": {"input_tokens": 12}}},
                          {"type": "content_block_delta", "delta": {"type": "text_delta", "text": '{"type":"done"}'}},
                          {"type": "message_delta", "usage": {"output_tokens": 5}}], 17),
    ("openai_compat", [{"choices": [{"delta": {"content": '{"type":"done"}'}}]}, {"usage": {"total_tokens": 9}}], 9),
])
def test_personal_dispatch(provider, events, total, monkeypatch):
    import json
    requests = []
    def handle(request):
        requests.append(request)
        return httpx.Response(200, headers={"content-type": "text/event-stream"},
                              text="".join("data: " + json.dumps(event) + "\n\n" for event in events))
    async_client = httpx.AsyncClient

    def client(*, transport, **kwargs):
        assert kwargs["trust_env"] is False
        return async_client(transport=httpx.MockTransport(handle), **kwargs)

    monkeypatch.setattr(stream.httpx, "AsyncClient", client)
    monkeypatch.setattr(stream.socket, "getaddrinfo", lambda *args, **kwargs: [(0, 0, 0, "", ("8.8.8.8", 443))])
    key = ApiKeyRecord("id", provider, "https://provider.example/v1", "Chosen", "fixture")
    usage = []
    assert list(stream.personal_records(key, "video", output_limit=100, on_usage=usage.append,
                                        idle_seconds=480, response_seconds=900)) == [{"type": "done"}]
    assert usage == [total]
    assert len(requests) == 1
    request = requests[0]
    assert request.extensions["timeout"]["read"] == 480
    assert request.url.host == "8.8.8.8" and request.headers["host"] == "provider.example"
    assert request.extensions["sni_hostname"] == "provider.example"
    if provider == "gemini":
        assert "/models/Chosen:" in request.url.path
        assert request.headers["x-goog-api-key"] == "fixture"
    else:
        assert json.loads(request.content)["model"] == "Chosen"


def test_non_public_endpoint_stops_before_dispatch(monkeypatch):
    monkeypatch.setattr(stream.socket, "getaddrinfo", lambda *args, **kwargs: [(0, 0, 0, "", ("127.0.0.1", 443))])
    with pytest.raises(JobError):
        stream.pinned_url("https://provider.example/v1")


def test_claimed_one_time_key_can_only_be_resolved_once(monkeypatch, tmp_path):
    from types import SimpleNamespace
    from unittest.mock import Mock
    grant = "00000000-0000-4000-8000-000000000001"
    conn = Mock()
    conn.execute.return_value.fetchone.return_value = (grant, "gemini", "https://example.test", "Chosen", None, None, None, None)
    monkeypatch.setattr(stream, "HANDOFF", tmp_path)
    monkeypatch.setenv("BYOK_MASTER_KEY", "fixture")
    monkeypatch.setattr(stream, "open_api_key", lambda *args: "fixture")
    (tmp_path / grant).write_text('{"encryptedKey":"fixture","keyIv":"fixture","keyTag":"fixture"}')
    job = SimpleNamespace(payload={"run_id":grant},user_id="owner")
    assert stream.load_personal_key(conn, job).model == "Chosen"
    assert not (tmp_path / grant).exists()
    with pytest.raises(JobError):
        stream.load_personal_key(conn, job)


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


def test_gemini_refusal_ends_attempt():
    with pytest.raises(JobError) as error:
        list(stream.native_text([{"promptFeedback": {"blockReason": "SAFETY"}}], "gemini", None))
    assert error.value.code == "CONTENT_BLOCKED"
