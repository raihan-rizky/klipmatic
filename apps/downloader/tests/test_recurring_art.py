from copy import deepcopy

import pytest

from app.errors import JobError
from app.hyperframes.brief_planner import brief_intent, compile_brief_storyboard
from app.hyperframes.recurring_art import expand_scene_instances
from tests.test_brief_planner import OUTPUT, REQUEST


def slide(dx, dy):
    return [[0, 0, 0, 1, 0, 1, 1], [100, dx, dy, 1, 0, 1, 1]]


def shoe_records():
    brief = "Dua sepatu meluncur lalu sepatu kanan naik."
    opening = {"type": "intent", "mode": "visual", "subjects": [{"id": key, "evidence": "sepatu"} for key in ("a", "b")]}
    shape = {"kind": "shape", "name": "Sepatu", "subjectId": "a", "x": .12, "y": .42, "width": .22, "height": .13,
             "color": "#115599", "drawing": [{"commands": [["M", 0, .6], ["Q", .5, 0, 1, .7], ["L", 1, 1], ["Z"]]}]}
    right = {**shape, "id": "right", "subjectId": "b", "x": .46, "color": "#cc4422", "keyframes": slide(.06, 0)}
    trim = {**shape, "id": "trim", "subjectId": "b", "name": "Trim", "x": .51, "width": .08,
            "moveWith": "right", "color": "#eeeeee"}
    first = {"id": "pair", "name": "Sepatu", "before": "Sepatu berjajar", "action": "Sepatu meluncur",
             "payoff": "Sepatu berhenti", "subjects": ["a"], "shot": "detail", "weight": 2, "titleRole": "primary",
             "elements": [{**shape, "id": "left"}, right, trim], "instances": [{"id": "chosen", "parts": ["right", "trim"]}]}
    second = {**first, "id": "lift", "shot": "wide", "camera": "pan-right", "elements": [],
              "instances": [{"id": "chosen", "fromScene": "pair", "keyframes": slide(0, -.065)}]}
    third = {**second, "id": "hold", "camera": "locked",
             "instances": [{"id": "chosen", "fromScene": "lift", "keyframes": slide(.04, 0)}]}
    return brief, opening, {"type": "storyboard", "scenes": [first, second, third]}


def compile_shoes(brief, opening, board):
    return compile_brief_storyboard(board, brief_intent(opening, brief), OUTPUT, [], ["Inter"], {**REQUEST, "prompt": brief}, None)


def test_instances_keep_identity_and_pose():
    brief, opening, board = shoe_records()
    original = deepcopy(board)
    scenes = compile_shoes(brief, opening, board)["scenes"]
    assert board == original
    def part(beat, key):
        return next(s for s in beat["slots"] if s["id"] == beat["group"]["id"] + "-" + key)
    assert part(scenes[0], "left")["color"] != part(scenes[1], "right")["color"] == "#cc4422"
    for index in (1, 2):
        # push-in ends at 1.08, pan-right starts there and ends at x=-.08.
        old_zoom, old_x = (1.08, -.04) if index == 1 else (1.08, -.08)
        zoom, x = (1.08, 0) if index == 1 else (1, 0)
        for key in ("right", "trim"):
            old, new = part(scenes[index - 1], key), part(scenes[index], key)
            assert new["drawing"] == old["drawing"]
            for axis, offset, delta, previous, current, pixels in (
                    ("x", 1, "width", old_x, x, 1080), ("y", 2, "height", -(old_zoom-1)*.4, -(zoom-1)*.4, 1920)):
                assert ((old[axis] + old["keyframes"][-1][offset]) * old_zoom + previous) * pixels == pytest.approx(
                    ((new[axis] + new["keyframes"][0][offset]) * zoom + current) * pixels, abs=1)
                assert new[delta] * zoom == pytest.approx(old[delta] * old_zoom)
    part(scenes[1], "right")["drawing"][0]["commands"][0][1] = .8
    assert part(scenes[0], "right")["drawing"][0]["commands"][0][1] == 0


def test_unambiguous_local_repairs_preserve_animation_and_instance_members():
    _, _, board = shoe_records()
    first, second, _ = board["scenes"]
    library = {}
    expand_scene_instances(first, library)
    second["instances"][0].update(id="right", parts=["right", "trim"])
    repaired_copy = expand_scene_instances(second, library, repair=True)
    assert repaired_copy["instanceSources"] == {"right": "pair", "trim": "pair"}
    assert all(part["keyframes"] == slide(0, -.065) for part in repaired_copy["elements"])

    first["instances"][0]["parts"] = ["right"]
    first["elements"][1]["keyframes"][-1][4] = 16
    standalone = expand_scene_instances(first, {}, repair=True, allow_standalone=True)
    assert standalone["rigidParts"] == {}
    assert standalone["elements"][1]["keyframes"][-1][4] == 16


@pytest.mark.parametrize("problem", ["forward", "unknown", "duplicate", "collision", "overflow", "rotation"])
def test_invalid_instance_reference_fails_before_publication(problem):
    brief, intent, board = shoe_records()
    first, second, _ = board["scenes"]
    use = second["instances"][0]
    if problem == "forward":
        use["fromScene"] = "hold"
    elif problem == "unknown":
        use["id"] = "other"
    elif problem == "duplicate":
        second["instances"].append(deepcopy(use))
    elif problem == "collision":
        second["elements"].append({**first["elements"][0], "id": "trim"})
    elif problem == "overflow":
        second["elements"].extend({**first["elements"][0], "id": f"extra-{i}"} for i in range(15))
    else:
        use["keyframes"][-1][4] = 30
    with pytest.raises(JobError):
        compile_shoes(brief, intent, board)


def test_resolved_connector_keeps_its_paint_and_uses_only_local_targets():
    brief, intent, board = shoe_records()
    first, second, _ = board["scenes"]
    first["palette"] = {"background": "#101010", "foreground": "#ff8844"}
    second["palette"] = {"background": "#ffffff", "foreground": "#253040"}
    first["elements"].append({"kind": "shape", "name": "Trim connector", "id": "stitch",
                              "link": {"from": "right", "to": "trim", "style": "line"}})
    first["instances"][0]["parts"].append("stitch")
    scenes = compile_shoes(brief, intent, board)["scenes"]
    before, after = [next(layer for layer in s["slots"] if layer.get("link")) for s in scenes[:2]]
    assert after["color"] == before["color"]
    assert after["link"]["from"] == "scene-lift-right" and after["link"]["to"] == "scene-lift-trim"


def test_recurring_assembly_scales_an_oversized_lift_without_losing_its_pose():
    brief, intent, board = shoe_records()
    second = board["scenes"][1]
    second.update(camera="locked", captions=False)
    second["instances"][0]["keyframes"] = slide(0, -.74)
    board["scenes"].pop()
    source, lifted = compile_shoes(brief, intent, board)["scenes"]
    tracks = []
    for key in ("right", "trim"):
        old = next(item for item in source["slots"] if item["id"].endswith("-" + key))
        new = next(item for item in lifted["slots"] if item["id"].endswith("-" + key))
        assert new["y"] == pytest.approx((old["y"] + old["keyframes"][-1][2]) * 1.08 - .032)
        assert new["y"] + new["keyframes"][-1][2] >= -1e-9
        tracks.append(new["keyframes"])
    assert tracks[0] == tracks[1] and tracks[0][-1][2] < -.018
