"""Compile a brief's framing, subtitle entrance and graphic accent into editable scene data."""

import json
from functools import lru_cache
from pathlib import Path

from app.hyperframes.brief_art import fail, identifier, paint, scalar


SUBTITLE_ANIMATIONS = ("none", "fade-up", "word-reveal", "line-wipe")
CAMERA_MOVES = ("locked", "push-in", "pull-out", "pan-left", "pan-right")

SCENE_DIRECTION = (
    'For each scene choose subtitleAnimation (none, fade-up, word-reveal, line-wipe) and camera '
    '(locked, push-in, pull-out, pan-left, pan-right). Keep camera locked for precise comparison or a fixed view. '
    'Use a gentle push to direct attention to a detail, a pull to give context, or a pan to follow lateral motion. '
    'Camera motion is flat 2D. It does not move captions or replace object action. '
    'Respect requests for still text, no captions, a fixed camera or no graphic accents.',
    'For a contact, reveal or important detail, use at most one graphic:{style:"ring",target:"elementId",at:50,color:"#abcdef"} '
    'on the scene. It creates an independent editable animated shape. Styles: ring for focus, rays for impact, '
    'underline for a detail. Target a visible shape or image in this scene. For an interlock target slider, '
    'for gears use driver or driven. The optional at is a scene percentage from 0 to 96. Omit at to accent a '
    'physical contact. Pick a contrasting color against the target. Omit the graphic when it adds no information.',
)


@lru_cache(maxsize=1)
def graphic_presets():
    path = Path(__file__).resolve().parents[4] / "packages/hyperframes/assets/graphic-accents.json"
    return json.loads(path.read_text(encoding="utf-8"))


def scene_camera(beat, mode):
    default = "push-in" if mode == "visual" and beat["shot"] == "detail" and not beat.get("mechanism") else "locked"
    move = beat.get("camera", default)
    if move not in CAMERA_MOVES:
        fail("needs a supported 2D camera move.")
    return {"move": move, "amount": .08}


def subject_center(layer, at):
    x, y = layer["x"] + layer["width"] / 2, layer["y"] + layer["height"] / 2
    keys = layer.get("keyframes", [])
    for a, b in zip(keys, keys[1:]):
        if a[0] <= at <= b[0]:
            t = (at - a[0]) / (b[0] - a[0])
            if layer.get("easing") == "smooth":
                t = t * t * (3 - 2 * t)
            elif layer.get("easing") == "ease-out":
                t = 1 - (1 - t) ** 3
            elif layer.get("easing") == "step":
                t = int(t >= 1)
            x += a[1] + (b[1] - a[1]) * t
            y += a[2] + (b[2] - a[2]) * t
            break
    return x, y


def graphic_layer(beat, placed, group, output, default_color):
    spec = beat["graphic"]
    presets = graphic_presets()
    if not isinstance(spec, dict) or spec.get("style") not in tuple(presets):
        fail("needs a graphic with style ring, rays or underline.")
    key = identifier(spec.get("target"))
    objects = [item for item in beat["elements"] if item["kind"] in ("image", "shape") and "link" not in item]
    if key in placed:
        target = placed[key]
        if target["kind"] not in ("image", "shape") or "link" in target:
            fail("needs a graphic target that is a shape or image.")
    else:
        # A subject ID can also name one rendered object, e.g. the driven gear.
        matches = [item for item in objects if item["subjectId"] == key]
        if len(matches) != 1:
            choices = ", ".join(item["id"] for item in matches or objects)
            fail(f'needs a specific graphic target for "{key}". Use an element ID from: {choices}.')
        target = placed[matches[0]["id"]]
    preset = presets[spec["style"]]
    at = scalar(spec.get("at", min(beat["contacts"], key=lambda value: abs(value - 50), default=50)),
                0, 100 if "at" not in spec else 96, field="graphic position in time")
    span = group["end"] - group["start"] - 1
    offset = min(span - 1, round(at * span / 100))
    start = group["start"] + offset
    x, y = subject_center(target, 100 * offset / max(1, span))
    unit = min(output["width"], output["height"])
    w, h = preset["width"] * unit / output["width"], preset["height"] * unit / output["height"]
    if spec["style"] == "underline":
        y += target["height"] / 2 + h
    return {"id": group["id"] + "-graphic-accent", "kind": "shape", "name": preset["name"], "shape": "rectangle",
            "groupId": group["id"], "start": start, "end": min(group["end"], start + round(output["fps"] * preset["seconds"])),
            "x": max(0, min(1 - w, x - w / 2)), "y": max(0, min(1 - h, y - h / 2)), "width": w, "height": h,
            "opacity": 1, "hidden": False, "color": paint(spec.get("color", default_color)), "drawing": preset["drawing"],
            "keyframes": preset["keyframes"], "easing": "smooth"}
