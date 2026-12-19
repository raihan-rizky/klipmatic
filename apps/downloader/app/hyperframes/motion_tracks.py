from __future__ import annotations

from math import radians, sin


ACTOR_NAMES = {
    "cat": "Cat", "dog": "Dog", "person": "Person", "kettle": "Kettle", "mug": "Cup",
    "bowl": "Bowl", "book": "Book", "box": "Box", "phone": "Phone", "ball": "Ball",
    "plant": "Plant", "treat": "Treat",
}
ANIMALS = {"cat", "dog"}
VESSELS = {"mug", "bowl"}


def pouring_pairs(actors):
    by_id = {actor["id"]: actor for actor in actors}
    for actor in actors:
        target = by_id.get(actor.get("target"))
        if actor["model"] == "kettle" and target and target["model"] in VESSELS:
            yield actor, target


def motion_shots(visual: dict, duration: int, fps: int, opening: bool) -> list[dict]:
    """Freeze framing at generation time so moving a layer keeps its neighbors in place."""
    actors = visual["actors"]
    subject = next(actor for actor in actors if actor["id"] == visual["subject"])
    visible = [actor for actor in actors if actor["model"] != "plant" or actor is subject]

    def extent(cast):
        positions = [key[1] for actor in cast for key in actor["keys"]]
        return min(positions), max(positions)

    def shot(at, center, scale, height_scale, anchor, portrait_floor, landscape_floor):
        return dict(at=at, center=center, widthScale=scale, heightScale=height_scale, anchor=anchor,
                    portraitFloor=portrait_floor, landscapeFloor=landscape_floor)

    left, right = extent(visible)
    framing = visual["shot"]
    if visual["motionStyle"] == "animation-diagram":
        person = any(actor["model"] == "person" for actor in visible)
        comparison = person and any(actor["model"] in ANIMALS for actor in visible)
        zoom = {"wide": 2.65, "medium": 2.25, "detail": 1.9}[framing]
        span = max(4.6, 2 * max(abs(left), abs(right)) + 1.55) if comparison else max(zoom, right - left + 1.65)
        return [shot(0, 0 if comparison else (left + right) / 2, .84 / span, .21 if person else .36, .475, .55, .72)]

    kettle, vessel = next(pouring_pairs(actors), (None, None))
    establishing = shot(0, (left + right) / 2, (.80 if framing == "wide" else .90) / (right - left + 1.86),
                        .31, .44 if vessel else .48, .56, .73)
    switch = None
    if opening and kettle:
        first_pour = next((i for i, key in enumerate(kettle["keys"]) if key[4] == "pour"), None)
        if first_pour is not None:
            entry = kettle["keys"][first_pour - 1][0] if first_pour else 0
            switch = entry + .30 * fps * 100 / max(1, duration - 1)
    elif opening and subject["model"] in ANIMALS:
        switch = next((key[0] for key in subject["keys"] if key[4] == "retreat" and key[0] > 0), None)
    if switch is None and framing != "detail":
        return [establishing]

    focus = vessel or subject
    near, far = extent([focus])
    animal = focus["model"] in ANIMALS
    facing = -1 if sin(radians(focus["keys"][0][3])) < -.12 else 1
    padding = 1.5 if vessel else 1.73 if animal else 1.86
    closeup = shot(switch or 0, (near + far) / 2 + (.44 * facing if animal else 0),
                   .93 / (far - near + padding), .47, .57 if vessel else .48, .63, .81)
    if switch and switch < 100:
        return [establishing, closeup]
    return [closeup] if switch is None else [establishing]


def motion_parts(visual: dict, group_id: str):
    """Return native tracks in paint order. Attachments refer to track IDs, not paint order."""
    style = visual["motionStyle"]
    actors = visual["actors"]
    by_id = {actor["id"]: actor for actor in actors}
    pairs = list(pouring_pairs(actors))
    receivers = {target["id"] for _, target in pairs}
    kettle_targets = {actor["id"]: target for actor, target in pairs}
    ids = {actor["id"]: f"{group_id}-actor-{actor['id']}" for actor in actors}
    diagram = style == "animation-diagram"
    yield "stage", "Stage artwork", {"type": "stage", "style": style, "stage": visual["stage"]}
    if diagram and not pairs:
        pet = next((actor for actor in actors if actor["model"] in ANIMALS), None)
        person = next((actor for actor in actors if actor["model"] == "person"), None)
        mover = pet if pet and person else by_id[visual["subject"]]
        reference = person if pet and person else by_id.get(mover.get("target"))
        origin, *rest = mover["keys"]
        travels = any(key[1:3] != origin[1:3] for key in rest)
        if reference or travels:
            yield "distance", "Distance guide", {
                "type": "distance", "style": style, "sourceId": ids[mover["id"]],
                **({"targetId": ids[reference["id"]]} if reference else {}),
            }
    for actor in sorted(actors, key=lambda actor: actor["keys"][0][2]):
        cue = {key: value for key, value in actor.items() if key != "target"}
        target = kettle_targets.get(actor["id"])
        part = {
            "type": "actor", "style": style, "actor": cue,
            **({"targetId": ids[actor["target"]]} if "target" in actor else {}),
            **({"pourAnchor": {"model": target["model"], "x": target["keys"][0][1], "z": target["keys"][0][2]}} if target else {}),
            **({"vessel": True} if actor["id"] in receivers else {}),
        }
        yield f"actor-{actor['id']}", ACTOR_NAMES[actor["model"]], part
        if actor["id"] in receivers:
            yield f"fill-{actor['id']}", "Water level", {"type": "fill", "style": style, "sourceId": ids[actor["id"]]}
    for kettle, vessel in pairs:
        link = {"style": style, "sourceId": ids[kettle["id"]], "targetId": ids[vessel["id"]]}
        yield f"stream-{kettle['id']}", "Pour stream", {"type": "stream", **link}
        if not diagram:
            yield f"ripple-{kettle['id']}", "Impact ripple", {"type": "ripple", **link}
