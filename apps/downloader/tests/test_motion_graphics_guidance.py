import pytest

from app.hyperframes.layer_generation import prompt_for
from app.hyperframes.prompt import build_prompt


REVISION = "229022ebca76972e119e36ada23a1648d51665ab"
OPENMOTION_REVISION = "8f550c3a371f972ac4987dd47ed0456ebde275cf"
PORTRAIT = {"width": 1080, "height": 1920, "duration": 15, "fps": 30}


@pytest.mark.parametrize("mode", ["scene", "preset", "resume", "new", "change", "legacy", "repair"])
def test_every_motion_graphics_prompt_uses_the_pack(mode):
    draft = {"prompt": "Tunjukkan cara mendekati kucing.", "output": PORTRAIT}
    if mode in ("legacy", "repair"):
        prompt = build_prompt(draft, None, [], diagnostics="Text collided." if mode == "repair" else None)
        assert 'Return ONLY one JSON object' in prompt
    else:
        run = {"mode": "scene" if mode in ("preset", "resume") else mode, "prompt": draft["prompt"]}
        slots = {"title": {"id": "title", "kind": "text"}} if mode != "scene" else {}
        prompt = prompt_for(run, {"output": PORTRAIT, "layers": []}, draft, None, None, slots, [], [])
        assert '"type":"estimate"' in prompt
        assert "newline-delimited JSON" in prompt

    assert prompt.count(REVISION) == 1
    assert prompt.count(OPENMOTION_REVISION) == 1
    assert "visible state change" in prompt and "through each cut" in prompt
    for instruction in ("first three seconds", "one focal point", "hold", "supplied names", "middle of each scene", "y=360–1420"):
        assert instruction in prompt


def test_layer_edit_guidance_stays_within_the_selected_scope():
    output = {**PORTRAIT, "width": 1920, "height": 1080}
    prompt = prompt_for({"mode": "change", "prompt": "Set the title in navy."}, {"output": output, "layers": []},
                        {}, None, None, {"title": {"id": "title", "kind": "text"}}, [], [])
    assert "Apply these rules only to the requested layer" in prompt
    assert "y=360–1420" not in prompt
