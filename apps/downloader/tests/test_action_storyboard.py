from copy import deepcopy

import pytest

from app.errors import JobError
from app.hyperframes.action_direction import bring_action_forward, normalize_visual
from app.hyperframes.fonts import font_manifest
from app.hyperframes.layer_generation import normalize_layer, prompt_for
from app.hyperframes.storyboard import compile_storyboard_scene, plan_storyboard


OUTPUT = {"width": 1080, "height": 1920, "duration": 15, "fps": 30}
ACTION = {
    "stage": "table", "shot": "detail", "subject": "jug",
    "before": "An empty cup sits on the table.", "action": "The kettle tips and pours.",
    "payoff": "The water level rises.",
    "actors": [
        {"id": "jug", "model": "kettle", "target": "cup",
         "keys": [[0, -1, 0, 90, "still"], [25, -1, 0, 90, "pour"], [100, -1, 0, 90, "still"]]},
        {"id": "cup", "model": "mug",
         "keys": [[0, 1, 0, 0, "empty"], [70, 1, 0, 0, "full"], [100, 1, 0, 0, "full"]]},
    ],
}


def test_action_outline_precedes_the_caption_and_starts_with_the_subject():
    run = {"mode": "scene", "guided": True, "actionDirection": True, "prompt": "How to pour water"}
    prompt = prompt_for(run, {"output": OUTPUT, "layers": []}, {}, None, None, {}, [], ["Inter"])
    assert prompt.index("before, action, payoff") < prompt.index('Then send each scene')
    scene = {"id": "pour", "name": "Pour", "role": "opening", "layout": "statement",
             "readingUnits": 6, "hasBody": False, "visual": ACTION}
    plan = plan_storyboard({"scenes": [scene]}, OUTPUT, [], require_action=True)
    assert plan["transitions"] == []
    layers = compile_storyboard_scene(plan["scenes"][0], {"headline": "Pour slowly."})
    stage = next(item for item in layers if item["kind"] == "action")
    caption = next(item for item in layers if item["kind"] == "text")
    assert stage["visual"]["actors"][0]["target"] == "cup"
    assert stage["start"] == 0 < caption["start"] < 30
    assert 360 <= caption["y"] * 1920 < (caption["y"] + caption["height"]) * 1920 <= 1421


def test_required_action_refuses_copy_only_or_an_unmoving_subject():
    scene = {"id": "still", "name": "Still", "role": "opening",
             "layout": "statement", "readingUnits": 3, "hasBody": False}
    with pytest.raises(JobError, match="visual"):
        plan_storyboard({"scenes": [scene]}, OUTPUT, [], require_action=True)
    actor = {"id": "jug", "model": "kettle", "keys": [[0, 0, 0, 0, "still"], [100, 0, 0, 0, "still"]]}
    with pytest.raises(JobError, match="change"):
        plan_storyboard({"scenes": [{**scene, "visual": {**ACTION, "actors": [actor]}}]}, OUTPUT, [], require_action=True)


def test_opening_retime_keeps_the_actors_in_sync():
    visual = normalize_visual(deepcopy(ACTION))
    for actor in visual["actors"]:
        actor["keys"][1][0] = 70
    bring_action_forward(visual, 450, 30)
    assert [actor["keys"][1][0] for actor in visual["actors"]] == [5, 5]
    assert all(actor["keys"][-1][0] == 100 for actor in normalize_visual(visual)["actors"])


def test_walk_pose_with_no_displacement_does_not_count_as_action():
    actor = {"id": "subject", "model": "cat", "keys": [[0, 0, 0, 0, "stand"], [100, 0, 0, 0, "walk"]]}
    with pytest.raises(JobError, match="visible change"):
        normalize_visual({**ACTION, "subject": actor["id"], "actors": [actor]})


def test_multiscene_action_hook_cuts_to_the_next_beat_by_three_seconds():
    first = {"id": "start", "name": "Pour", "role": "opening", "layout": "statement",
             "readingUnits": 4, "hasBody": False, "visual": ACTION}
    last = {**first, "id": "finish", "name": "Finish", "role": "closing"}
    plan = plan_storyboard({"scenes": [first, last]}, OUTPUT, [], require_action=True)
    assert plan["scenes"][0]["group"]["end"] == 90
    assert plan["scenes"][1]["group"]["start"] == 90
    assert plan["scenes"][1]["group"]["end"] == 450


@pytest.mark.parametrize(("style", "direction"), [
    ("animation-diagram", "cross-section"), ("editorial-cutout", "match cut"),
])
def test_opt_in_style_directs_the_action_before_copy(style, direction):
    run = {"mode": "scene", "guided": True, "actionDirection": True, "motionStyleId": style, "prompt": "A kettle"}
    prompt = prompt_for(run, {"output": OUTPUT, "layers": []}, {}, None, None, {}, [], ["Inter"])

    assert prompt.index(direction) < prompt.index("Then send each scene")
    assert "Every storyboard scene needs its own complete visual object" in prompt


