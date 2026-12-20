import math

import pytest

from app.hyperframes.action_direction import VisualDirectionError
from app.hyperframes.brief_planner import brief_intent, compile_brief_storyboard
from app.hyperframes.brief_profiles import profiles
from app.hyperframes.sound_cues import automatic_cues, plan_sound_cues, sync_mechanical_cues


OUTPUT = {"width": 1080, "height": 1920, "duration": 10, "fps": 30}


def plan_for(coupling, *, mechanism=None, elements=None, output=OUTPUT, style="auto", **direction):
    intent = brief_intent({"mode": "visual", "coupling": coupling, "subjects": [
        {"id": "a", "evidence": "penggerak"}, {"id": "b", "evidence": "pengikut"},
    ]}, "penggerak dan pengikut")
    scene = {"id": "press", "subjects": ["a", "b"], "name": "Kontak", "shot": "detail", "weight": 2,
             "before": "Diam", "action": "Penggerak mendorong", "payoff": "Terkunci", "elements": elements or [], **direction}
    if mechanism:
        scene["mechanism"] = {"driver": "a", "follower": "b", **mechanism}
    request = {"profile": {"id": style, "version": 1}}
    return compile_brief_storyboard({"scenes": [scene]}, intent, output, [], ["Inter"], request, None)


def value_at(layer, at, channel):
    if "keyframes" not in layer:
        return 0
    keys = layer["keyframes"]
    assert layer["easing"] == "linear"
    for first, last in zip(keys, keys[1:]):
        if first[0] <= at <= last[0]:
            ratio = (at - first[0]) / (last[0] - first[0])
            return first[channel] + (last[channel] - first[channel]) * ratio
    raise AssertionError("Uncovered keyframe")


@pytest.mark.parametrize("direction", ["up", "down", "left", "right"])
@pytest.mark.parametrize("start,end", [(0, 100), (100, 0)])
def test_individual_teeth_follow_the_advancing_contact_and_hold(direction, start, end):
    plan = plan_for("interlock", mechanism={"type": "interlock", "direction": direction, "start": start, "end": end})
    scene = plan["scenes"][0]
    layers = {item["id"].removeprefix("scene-press-"): item for item in scene["slots"]}
    teeth = [item for name, item in layers.items() if name.startswith("tooth-")]
    assert len(layers) == len(scene["slots"]) <= 48 and len(teeth) == 32
    assert len(scene["contacts"]) >= 26
    horizontal = direction in ("left", "right")
    across, along = (2, 1) if horizontal else (1, 2)
    pos, size = ("x", "width") if horizontal else ("y", "height")
    sign = -1 if direction in ("down", "right") else 1
    for at in range(101):
        slide = value_at(layers["slider"], at, along)
        assert value_at(layers["pull"], at, along) == pytest.approx(slide)
        assert value_at(layers["bail"], at, along) == pytest.approx(slide)
        origin = layers["slider"][pos] + layers["slider"][size] * (.081 if sign > 0 else .077) / .158
        front = origin + slide
        for tooth in teeth:
            center = tooth[pos] + tooth[size] / 2
            offset = abs(value_at(tooth, at, across))
            if sign * (center - front) > .008:
                assert offset == pytest.approx(0)
            if sign * (front - center) > .008:
                assert offset > 0
    sounds = plan_sound_cues(automatic_cues(plan, 30), OUTPUT, plan)
    assert 4 < len(sounds) <= 12
    assert all(cue["layer"]["start"] in [3 * at for at in scene["contacts"]] for cue in sounds[:-1])
    assert sounds[-1]["layer"]["start"] == 270


