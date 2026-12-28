from __future__ import annotations

from app.hyperframes.action_direction import VisualDirectionError
from app.hyperframes.storyboard import HEX_COLOR, SCENE_ID, fits_text_limit


SHAPES = ("rectangle", "ellipse", "circle", "triangle", "grid", "shade")
PATH_COMMANDS = {"M": 3, "L": 3, "Q": 5, "C": 7, "Z": 1}
MAX_DRAWING_PATHS = 48


def fail(detail):
    raise VisualDirectionError(detail)


def scalar(value, minimum, maximum, *, field, whole=False):
    if (type(value) not in (int, float) or not minimum <= value <= maximum
            or (whole and value != int(value))):
        unit = " as an integer" if whole else ""
        fail(f"needs {field} to be between {minimum:g} and {maximum:g}{unit}.")
    return int(value) if whole else value


def label(value, limit=80):
    if not fits_text_limit(value, limit) or not value.strip() or "\x00" in value:
        fail("needs a valid short description or layer name.")
    return value.strip()


def identifier(value):
    if not isinstance(value, str) or not SCENE_ID.fullmatch(value):
        fail("needs a short, unique ID for each subject, scene, and object.")
    return value


def paint(value):
    if isinstance(value, str):
        value = value.strip()
        if len(value) == 4 and value.startswith("#"):
            value = "#" + "".join(digit * 2 for digit in value[1:])
    if not isinstance(value, str) or not HEX_COLOR.fullmatch(value):
        fail("needs a hexadecimal color such as #RRGGBB on each art layer and colored path.")
    return value.lower()


def animation_keys(raw):
    if not isinstance(raw, list) or not 2 <= len(raw) <= 8:
        fail("needs between two and eight keyframes on each animated object.")
    keys = []
    for key in raw:
        if not isinstance(key, list) or len(key) != 7:
            fail("needs seven values per keyframe.")
        at, x, y, scale, rotation, opacity, reveal = key
        keys.append([
            scalar(at, 0, 100, field="keyframe time", whole=True),
            scalar(x, -.8, .8, field="keyframe horizontal offset"),
            scalar(y, -.8, .8, field="keyframe vertical offset"),
            scalar(scale, .1, 3, field="keyframe scale"),
            scalar(rotation, -360, 360, field="keyframe rotation"),
            scalar(opacity, 0, 1, field="keyframe opacity"),
            scalar(reveal, 0, 1, field="keyframe reveal"),
        ])
    if keys[0][0] != 0 or keys[-1][0] != 100 or any(a[0] >= b[0] for a, b in zip(keys, keys[1:])):
        fail("needs keyframes ordered from 0% to 100%.")
    return keys


def path_groups(commands):
    # Split repeated marks only between complete contours. Every emitted
    # path still observes the native editor's command and path limits.
    while len(commands) > 48:
        split = next((i for i in range(48, 1, -1)
                      if commands[i][0] == "M" and commands[i - 1][0] == "Z"), None)
        if split is None:
            fail("needs at most 48 commands per continuous contour.")
        yield commands[:split]
        commands = commands[split:]
    yield commands


def drawing(raw):
    if isinstance(raw, dict) and "commands" in raw:
        raw = [raw]
    if not isinstance(raw, list) or not 1 <= len(raw) <= MAX_DRAWING_PATHS:
        fail("needs drawing as an array of one to 48 path objects, each with commands and stroke.")
    paths = []
    for item in raw:
        if not isinstance(item, dict):
            fail("contains an invalid vector path.")
        commands = item.get("commands")
        if not isinstance(commands, list) or not 2 <= len(commands) <= 8 * 48:
            fail("needs between two and 48 commands per continuous contour.")
        parsed = []
        for command in commands:
            if (not isinstance(command, list) or not command or not isinstance(command[0], str)
                    or PATH_COMMANDS.get(command[0]) != len(command)):
                fail("contains an unsupported vector path command.")
            parsed.append([command[0], *(scalar(value, 0, 1, field="vector path coordinate") for value in command[1:])])
        for group in path_groups(parsed):
            if len(paths) >= MAX_DRAWING_PATHS:
                fail("needs at most 48 vector paths per editable object.")
            if group[0][0] != "M" or all(part[0] in ("M", "Z") for part in group):
                fail("needs a vector path that starts at a point and draws an edge.")
            paths.append({"commands": group, "stroke": scalar(item.get("stroke", 0), 0, .25, field="vector stroke width"),
                          **({"color": paint(item["color"])} if "color" in item else {})})
    return paths


