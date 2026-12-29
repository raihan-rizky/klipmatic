QUALITY_DIRECTION = {
    "low": "Use the simplest scene geometry, a clear subject and one readable movement per shot.",
    "medium": "Balance scene detail and speed. Use short entrances, clear holds and motivated cuts.",
    "high": "Use richer scene staging, staggered reveals, and distinct foreground and background motion.",
    "max": "Use coordinated subject and camera motion, carefully timed reveals and light accents. "
           "Review every planned shot for the brief's facts, exact text, readability and motion continuity. "
           "Revise the shots that need it before returning the final records.",
}


ENTRANCES = {
    "medium": ("snap", "Gentle entrance", .34, 12),
    "high": ("rise", "Staggered reveal", .68, 16),
    "max": ("bounce", "Spring entrance", .58, 18),
}


def generation_motion_layers(layers, mode, scope_id, limit):
    if mode not in ENTRANCES or limit <= 0:
        return []
    visible = [layer for layer in layers if not layer.get("hidden") and layer["end"] - layer["start"] >= 8]
    visuals = [layer for layer in visible if layer["kind"] not in ("effect", "sound")]
    overlays = []
    if mode == "max" and visuals and not any(layer.get("effect") == "particles" for layer in visible):
        overlays.append({
            "id": f"{scope_id}-auto-particles", "kind": "effect", "name": "Particle drift", "groupId": scope_id,
            "start": min(layer["start"] for layer in visuals), "end": max(layer["end"] for layer in visuals),
            "x": 0, "y": 0, "width": 1, "height": 1, "opacity": 1, "hidden": False,
            "effect": "particles", "targetId": None, "intensity": .82,
        })
    motion_limit = limit - len(overlays)
    texts = [layer for layer in visible if layer["kind"] == "text"]
    images = [layer for layer in visible if layer["kind"] == "image" and layer.get("assetId")]
    main = next((layer for layer in texts if layer["id"].endswith("-title")), None)
    main = main or next(iter(texts or images), None)
    if main is None or not motion_limit:
        return overlays

    result = []

    def add(target, effect, name, intensity, delay, duration):
        start = target["start"] + delay
        end = min(target["end"], start + duration)
        if end - start < 4:
            return
        result.append({
            "id": f"{scope_id}-auto-{effect}", "kind": "effect", "name": name,
            "groupId": target.get("groupId"), "start": start, "end": end,
            "x": 0, "y": 0, "width": 1, "height": 1, "opacity": 1, "hidden": False,
            "effect": effect, "targetId": target["id"], "intensity": intensity,
        })

    targets = {main["id"], main.get("groupId")} - {None}
    existing = {layer["effect"] for layer in visible if layer["kind"] == "effect" and layer["targetId"] in targets}
    if not existing.intersection(("rise", "focus", "snap", "wipe", "bounce")):
        effect, name, intensity, duration = ENTRANCES[mode]
        if effect == "rise" and main["kind"] != "text":
            effect, name = "wipe", "Image reveal"
        add(main, effect, name, intensity, 0, min(duration, (main["end"] - main["start"]) // 3))
    if mode in ("high", "max") and "glow" not in existing:
        add(main, "glow", "Scene glow", .9 if mode == "max" else .44, 2, 42 if mode == "max" else 24)
    if mode == "max":
        accent = next((layer for layer in visible if layer["kind"] == "shape" and layer.get("shape") in ("rectangle", "ellipse")), None)
        accent = accent or next((layer for layer in images if layer["id"] != main["id"]), None)
        if accent:
            add(accent, "heartbeat", "Accent pulse", .54, 12, 32)
    return [*result[:motion_limit], *overlays]


def apply_generation_motion(document, mode, exclude, pending, touched, max_layers):
    if mode not in ENTRANCES:
        return False
    layers = document["layers"]
    groups = [group for group in document["groups"] if not group["hidden"] and group["id"] not in exclude]
    occupied = {layer["id"] for layer in [*layers, *pending] if layer["kind"] != "sound"}
    reserved = occupied | set(touched) | {group["id"] for group in document["groups"]}
    offers = []
    if groups:
        for group in groups:
            members = [layer for layer in layers if layer.get("groupId") == group["id"]]
            offers.extend(generation_motion_layers(members, mode, group["id"], 4))
    elif not document["groups"]:
        offers = generation_motion_layers(layers, mode, "scene", 4)
        for layer in offers:
            layer["groupId"] = None
    available = max_layers - len(occupied)
    # Reserve room for each shot's particles before adding accent motion.
    selected = [layer for layer in sorted(offers, key=lambda layer: layer["effect"] != "particles")
                if layer["id"] not in reserved][:max(0, available)]
    added_ids = {layer["id"] for layer in selected}
    layers.extend(layer for layer in offers if layer["id"] in added_ids)
    return bool(selected)