def test_gear_centers_and_velocity_ratio_hold_in_every_profile_and_aspect():
    for style, version in profiles():
        for width, height in ((1080, 1920), (1080, 1080), (1920, 1080)):
            plan = plan_for("gears", mechanism={"type": "gears", "teeth": [16, 10], "degrees": 270},
                            output={**OUTPUT, "width": width, "height": height}, style=style)
            a, b = plan["scenes"][0]["slots"][1:3]
            module = a["width"] * width / 17.64
            for gear in (a, b):
                assert math.isclose(gear["width"] * width, gear["height"] * height)
                assert gear["keyframes"][0][1:3] == gear["keyframes"][-1][1:3] == [0, 0]
            centers = [gear["x"] + gear["width"] / 2 for gear in (a, b)]
            assert math.isclose((centers[1] - centers[0]) * width, module * 13)
            for at in (0, 33, 90, 100):
                da = value_at(a, at, 4) - value_at(a, 0, 4)
                db = value_at(b, at, 4) - value_at(b, 0, 4)
                assert 16 * da == pytest.approx(-10 * db)
            assert da == pytest.approx(270)


def parts():
    driver = {"kind": "shape", "id": "bar", "subjectId": "a", "name": "Bar", "x": .1, "y": .3,
              "width": .2, "height": .1, "shape": "rectangle", "color": "#345678",
              "keyframes": [[0, 0, 0, 1, 0, 1, 1], [50, .4, 0, 1, 0, 1, 1], [100, 0, 0, 1, 0, 1, 1]]}
    follower = {"kind": "shape", "id": "knob", "subjectId": "b", "name": "Knob", "x": .5, "y": .3,
                "width": .2, "height": .1, "color": "#123456", "shape": "circle",
                "drivenBy": {"id": "bar", "channel": "x", "range": [.08, .32], "travel": [0, 0, 180]}}
    return [driver, follower]


def test_other_briefs_get_contacts_clamped_to_travel_and_reversed_on_return():
    scene = plan_for("drive", elements=parts())["scenes"][0]
    follower = scene["slots"][2]
    assert [(k[0], k[4]) for k in follower["keyframes"]] == [
        (0, 0), (10, 0), (40, 180), (50, 180), (60, 180), (90, 0), (100, 0)]
    assert "drivenBy" not in follower


def test_static_follower_and_missing_driver_request_repair_before_publishing():
    items = parts()
    items[1]["drivenBy"]["id"] = "ghost"
    with pytest.raises(VisualDirectionError, match="driver"):
        plan_for("drive", elements=items)
    del items[1]["drivenBy"]
    with pytest.raises(VisualDirectionError, match="mechanism"):
        plan_for("interlock", elements=items)


@pytest.mark.parametrize("style", ["auto", "animation-diagram", "editorial-cutout"])
def test_linear_push_meets_at_actual_edges_and_releases_without_passing_through(style):
    driver, follower = parts()
    follower.update(shape="rectangle", drivenBy={"id": "bar", "channel": "x", "range": [.12, .4],
                                                 "travel": [.28, 0, 0], "contact": True})
    scene = plan_for("drive", elements=[driver, follower], style=style)["scenes"][0]
    pusher, button = scene["slots"][1:3]
    assert scene["mechanism"] == "drive" and len(scene["contacts"]) == 3
    for frame in range(300):
        at = 100 * frame / 299
        edge = pusher["x"] + pusher["width"] + value_at(pusher, at, 1)
        left = button["x"] + value_at(button, at, 1)
        assert left == pytest.approx(max(button["x"], edge))
    assert value_at(button, 100, 1) == 0


def test_custom_sound_follows_nearest_valid_contact_and_invalid_selection_uses_defaults():
    plan = plan_for("gears", mechanism={"type": "gears"})
    selected = [{"sceneId": "press", "at": 12, "soundId": "builtin:sfx:lever-throw"}]
    cues = sync_mechanical_cues(selected, plan, 30)
    assert cues[1] == {**selected[0], "at": 11}
    assert sync_mechanical_cues([{"soundId": []}], plan, 30) == automatic_cues(plan, 30)


