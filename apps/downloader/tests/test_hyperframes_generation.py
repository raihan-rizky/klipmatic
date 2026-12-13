import json

import pytest

from app.errors import JobError
from app.hyperframes.contract import validate_generation_response, bundle_hash
from app.hyperframes.prompt import build_prompt
from app.providers.llm import GenerationSettings, _request
from app.crypto import ApiKeyRecord

OUTPUT = {"width": 1080, "height": 1920, "fps": 30, "duration": 15}


def response(**changes):
    return json.dumps({"version": 1, "files": {"index.html": "<html></html>"}, "output": OUTPUT, **changes})


@pytest.mark.parametrize("text", ["", "```json\n{}\n```", '{"files":', "[]", response(output={**OUTPUT, "duration": 30}), response(files={"../index.html": "bad"}), response(files={"index.html": "x" * (256 * 1024 + 1)})])
def test_invalid_generated_output_is_rejected(text):
    with pytest.raises(JobError):
        validate_generation_response(text, OUTPUT)


def test_response_keeps_requested_output_and_does_not_accept_model_assets():
    result = validate_generation_response(response(), OUTPUT)
    assert result["output"] == OUTPUT
    assert result["assets"] == []
    assert bundle_hash(result) == bundle_hash({**result, "files": dict(reversed(list(result["files"].items())))})
    with pytest.raises(JobError):
        validate_generation_response(response(assets=[{"path": "https://remote.test/image.png"}]), OUTPUT)


def test_prompt_includes_frozen_style_and_base_source_as_data():
    prompt = build_prompt({"prompt": "Coffee, in Indonesian", "output": OUTPUT}, {"name": "BlockFrame", "guidance": "Use cream, pink, and black borders."}, [], {"files": {"index.html": "saved source"}}, "Missing image")
    assert "Coffee, in Indonesian" in prompt
    assert "black borders" in prompt
    assert "saved source" in prompt
    assert "Missing image" in prompt
    assert "__timelines" in prompt
    assert "runtime/" in prompt


def test_generation_provider_settings_do_not_change_existing_analysis_defaults():
    key = ApiKeyRecord(id="env:llm", provider="openai_compat", base_url="https://provider.example/v1", model="model", secret="not-a-real-key")
    original = _request(key, "existing analysis")[2]
    generated = _request(key, "composition", GenerationSettings(max_output_tokens=12000, temperature=0.6, reasoning_effort="max"))[2]
    assert original["max_tokens"] == 8192
    assert original["temperature"] == 0.4
    assert "reasoning_effort" not in original
    assert generated["max_tokens"] == 12000
    assert generated["temperature"] == 0.6
    assert generated["reasoning_effort"] == "max"
