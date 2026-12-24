"""Resolve shot-local copies of named rigid artwork before checkpointing."""
from copy import deepcopy

from app.hyperframes.brief_art import animation_keys, fail, identifier
from app.hyperframes.scene_direction import subject_center


def translation_keys(raw, instance, part=None):
    keys = animation_keys(raw)
    if any(key[3:] != [1, 0, 1, 1] for key in keys):
        target = f'"{instance}"' + (f', part "{part}"' if part else "")
        fail(f"needs translation-only keys on a rigid instance ({target}). Keep rotating or revealing details separate.")
    return keys


def rigid_parts(parts, instance):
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
            motion = translation_keys(keys, instance, part["id"])
            if trajectory is not None and trajectory != motion:
                fail("needs the same translation for all rigid parts. Animate independent objects separately.")
            trajectory = motion
    return trajectory


def expand_scene_instances(raw, library, *, repair=False, allow_standalone=False):
    if not isinstance(raw, dict) or not isinstance(raw.get("elements", []), list):
        fail("needs a scene with an array of elements.")
    scene_id = identifier(raw.get("id"))
    instances = raw.get("instances", [])
    if not isinstance(instances, list) or len(instances) > 16 or len(raw.get("elements", [])) > 16:
        fail("needs at most sixteen editable objects and instance records in each scene.")
    if not instances:
        return {**raw, "instanceSources": {}, "rigidParts": {}}
    elements = deepcopy(raw.get("elements", []))
    by_id = {identifier(part.get("id")): part for part in elements if isinstance(part, dict)}
    if len(by_id) != len(elements):
        fail("needs unique local object IDs.")
    sources, claimed, local, seen = {}, set(), {}, set()
    for record in instances:
        if not isinstance(record, dict):
            fail("needs an instance definition or a reference to a previous scene.")
        name = identifier(record.get("id"))
        if name in seen:
            fail("contains duplicate instance IDs in a scene.")
        seen.add(name)
        if "fromScene" in record:
            source = identifier(record["fromScene"])
            previous = library.get((source, name))
            if repair and previous is None:
                # Recover a layer ID used as an instance ID only in the explicitly named source.
                matches = [parts for (shot, _), parts in library.items()
                           if shot == source and any(part["id"] == name for part in parts)]
                if len(matches) == 1:
                    previous = matches[0]
            redundant_parts = (repair and previous and isinstance(record.get("parts"), list)
                               and sorted(part["id"] for part in previous) == sorted(
                                   item for item in record["parts"] if isinstance(item, str))
                               and len(record["parts"]) == len(previous))
            if previous is None or ("parts" in record and not redundant_parts):
                fail(f'needs an existing instance ID from an earlier scene. Instance "{name}" refers to "{source}".')
            if len(elements) + len(previous) > 16:
                fail("exceeds sixteen scene objects after expanding instance references.")
            parts = deepcopy(previous)
            if any(part["id"] in by_id for part in parts):
                fail("contains a collision between imported and local part IDs.")
            motion = translation_keys(record["keyframes"], name) if "keyframes" in record else None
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
            if allow_standalone and len(parts) == 1:
                part = parts[0]
                keys = part.get("keyframes", part.get("keys"))
                if (part["id"] not in claimed and part.get("kind") in ("shape", "image")
                        and not {"link", "moveWith", "drivenBy"}.intersection(part) and keys is not None
                        and any(key[3:] != [1, 0, 1, 1] for key in animation_keys(keys))):
                    # An unused single-object declaration can keep all of its authored motion.
                    claimed.add(part["id"])
                    continue
            motion = rigid_parts(parts, name)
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
    return {**raw, "elements": elements, "instanceSources": sources,
            "rigidParts": {part["id"]: name for name, parts in local.items() for part in parts}}


def expand_instances(scenes):
    library = {}
    return [expand_scene_instances(raw, library) for raw in scenes]


def camera_transform(camera, travel):
    """Normalized affine transform at a given eased progress, matching sampleSceneCamera."""
    move, amount = camera["move"], camera["amount"]
    pan = move in ("pan-left", "pan-right")
    zoom = amount if pan else amount * {"push-in": travel, "pull-out": 1 - travel, "locked": 0}[move]
    focus_x = .5
    if pan:
        focus_x = travel if move == "pan-right" else 1 - travel
    return 1 + zoom, -zoom * focus_x, -zoom * .4


def fit_carried_motion(parts, camera):
    # An oversized shot-local translation can push a previously visible assembly
    # out of frame. Use one factor for every part, keeping the incoming pose.
    members = [part for part in parts if "link" not in part]
    if not members or not any(part.get("keyframes") for part in members):
        return
    endpoints = [camera_transform(camera, t) for t in (0, 1)]

    def clears_view(part):
        for zoom, offset_x, offset_y in endpoints:
            for _, dx, dy, *_ in part.get("keyframes", [[0, 0, 0]]):
                left = offset_x + (part["x"] + dx) * zoom
                top = offset_y + (part["y"] + dy) * zoom
                if not (0 <= left <= 1 - part["width"] * zoom and 0 <= top <= 1 - part["height"] * zoom):
                    return False
        return True

    if all(clears_view(part) for part in members):
        return
    low, high = 0., 1.
    length = members[0]["end"] - members[0]["start"]
    for frame in range(length):
        t = frame / max(1, length - 1)
        zoom, x, y = camera_transform(camera, t * t * (3 - 2 * t))
        for part in members:
            cx, cy = subject_center(part, 100 * t)
            for base, size, center, shift in ((part["x"], part["width"], cx, x), (part["y"], part["height"], cy, y)):
                delta = center - (base + size / 2)
                minimum, maximum = -shift / zoom - base, (1 - shift) / zoom - base - size
                if abs(delta) < 1e-10:
                    if minimum > 1e-8 or maximum < -1e-8:
                        fail("needs a visible incoming pose for every recurring part.")
                else:
                    a, b = sorted((minimum / delta, maximum / delta))
                    low, high = max(low, a), min(high, b)
    if high < low - 1e-8 or high <= 1e-8:
        fail("needs room for the recurring object to move in its requested direction.")
    for part in members:
        for key in part.get("keyframes", []):
            key[1] *= high
            key[2] *= high


def carry_pose(beat, placed, previous_scenes, camera):
    if not beat["instanceSources"]:
        return
    previous = {scene["id"]: scene for scene in previous_scenes}
    scale, x, y = camera_transform(camera, 0)
    assemblies = {}
    for local_id, scene_id in beat["instanceSources"].items():
        part = placed[local_id]
        assemblies.setdefault(beat["rigidParts"][local_id], []).append(part)
        source = previous[scene_id]
        old_id = source["group"]["id"] + "-" + local_id
        old = next(layer for layer in source["slots"] if layer["id"] == old_id)
        if "color" in old:
            part["color"] = old["color"]
        if "link" in part:  # Its scene-local endpoints already carry the pose.
            continue
        old_scale, old_x, old_y = camera_transform(source["group"]["camera"], 1)
        terminal = old.get("keyframes", [[100, 0, 0]])[-1]
        part.update(x=((old["x"] + terminal[1]) * old_scale + old_x - x) / scale,
                    y=((old["y"] + terminal[2]) * old_scale + old_y - y) / scale,
                    width=old["width"] * old_scale / scale, height=old["height"] * old_scale / scale)
        if not (.005 <= part["width"] <= 1 and .005 <= part["height"] <= 1):
            fail("needs more space in the new framing for the recurring object's terminal pose.")
    for parts in assemblies.values():
        fit_carried_motion(parts, camera)