def test_scene_direction_preserves_the_mechanism_and_marks_the_actual_moving_part():
    mechanism = {"type": "interlock"}
    scene = plan_for("interlock", mechanism=mechanism, camera="pan-right", subtitleAnimation="word-reveal",
                     graphic={"style": "ring", "target": "slider"})["scenes"][0]
    original = plan_for("interlock", mechanism=mechanism)["scenes"][0]
    mark, caption = scene["slots"][-2:]
    assert scene["group"]["camera"] == {"move": "pan-right", "amount": .08}
    assert caption["subtitleAnimation"] == "word-reveal" and mark["kind"] == "shape"
    assert scene["slots"][:-2] == original["slots"][:-1]
    assert mark["id"] in scene["authoredIds"] and mark["keyframes"][-1][5] == 0
    at = 100 * mark["start"] / 299
    assert min(abs(at - contact) for contact in scene["contacts"]) < .2
    slider = next(layer for layer in scene["slots"] if layer["name"] == "Slider")
    assert mark["y"] + mark["height"] / 2 == pytest.approx(slider["y"] + slider["height"] / 2 + value_at(slider, at, 2))
    assert mark["width"] * 1080 == pytest.approx(mark["height"] * 1920)
    assert plan_for("drive", elements=parts(), camera="locked", captions=False)["scenes"][0]["slots"][-1]["kind"] == "shape"


def test_graphic_resolves_a_subject_to_its_single_visible_object():
    scene = plan_for("gears", mechanism={"type": "gears"}, graphic={"style": "ring", "target": "b"})["scenes"][0]
    gear = next(item for item in scene["slots"] if item["id"].endswith("-driven"))
    mark = scene["slots"][-2]
    assert mark["x"] + mark["width"] / 2 == pytest.approx(gear["x"] + gear["width"] / 2)
    with pytest.raises(VisualDirectionError, match="slider"):
        plan_for("interlock", mechanism={"type": "interlock"}, graphic={"style": "ring", "target": "a"})


@pytest.mark.parametrize("direction", [{"camera": "orbit"}, {"subtitleAnimation": "unknown"},
                                       {"graphic": {"style": "rays", "target": "missing"}}])
def test_invalid_scene_direction_requests_repair(direction):
    with pytest.raises(VisualDirectionError):
        plan_for("drive", elements=parts(), **direction)


def test_driven_button_keeps_a_separate_attached_indicator_through_contact_and_return():
    driver, button = parts()
    button.update(shape="rectangle", drivenBy={"id": "bar", "channel": "x", "range": [.12, .4],
                                              "travel": [.28, 0, 0], "contact": True})
    indicator = {"id": "light", "name": "Indicator", "kind": "shape", "shape": "circle", "color": "#eed231",
                 "moveWith": "knob", "x": .57, "y": .33, "width": .04, "height": .04}
    plan = plan_for("drive", elements=[driver, button, indicator])
    knob, light = plan["scenes"][0]["slots"][2:4]
    assert light["id"] != knob["id"]
    assert light["easing"] == knob["easing"] == "linear"
    assert light["keyframes"] == knob["keyframes"]
    light["keyframes"][1][1] += .01
    assert knob["keyframes"][1][1] == 0


def test_contact_labels_reserve_readable_width_after_staging():
    items = parts()
    for index, word in enumerate(("PENDORONG", "TOMBOL")):
        items.append({"id": f"note{index}", "kind": "text", "name": word, "text": word, "color": "#141421",
                      "size": .035, "x": .22 + .35 * index, "y": .1, "width": .16, "height": .06})
    labels = plan_for("drive", elements=items, style="animation-diagram")["scenes"][0]["slots"][3:5]
    for label in labels:
        assert label["width"] > len(label["text"]) * .75 * .035
        assert label["height"] * 1920 >= .035 * 1080
    assert labels[0]["x"] + labels[0]["width"] <= labels[1]["x"] or labels[0]["y"] != labels[1]["y"]
