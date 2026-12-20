"""Offline provider transcripts replayed at the same worker entry point as a guest job."""
import json
import os
from pathlib import Path

import pytest

from tests.test_brief_planner import REQUEST, run_brief


FIXTURES = json.loads((Path(__file__).parent / "fixtures/first_drafts.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("fixture", FIXTURES, ids=lambda f: f["id"])
def test_first_draft_replay(conn, monkeypatch, tmp_path, fixture):
    expected, output = fixture["expected"], fixture["output"]
    request = {**REQUEST, "prompt": fixture["prompt"], "soundEffects": "soundId" in expected}
    (doc, state), error, prompts = run_brief(conn, monkeypatch, [fixture["records"]], request, output=output)
    assert error is None and state == "ready" and len(prompts) == 1, (error, prompts[-1][-250:])
    groups, layers = doc["groups"], doc["layers"]
    ranges = [[group["start"], group["end"]] for group in groups]
    assert ranges[-1][1] == output["duration"] * output["fps"]
    assert [layer["text"] for layer in layers if layer["kind"] == "text"] == expected["titles"]
    if "ranges" in expected:
        assert ranges == expected["ranges"]
    by_id = {layer["id"]: layer for layer in layers}
    def part(scene, key):
        return by_id[f"scene-{scene}-{key}"]
    if fixture["id"] == "kopi-pagi":
        assert len(doc["sceneTransitions"]) == 2
        for key in ("handle", "bowl", "rim", "drink"):
            before, after = part("brew", key), part("lift", key)
            assert all(after[field] == pytest.approx(before[field]) for field in ("x", "y", "width", "height"))
            assert after.get("drawing") == before.get("drawing") and after["color"] == before["color"]
            assert after["keyframes"][-1][2] < 0
        for item in [part("dawn", "sun"), part("brew", "steam1"), part("brew", "steam2")]:
            assert item["keyframes"][-1][2] < item["keyframes"][0][2]
        sounds = [item for item in layers if item["kind"] == "sound"]
        assert len(sounds) == 3 and all(s["soundId"] == expected["soundId"] and s["volume"] == .3 for s in sounds)
    elif fixture["id"] == "running-shoe":
        one, two = part("pair", "orange"), part("offer", "orange")
        assert two["color"] == one["color"] != part("pair", "green")["color"] and two["drawing"] == one["drawing"]
        assert ranges[0][1] != 150 and part("offer", "title")["textFit"]["preserveWhole"]
    elif fixture["id"] == "solar-eclipse":
        sun, moon = part("disk", "sun"), part("disk", "moon")
        center = lambda item, pos, span: item[pos] + item[span] / 2
        left, right = [center(moon, "x", "width") + k[1] for k in moon["keyframes"]]
        assert left < sun["x"] < sun["x"] + sun["width"] < right
        assert abs(center(sun, "y", "height") - center(moon, "y", "height")) < sun["height"] / 2
        assert part("orbit", "sun")["x"] < part("orbit", "moon")["x"] < part("orbit", "earth")["x"]
    path = tmp_path / (fixture["id"] + ".json")
    path.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    if folder := os.environ.get("KLIPMATIC_FIRST_DRAFT_EVIDENCE"):
        evidence = Path(folder)
        evidence.mkdir(parents=True, exist_ok=True)
        (evidence / path.name).write_bytes(path.read_bytes())