def test_styled_beats_hold_equal_timing_without_using_caption_weights():
    scene = {"id": "pour", "name": "Pour", "role": "opening", "layout": "statement",
             "readingUnits": 3, "hasBody": False, "visual": {**ACTION, "motionStyle": "editorial-cutout"}}
    second = {**scene, "id": "fill", "role": "beat", "cutIn": "fade-through-color"}
    third = {**scene, "id": "stop", "role": "closing"}
    diagram = plan_storyboard({"scenes": [scene, second, third]}, OUTPUT, [], motion_style="animation-diagram")
    cutout = plan_storyboard({"scenes": [scene, {**second, "readingUnits": 15}, third]}, OUTPUT, [], motion_style="editorial-cutout")

    assert [beat["group"]["end"] for beat in diagram["scenes"]] == [90, 270, 450]
    assert [beat["group"]["end"] for beat in cutout["scenes"]] == [90, 270, 450]
    assert diagram["transitions"] == cutout["transitions"] == []
    for style, plan in (("animation-diagram", diagram), ("editorial-cutout", cutout)):
        layers = compile_storyboard_scene(plan["scenes"][0], {"headline": "Tuang perlahan"})
        actors = {layer["part"]["actor"]["id"]: layer for layer in layers
                  if layer["kind"] == "motion" and layer["part"]["type"] == "actor"}
        graphics = {layer["part"]["type"]: layer for layer in layers if layer["kind"] == "motion"
                    and layer["part"]["type"] not in ("stage", "actor")}
        caption = next(layer for layer in layers if layer["kind"] == "text")
        assert set(actors) == {"jug", "cup"}
        assert actors["jug"]["id"] == "scene-pour-actor-jug"
        assert actors["jug"]["part"]["style"] == actors["cup"]["part"]["style"] == style
        assert set(graphics) == ({"stream", "fill"} if style == "animation-diagram" else {"stream", "fill", "ripple"})
        assert graphics["stream"]["part"]["sourceId"] == actors["jug"]["id"]
        assert graphics["stream"]["part"]["targetId"] == actors["cup"]["id"]
        assert actors["jug"]["start"] == 0 < caption["start"] < OUTPUT["fps"]
        assert all(layer["kind"] != "action" for layer in layers)
        assert caption["weight"] in {face["weight"] for face in font_manifest() if face["family"] == caption["font"]}
    plain = plan_storyboard({"scenes": [scene]}, OUTPUT, [])
    assert "motionStyle" not in plain["scenes"][0]["visual"]


def test_selected_style_requires_action_and_survives_choreography_edits():
    with pytest.raises(JobError, match="visual"):
        plan_storyboard({"scenes": [{"id": "title", "name": "Title", "role": "opening",
                                    "readingUnits": 3, "hasBody": False}]}, OUTPUT, [], motion_style="animation-diagram")
    base = {"id": "pour", "kind": "action", "start": 0, "end": 90,
            "visual": {**ACTION, "motionStyle": "animation-diagram"}}
    edited = {**base, "visual": {**ACTION, "shot": "wide"}}
    result = normalize_layer(edited, base, 450, [], ["Inter"], set(), base)
    assert result["visual"]["shot"] == "wide"
    assert result["visual"]["motionStyle"] == "animation-diagram"


def test_diagram_distance_is_its_own_track_between_editable_actors():
    actors = [
        {"id": "pet", "model": "cat", "keys": [[0, 0, 0, -90, "alert"], [100, 1.2, 0, -90, "retreat"]]},
        {"id": "person", "model": "person", "keys": [[0, -1, 0, 90, "reach"], [100, -1, 0, 90, "reach"]]},
    ]
    scene = {"id": "gap", "name": "Gap", "role": "opening", "layout": "statement", "readingUnits": 3,
             "hasBody": False, "visual": {**ACTION, "stage": "room", "subject": "pet", "actors": actors}}
    beat = plan_storyboard({"scenes": [scene]}, OUTPUT, [], motion_style="animation-diagram")["scenes"][0]
    parts = {layer["id"]: layer["part"] for layer in beat["slots"] if layer["kind"] == "motion"}
    assert parts["scene-gap-distance"] == {"type": "distance", "style": "animation-diagram",
                                             "sourceId": "scene-gap-actor-pet", "targetId": "scene-gap-actor-person"}
    assert parts["scene-gap-actor-pet"]["actor"]["keys"][-1][1] == 1.2
    assert parts["scene-gap-actor-person"]["actor"]["keys"][-1][1] == -1


def test_scoped_actor_motion_updates_only_its_keys_and_keeps_native_links():
    base = {
        "id": "scene-pour-actor-jug", "kind": "motion", "start": 0, "end": 90,
        "part": {"type": "actor", "style": "editorial-cutout", "actor": deepcopy(ACTION["actors"][0]),
                 "targetId": "scene-pour-actor-cup", "pourAnchor": {"model": "mug", "x": 1, "z": 0}},
    }
    del base["part"]["actor"]["target"]
    keys = deepcopy(base["part"]["actor"]["keys"])
    keys[0][2] = .25
    proposed = {**base, "part": {"type": "ripple", "targetId": "elsewhere", "actor": {"keys": keys}}}
    result = normalize_layer(proposed, base, 450, [], ["Inter"], set(), base)
    assert result["part"] == {**base["part"], "actor": {**base["part"]["actor"], "keys": keys}}
