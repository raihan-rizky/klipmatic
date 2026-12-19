from __future__ import annotations

import json
import re

from app.errors import JobError


INSTANCE_ID = re.compile(r"[a-z][a-z0-9-]{0,27}\Z")


def module_error(message):
    raise JobError("COMPOSITION_INVALID", message, terminal=True)


def module_prompt(catalog, request, document, image_ids, fonts):
    entries = [{
        "module": entry["id"], "use": entry["description"], "frames": entry["group"]["end"],
        "fills": [layer["id"].removeprefix("template-") for layer in entry["layers"] if layer["kind"] == "text"],
        "layers": len(entry["layers"]),
    } for entry in catalog["entries"]]
    carried = [{key: layer[key] for key in ("id", "kind", "name", "start", "end", "groupId", "text") if key in layer}
               for layer in document["layers"] if layer["kind"] != "sound"]
    data = {"instruction": request.get("prompt"), "output": document["output"], "modules": entries,
            "currentLayers": carried, "currentGroups": document["groups"], "ownedImages": image_ids, "fonts": fonts}
    return "\n".join((
        "Compose an editable motion-graphics timeline using a short sequence of supplied modules.",
        'After the estimate, send {"type":"plan","modules":[{"id":"hook","module":"kinetic-title","start":0,"end":120}]}.',
        "Use unique lowercase instance IDs (up to 28 characters). Place each beat as an integer frame range at 30 fps.",
        "Leave existing layers and groups intact. Use overlays where beats overlap.",
        "A diagram-callout may specify attachTo with another module instance ID or an existing group ID.",
        "A primary beat may specify transition wipe to enter at its start.",
        'Then fill each text slot with its own line, for example {"type":"layer","layer":{"id":"m-hook-title","text":"Your title"}}.',
        "The layer ID is m-<instance ID>-<fill name>. Only emit the specified text fills. Do not invent numerical facts.",
        'If the modules cannot express the request, use {"type":"plan","slots":[{"id":"headline","kind":"text","name":"Title","start":0,"end":120}]} instead.',
        "For this freeform plan emit one layer record for each slot. Use normalized x/y/width/height and fractional text size, owned image IDs and six-digit hex colors.",
        'Finish with {"type":"done"}. Return newline-delimited JSON without Markdown or code.',
        json.dumps(data, ensure_ascii=False, separators=(",", ":")),
    ))


def expand_module_plan(event, catalog, document, limit):
    specs = event.get("modules")
    if catalog.get("version") != 1 or not isinstance(specs, list) or not 1 <= len(specs) <= limit:
        module_error("The starter plan is unavailable or empty.")
    definitions = {entry["id"]: entry for entry in catalog["entries"]}
    total = document["output"]["duration"] * document["output"]["fps"]
    instances = {}
    for item in specs:
        if not isinstance(item, dict) or set(item) - {"id", "module", "start", "end", "attachTo", "transition"}:
            module_error("The starter plan contains an invalid item.")
        key, module, start, end = (item.get(field) for field in ("id", "module", "start", "end"))
        if not isinstance(key, str) or not INSTANCE_ID.fullmatch(key) or key in instances:
            module_error("Each starter needs a unique ID.")
        if not isinstance(module, str) or module not in definitions or type(start) is not int or type(end) is not int or not 0 <= start < end <= total:
            module_error("The starter or its timing is unavailable.")
        if item.get("transition") not in (None, "wipe"):
            module_error("The starter transition is unavailable.")
        instances[key] = (item, definitions[module])

    base_groups = {group["id"]: group for group in document["groups"]}
    planned, groups = [], []
    for key, (item, definition) in instances.items():
        prefix = "m-" + key + "-"
        start, end = item["start"], item["end"]
        group_id = prefix + "style"
        anchor = item.get("attachTo")
        if anchor is not None:
            if not isinstance(anchor, str) or item["module"] != "diagram-callout":
                module_error("Only a diagram callout can attach to a starter.")
            if anchor in instances and anchor != key and not instances[anchor][0].get("attachTo"):
                target = instances[anchor][0]
                target_start, target_end = target["start"], target["end"]
                group_id = "m-" + anchor + "-style"
            elif anchor in base_groups:
                target_start, target_end = base_groups[anchor]["start"], base_groups[anchor]["end"]
                group_id = anchor
            else:
                module_error("The diagram callout needs an available starter target.")
            start, end = max(start, target_start), min(end, target_end)
            if start >= end or item.get("transition"):
                module_error("The diagram callout must overlap its target.")
        else:
            groups.append({**definition["group"], "id": group_id, "start": start, "end": end})

        for native in definition["layers"]:
            target_id = native.get("targetId")
            finish = end if native["end"] == definition["group"]["end"] else min(end, start + native["end"])
            layer = {**native, "id": prefix + native["id"].removeprefix("template-"),
                     "groupId": group_id, "start": start, "end": finish}
            if target_id:
                layer["targetId"] = prefix + target_id.removeprefix("template-")
            planned.append(layer)
        if item.get("transition") == "wipe":
            planned.append({"id": prefix + "transition", "name": "Wipe in", "kind": "effect", "effect": "wipe",
                            "intensity": .9, "start": start, "end": min(end, start + 18), "groupId": group_id,
                            "targetId": group_id, "x": 0, "y": 0, "width": 1, "height": 1, "opacity": 1, "hidden": False})
        if len(planned) + len(document["layers"]) > limit:
            module_error("The starter plan exceeds the timeline layer limit.")
    return planned, groups
