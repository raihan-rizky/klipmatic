from __future__ import annotations

import math
import re

from app.errors import JobError

STAGES = ("room", "table", "studio")
SHOTS = ("wide", "medium", "detail")
POSES = {
    "cat": ("stand", "alert", "retreat", "walk", "sit", "sniff", "eat", "relax"),
    "dog": ("stand", "alert", "retreat", "walk", "sit", "sniff", "eat", "relax"),
    "person": ("stand", "walk", "stop", "crouch", "reach", "offer", "pet", "sit"),
    "kettle": ("still", "pour"), "mug": ("empty", "full"),
    "bowl": ("empty", "full"), "book": ("closed", "open"), "box": ("closed", "open"),
    "phone": ("off", "on"), "ball": ("still", "roll"), "plant": ("still",),
    "treat": ("still", "placed", "gone"),
}
ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,23}\Z")
HEX = re.compile(r"#[0-9a-fA-F]{6}\Z")
TUTORIAL = re.compile(r"\b(tutorial|how\s+to|cara|langkah|panduan|tips|guide|demonstrat\w*)\b", re.IGNORECASE)
POSE_EQUIVALENTS = {
    "cat": (("stand", "walk"), ("alert", "retreat"), ("sniff", "eat")),
    "dog": (("stand", "walk"), ("alert", "retreat"), ("sniff", "eat")),
    "person": (("stand", "walk", "stop"), ("crouch", "sit")),
    "ball": (("still", "roll"),),
    "treat": (("still", "placed"),),
}
VISUAL_INSTRUCTION = (
    'Next emit one JSON storyboard record with 1–6 ordered scenes. This single-scene example shows the exact JSON structure. '
    'Replace the example with the subjects and actions in the brief. '
    '{"type":"storyboard","scenes":[{"id":"roll","name":"Rolling","role":"opening","readingUnits":4,"hasBody":false,'
    '"layout":"statement","visual":{"before":"Ball at the left","action":"Ball rolls across the table","payoff":"Ball rests at the right",'
    '"stage":"table","shot":"medium","subject":"ball","actors":[{"id":"ball","model":"ball","keys":'
    '[[0,-1,0,90,"still"],[18,-0.4,0,90,"roll"],[68,1,0,90,"still"],[100,1,0,90,"still"]]}]}}]} '
    'Each entry needs id, name, role '
    '(opening, beat, closing), readingUnits, hasBody, and layout (use statement with a visual). '
    'For a tutorial, demonstration, or physical story, direct the visual first for EVERY beat. For typography '
    'or a supplied image composition, omit visual and use statement, steps, focus or image (with an owned imageId). '
    'Keep identity, colors and screen direction continuous across cuts. Use a closer framing for a detail or payoff. '
    'Start with the subject already large and visible and its surprising movement under way in the first second. '
    'Skip title cards and intro fades. Use a coherent six-digit hex palette (background, foreground, accent). '
    'The scene visual object has before, action, payoff (one concrete visible state each), '
    'stage (room for floor activity, table for tabletop, studio for neutral), shot (wide, medium, detail), subject (actor ID), and actors. '
    'Actors are {id,model,color?,target?,keys:[[percent,x,z,yaw,pose],...]}. Colors are hex. '
    '2–8 keys per actor in ascending integer percentages, first 0, last 100. x is left/right (-2.6 to 2.6), '
    'z is depth (-1.6 to 1.6, positive in the foreground), yaw is the 2D facing guide (-90 left, 90 right). '
    'Show the actual subject of the brief. Use a few actors, make room for distinct silhouettes, and stage interactions '
    'near enough to make visible contact. Floor and table kit: '
    + '; '.join(f"{model}={','.join(poses)}" for model, poses in POSES.items()) +
    '. The kit animates those illustrated 2D actors. Link reach, offer, pet or pour to another actor by target ID. '
    'For pour, use a mug or bowl to catch the stream, close to the kettle on either side. Use a matching fill change. '
    'Use x/z changes for approach and retreat. Keep a retreating actor facing the cause while moving away. '
    'For a close face-to-hand interaction, keep the centers of a crouching person and a cat or dog roughly 1.5 units apart. '
    'Show the space closing and leave room for both bodies to read in silhouette. '
    'For a placed treat use gone while it has yet to appear, then placed. For an independent approach, hold the other '
    'actor still as the subject chooses to cross the space. A move needs distinct positions; a camera or caption '
    'change alone does not count. In the opening, key meaningful motion between 0 and 20%. Settle into the final '
    'pose so the viewer can recognize the change. Match that state in the next shot when continuous. Use cutIn wipe or fade-through-color only '
    'to mark a meaningful break, otherwise cut on a visible event. Do all of this before drafting words. '
    'Use 2–5 words of caption per beat as support. Set hasBody false unless a second line is essential.'
)

REQUIRED_VISUAL = (
    "Every storyboard scene needs its own complete visual object, including the opening and the closing. "
    "A text-only scene, image card, empty visual or an explanation in place of actors will fail validation. "
    "Keep the whole storyboard record on one line, then send caption records separately."
)

