from copy import deepcopy

import pytest

from app.errors import JobError
from app.hyperframes.action_direction import bring_action_forward, normalize_visual
from app.hyperframes.layer_generation import prompt_for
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