def element(raw, subjects, assets, fonts, *, default_font="Inter"):
    if not isinstance(raw, dict):
        fail("contains an invalid scene object.")
    key = identifier(raw.get("id"))
    if key in ("background", "title", "body", "profile-effect"):
        fail("uses an object ID reserved for a caption or background.")
    subject_id = raw.get("subjectId")
    if subject_id is not None and identifier(subject_id) not in subjects:
        fail("links an object to a subject outside the scene's brief.")
    kind = raw.get("kind")
    if kind not in ("shape", "image", "text"):
        fail("needs an editable shape, image, or label for each object.")
    if kind == "shape" and "link" in raw:
        raw = {**raw, "x": 0, "y": 0, "width": 1, "height": 1}
    x = scalar(raw.get("x"), 0, 1, field="object x")
    y = scalar(raw.get("y"), 0, 1, field="object y")
    width = scalar(raw.get("width"), .001, 1, field="object width")
    height = scalar(raw.get("height"), .001, 1, field="object height")
    if x + width > 1.001 or y + height > 1.001:
        fail("has an object's resting geometry outside its illustration area.")
    data = {"id": key, "name": label(raw.get("name")), "kind": kind, "subjectId": subject_id,
            "x": x, "y": y, "width": width, "height": height, "opacity": 1, "hidden": False}
    if "keyframes" in raw or "keys" in raw:
        data["keyframes"] = animation_keys(raw.get("keyframes", raw.get("keys")))
    if kind == "shape":
        if "figure" in raw or "model" in raw or "painting" in raw:
            from app.hyperframes.reference_style import figure, model, painting
            if sum(k in raw for k in ("figure", "model", "painting", "drawing", "link")) != 1:
                fail("needs exactly one source of geometry on each editable shape.")
            if "figure" in raw:
                data["figure"] = figure(raw["figure"])
            elif "model" in raw:
                data["model"] = model(raw["model"])
            else:
                data["painting"] = painting(raw["painting"])
        if raw.get("moveWith") is not None:
            data["moveWith"] = identifier(raw["moveWith"])
        # A path or connector supplies its own geometry. Its native shape is
        # only the editor's bounding rectangle, never a second painted object.
        shape = "rectangle" if any(k in data for k in ("figure", "model", "painting")) or "drawing" in raw or "link" in raw else raw.get("shape", "rectangle")
        if shape not in SHAPES:
            fail("needs rectangle, ellipse, circle, or triangle. For a custom contour, use kind shape with drawing paths.")
        if subject_id and shape in ("grid", "shade"):
            fail("uses a background grid or shade for a subject. Draw its recognizable silhouette and details with paths.")
        data["shape"] = "ellipse" if shape == "circle" else shape
        if raw.get("color") is not None:
            data["color"] = paint(raw["color"])
        if shape == "circle":
            data["circle"] = True
        if "drawing" in raw:
            data["drawing"] = drawing(raw["drawing"])
        if "link" in raw:
            link = raw["link"]
            if not isinstance(link, dict) or link.get("style") not in ("line", "arrow", "curve", "measure"):
                fail("needs a supported connector between two objects.")
            if "drawing" in raw:
                fail("needs either a vector shape or a connector on one layer.")
            data["link"] = {"from": identifier(link.get("from")), "to": identifier(link.get("to")), "style": link["style"]}
    elif kind == "image":
        asset_id = raw.get("assetId")
        if not isinstance(asset_id, str) or asset_id not in assets:
            fail("uses an image that was not attached to this brief. Use kind shape and draw the missing object with vector paths.")
        data.update(assetId=asset_id, fit="contain")
    else:
        font = raw.get("font", default_font)
        align = raw.get("align", "center")
        if not isinstance(font, str) or font not in fonts or not isinstance(align, str) or align not in ("left", "center", "right"):
            fail("uses an unavailable font or alignment.")
        data.update(text=label(raw.get("text"), 240), font=font, weight=700, align=align,
                    size=scalar(raw.get("size", .05), .022, .28, field="text size"), color=paint(raw.get("color")))
    return data


def motion_intervals(item, allow_scale):
    keys = item.get("keyframes", [])
    for first, last in zip(keys, keys[1:]):
        if max(first[5], last[5]) <= .02 or max(first[6], last[6]) <= .02:
            continue
        dx, dy = abs(first[1] - last[1]), abs(first[2] - last[2])
        if (max(dx, dy) >= .018 or abs(first[4] - last[4]) >= 7
                or max(abs(first[i] - last[i]) for i in (5, 6)) >= .12
                or (allow_scale and abs(first[3] - last[3]) >= .14)):
            yield first[0], last[0]
