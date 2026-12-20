"""Resolve shot-local copies of named rigid artwork before checkpointing."""
from copy import deepcopy

from app.hyperframes.brief_art import animation_keys, fail, identifier


def translation_keys(raw):
    keys = animation_keys(raw)
    if any(key[3:] != [1, 0, 1, 1] for key in keys):
        fail("needs translation-only keys on a rigid instance. Keep rotating or revealing details separate.")
    return keys


def rigid_parts(parts):
    ids = {part["id"] for part in parts}
    trajectory = None
    for part in parts:
        if part.get("kind") not in ("shape", "image") or "drivenBy" in part:
            fail("needs a rigid instance made of editable shapes or images; keep mechanical drives separate.")
        link = part.get("link")
        if link is not None and (not isinstance(link, dict) or any(identifier(link.get(k)) not in ids for k in ("from", "to"))):
            fail("needs both endpoints of an instance connector inside its parts.")
        parent = part.get("moveWith")
        if parent is not None and (not isinstance(parent, str) or parent not in ids or parent == part["id"]):
            fail("needs an instance detail attached within the same object.")
        keys = part.get("keyframes", part.get("keys"))
        if keys is not None:
            motion = translation_keys(keys)
            if trajectory is not None and trajectory != motion:
                fail("needs the same translation for all rigid parts. Animate independent objects separately.")
            trajectory = motion
    return trajectory


def expand_instances(scenes):
    library = {}
    expanded = []
    for raw in scenes:
        if not isinstance(raw, dict) or not isinstance(raw.get("elements", []), list):
            fail("needs a scene with an array of elements.")
        scene_id = identifier(raw.get("id"))
        instances = raw.get("instances", [])
        if not isinstance(instances, list) or len(instances) > 16 or len(raw.get("elements", [])) > 16:
            fail("needs at most sixteen editable objects and instance records in each scene.")
        if not instances:
            expanded.append({**raw, "instanceSources": {}, "rigidParts": {}})
            continue
        elements = deepcopy(raw.get("elements", []))
        by_id = {identifier(part.get("id")): part for part in elements if isinstance(part, dict)}
        if len(by_id) != len(elements):
            fail("needs unique local object IDs.")
        sources, claimed, local = {}, set(), {}
        for record in instances:
            if not isinstance(record, dict):
                fail("needs an instance definition or a reference to a previous scene.")
            name = identifier(record.get("id"))
            if name in local:
                fail("contains duplicate instance IDs in a scene.")
            if "fromScene" in record:
                source = identifier(record["fromScene"])
                previous = library.get((source, name))
                if previous is None or "parts" in record:
                    fail("needs an existing instance ID from an earlier scene.")
                if len(elements) + len(previous) > 16:
                    fail("exceeds sixteen scene objects after expanding instance references.")
                parts = deepcopy(previous)
                if any(part["id"] in by_id for part in parts):
                    fail("contains a collision between imported and local part IDs.")
                motion = translation_keys(record["keyframes"]) if "keyframes" in record else None
                if motion and motion[0][1:3] != [0, 0]:
                    fail("needs instance offsets to start at zero to preserve the incoming pose.")
                elements.extend(parts)
                for part in parts:
                    by_id[part["id"]] = part
                    sources[part["id"]] = source
            else:
                names = record.get("parts")
                if not isinstance(names, list) or not 1 <= len(names) <= 16:
                    fail("needs a nonempty list of local part IDs in each instance.")
                ids = [identifier(key) for key in names]
                if len(set(ids)) != len(ids) or any(key not in by_id for key in ids):
                    fail("needs distinct existing local part IDs for each instance.")
                # Preserve paint order even when the membership list is unordered.
                parts = [item for item in elements if item["id"] in ids]
                motion = rigid_parts(parts)
            for part in parts:
                key = part["id"]
                if key in claimed:
                    fail("cannot assign the same part to two instances.")
                claimed.add(key)
                part.pop("moveWith", None)
                part.pop("keys", None)
                part.pop("keyframes", None)
                if motion and "link" not in part:
                    part["keyframes"] = deepcopy(motion)
            local[name] = parts
        library.update(((scene_id, name), parts) for name, parts in local.items())
        expanded.append({**raw, "elements": elements, "instanceSources": sources,
                         "rigidParts": {part["id"]: name for name, parts in local.items() for part in parts}})
    return expanded


def camera_endpoint(camera, end):
    """Normalized affine transform at either cut, matching sampleSceneCamera."""
    move, amount = camera["move"], camera["amount"]
    pan = move in ("pan-left", "pan-right")
    zoom = amount if pan or (move == "push-in" and end) or (move == "pull-out" and not end) else 0
    focus_x = .5
    if pan:
        focus_x = int(end) if move == "pan-right" else int(not end)
    return 1 + zoom, -zoom * focus_x, -zoom * .4


def carry_pose(beat, placed, previous_scenes, camera):
    if not beat["instanceSources"]:
        return
    previous = {scene["id"]: scene for scene in previous_scenes}
    scale, x, y = camera_endpoint(camera, False)
    for local_id, scene_id in beat["instanceSources"].items():
        part = placed[local_id]
        if "link" in part:  # Its scene-local endpoints already carry the pose.
            continue
        source = previous[scene_id]
        old_id = source["group"]["id"] + "-" + local_id
        old = next(layer for layer in source["slots"] if layer["id"] == old_id)
        old_scale, old_x, old_y = camera_endpoint(source["group"]["camera"], True)
        terminal = old.get("keyframes", [[100, 0, 0]])[-1]
        part.update(x=((old["x"] + terminal[1]) * old_scale + old_x - x) / scale,
                    y=((old["y"] + terminal[2]) * old_scale + old_y - y) / scale,
                    width=old["width"] * old_scale / scale, height=old["height"] * old_scale / scale)
        if "color" in old:
            part["color"] = old["color"]
        if not (.005 <= part["width"] <= 1 and .005 <= part["height"] <= 1):
            fail("needs more space in the new framing for the recurring object's terminal pose.")