MOTION_STYLE_DIRECTION = {
    "animation-diagram": (
        "Direct this storyboard as Diagram Animasi. Keep a stable explanatory wide or medium frame when following "
        "the same relationship across shots. Change distance, position, direction, or a visible object state with "
        "keys on the objects themselves. For a pair, keep both partners visible to track the gap as it opens or closes. "
        "For a single moving object, key its origin and destination. For a pour, show the kettle and its vessel from "
        "the side, link the target, and key the rising fill inside the vessel for the cross-section. Give each beat "
        "one change the viewer can trace, then hold that relationship across the cut. Skip diagrams made of labels alone."
    ),
    "editorial-cutout": (
        "Direct this storyboard as Editorial Cutout. Compose a short series of graphic cutouts of the actual subjects. "
        "Alternate an establishing composition with a medium or detail view that makes the next action or reaction "
        "readable. Lead with movement or a changing expression. Use a match cut on the same object or direction of "
        "movement when changing scale. For a pour, use detail on the linked kettle and cup so a falling drop and its "
        "impact read, then return to the wider result. For an animal interaction, pick whose reaction matters in each "
        "shot. Give the other actor one meaningful gesture or a still hold. Use quick changes of pose with a readable hold."
    ),
}


def requires_visual(output: dict, instruction: str) -> bool:
    return output["height"] > output["width"] and TUTORIAL.search(instruction or "") is not None


class VisualDirectionError(JobError):
    def __init__(self, detail: str):
        super().__init__("COMPOSITION_INVALID", f"Luna's visual action {detail}", terminal=True)


def fail(detail: str):
    raise VisualDirectionError(detail)


def actor_id(value) -> str:
    if not isinstance(value, str) or not ID.fullmatch(value):
        fail("needs a valid actor ID.")
    return value


def bounded(value, low, high, *, integer=False):
    if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high or (integer and value != int(value)):
        fail("has a keyframe outside the scene limits.")
    return int(value) if integer else value


def normalize_actor(actor) -> dict:
    if not isinstance(actor, dict) or not isinstance(actor.get("model"), str) or actor["model"] not in POSES:
        fail("uses an unsupported actor model.")
    model = actor["model"]
    keys = actor.get("keys")
    if not isinstance(keys, list) or not 2 <= len(keys) <= 8:
        fail("needs two to eight ordered keys per actor.")
    moves = []
    for key in keys:
        if not isinstance(key, list) or len(key) != 5 or key[4] not in POSES[model]:
            fail("uses an unsupported pose or keyframe.")
        moves.append([bounded(key[0], 0, 100, integer=True), bounded(key[1], -2.6, 2.6),
                      bounded(key[2], -1.6, 1.6), bounded(key[3], -180, 180), key[4]])
    if moves[0][0] != 0 or moves[-1][0] != 100 or any(a[0] >= b[0] for a, b in zip(moves, moves[1:])):
        fail("needs ascending keys spanning the entire shot.")
    name = actor_id(actor.get("id"))
    item = {"id": name, "model": model, "keys": moves}
    if actor.get("target") is not None:
        item["target"] = actor_id(actor["target"])
    tone = actor.get("color")
    if isinstance(tone, str) and HEX.fullmatch(tone):
        item["color"] = tone.lower()
    return item


def normalize_visual(data, *, require_change=True) -> dict:
    if not isinstance(data, dict) or data.get("stage") not in STAGES or data.get("shot") not in SHOTS:
        fail("needs a stage and camera shot.")
    cues = {key: data.get(key) for key in ("before", "action", "payoff")}
    if any(not isinstance(cue, str) or not cue.strip() or "\x00" in cue or
           len(cue.encode("utf-16-le", errors="surrogatepass")) > 360 for cue in cues.values()):
        fail("must describe its visible before, action and payoff.")
    actors = data.get("actors")
    if not isinstance(actors, list) or not 1 <= len(actors) <= 5:
        fail("needs one to five recognizable actors or objects.")
    parsed = [normalize_actor(actor) for actor in actors]
    ids = {actor["id"] for actor in parsed}
    subject = actor_id(data.get("subject"))
    if len(ids) != len(parsed) or subject not in ids or any(
        actor.get("target") and (actor["target"] not in ids or actor["target"] == actor["id"]) for actor in parsed
    ):
        fail("points at an unavailable actor.")
    for actor in parsed:
        if require_change and actor["model"] == "kettle" and any(key[4] == "pour" for key in actor["keys"]):
            if not any(target["id"] == actor.get("target") and target["model"] in ("mug", "bowl") for target in parsed):
                fail("needs a mug or bowl to catch the pour.")
    if require_change and not any(change_times(actor) for actor in parsed):
        fail("needs a visible change in the subject, objects or their relationship.")
    return {"stage": data["stage"], "shot": data["shot"], "subject": subject, **cues, "actors": parsed}


def change_times(actor: dict) -> list[int]:
    def visible_change(first, second):
        if math.hypot(first[1] - second[1], first[2] - second[2]) >= .22:
            return first[4] != "gone" or second[4] != "gone"
        return first[4] != second[4] and not any(
            first[4] in group and second[4] in group for group in POSE_EQUIVALENTS.get(actor["model"], ())
        )

    return [right[0] for left, right in zip(actor["keys"], actor["keys"][1:]) if visible_change(left, right)]


def bring_action_forward(visual: dict, frames: int, fps: int) -> None:
    """Keep the first visible action inside the opening second."""
    at = min((time for actor in visual["actors"] for time in change_times(actor)), default=0)
    limit = max(2, min(25, round(.70 * fps * 100 / frames)))
    if at <= limit:
        return
    # Retime the whole shot together so interactions stay synchronized.
    for actor in visual["actors"]:
        keys = actor["keys"]
        retimed = {0: keys[0]}
        for key in keys[1:]:
            percent = key[0]
            target = percent * limit / at if percent <= at else limit + (percent - at) * (100 - limit) / (100 - at)
            mapped = max(1, round(target))
            retimed[mapped] = [mapped, *key[1:]]
        retimed[100] = keys[-1]
        actor["keys"] = list(retimed.values())
        if len(actor["keys"]) > 8:
            actor["keys"].pop(-3)
