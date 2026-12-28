import json
import math
import re
from functools import lru_cache
from pathlib import Path

from app.hyperframes.mechanism_art import FINISH


MAX_SOUND_LAYERS = 12


@lru_cache(maxsize=1)
def sound_catalog() -> dict[str, dict]:
    root = Path(__file__).resolve().parents[4]
    originals = root / "packages/hyperframes/assets/original-sounds.json"
    imports = root / "packages/hyperframes/assets/kenney-sounds.json"
    sounds = [*json.loads(originals.read_text(encoding="utf-8")), *json.loads(imports.read_text(encoding="utf-8"))["sounds"]]
    return {sound["id"]: sound for sound in sounds}


def sound_candidates(prompt, catalog):
    """A named cue constrains the shortlist. Generic sound direction keeps the full catalog."""
    def normalize(text):
        return " ".join(re.findall(r"[^\W_]+", text.casefold()))

    brief = " " + normalize(prompt).replace("pop lembut", "soft pop") + " "
    words = set(brief.split())
    named, related = [], []
    for sound in catalog.values():
        name, description = normalize(sound["name"]), normalize(sound["group"])
        if any(" " + phrase + " " in brief for phrase in (normalize(sound["id"]), name, description)):
            named.append(sound)
        else:
            score = len(words.intersection((name + " " + description).split()))
            if score:
                related.append((score, sound))
    if not named:
        return list(catalog.values())
    named.sort(key=lambda sound: sound["id"])
    related.sort(key=lambda match: (-match[0], match[1]["id"]))
    return named + [sound for _, sound in related[:max(0, MAX_SOUND_LAYERS - len(named))]]


def sound_direction(guided: bool, grouped_preset: bool = False) -> str:
    sample = {"soundId": "builtin:sfx:whoosh", "at": 20}
    if guided:
        sample["sceneId"] = "hook"
    record = json.dumps({"type": "sounds", "cues": [sample]}, separators=(",", ":"))
    scope = "After the storyboard and before the first scene" if guided else "Before the first layer"
    position = "within the named storyboard scene" if guided else (
        "within the preset's soundGroup frame range" if grouped_preset else "within the full composition"
    )
    return (
        f"{scope}, emit one sound plan like {record}. "
        f"The at value is a percentage from 0 up to 100 {position}, excluding 100. "
        "Use only exact sound IDs from soundCatalog, whose columns are ID, name, description, category, and duration in seconds. "
        "Choose 1–12 short effects for visible actions, cuts or reveals. Leave breathing room between accents. "
        "Time the first audible part of each effect, allowing room for the buildup of a sweep."
    )


def contact_cues(beat, capacity, fps):
    """Accent actual engagements, reserving room for a final mechanical stop."""
    contacts = beat["contacts"]
    group = beat["group"]
    seconds = (group["end"] - group["start"]) / fps
    if beat["mechanism"] == "drive":
        return [{"sceneId": beat["id"], "at": at, "soundId": "builtin:sfx:lever-throw"}
                for at in contacts[:capacity]]
    count = min(len(contacts), capacity - 1, max(1, round(seconds)))
    sound = "tooth-lock" if beat["mechanism"] == "interlock" else "gear-mesh"
    accents = []
    for i in range(count):
        index = round(i * (len(contacts) - 1) / max(1, count - 1))
        at = contacts[index]
        if (FINISH - at) * seconds / 100 >= .16:
            accents.append({"sceneId": beat["id"], "at": at, "soundId": "builtin:sfx:" + sound})
    return [*accents, {"sceneId": beat["id"], "at": FINISH, "soundId": "builtin:sfx:axle-stop"}]


def automatic_cues(storyboard, fps):
    if not storyboard:
        return [{"soundId": "builtin:sfx:pop", "at": 0}]

    cues = []
    cuts = {cut["toGroupId"]: cut["style"] for cut in storyboard.get("transitions", [])}
    for beat in storyboard["scenes"]:
        if beat.get("mechanism"):
            cues.extend(contact_cues(beat, MAX_SOUND_LAYERS // len(storyboard["scenes"]), fps))
            continue
        motions = []
        reveals = []
        group = beat["group"]
        for item in beat.get("slots", []):
            keys = item.get("keyframes", [])
            if item.get("hidden") or item["kind"] not in ("shape", "image"):
                continue
            left = item.get("start", group["start"])
            right = item.get("end", group["end"])
            def scene_time(percent):
                return ((left - group["start"]) * 100 + (right - left) * percent) / (group["end"] - group["start"])

            for start, end in zip(keys, keys[1:]):
                if start[5] * start[6] < .2 and end[5] * end[6] > .8:
                    reveals.append(scene_time(end[0]))
                distance = math.hypot(end[1] - start[1], end[2] - start[2])
                if distance > .01 and max(start[5], end[5]) > 0 and max(start[6], end[6]) > 0:
                    motions.append((distance, scene_time(start[0]), scene_time(end[0])))

        scene = {"sceneId": beat["id"]}
        sweep = motions or cuts.get(group["id"]) == "wipe"
        onset = min((motion[1] for motion in motions), default=0)
        cues.append({**scene, "soundId": "builtin:sfx:whoosh" if sweep else "builtin:sfx:pop", "at": onset})
        if not motions and not reveals:
            continue
        # Leave at least a second between a sweep and its landing.
        landing = min(reveals) if reveals else max(motions)[2]
        gap_frames = (landing - onset) * (group["end"] - group["start"]) / 100
        if landing < 98 and gap_frames >= fps:
            accent = "builtin:sfx:bell" if reveals else "builtin:sfx:click"
            cues.append({**scene, "soundId": accent, "at": landing})
    return cues


def sync_mechanical_cues(cues, storyboard, fps):
    if not storyboard or not any(beat.get("mechanism") for beat in storyboard["scenes"]):
        return cues
    proposed = cues if isinstance(cues, list) else []
    synced = []
    slots = MAX_SOUND_LAYERS // len(storyboard["scenes"])
    for beat in storyboard["scenes"]:
        choices = [cue for cue in proposed if isinstance(cue, dict) and cue.get("sceneId") == beat["id"]
                   and isinstance(cue.get("soundId"), str) and cue["soundId"] in sound_catalog()
                   and type(cue.get("at")) in (int, float) and 0 <= cue["at"] < 100]
        if not beat.get("mechanism"):
            synced.extend(choices[:slots] or automatic_cues({"scenes": [beat]}, fps))
            continue
        contacts = contact_cues(beat, slots, fps)
        # Place short selected accents at the nearest real contact and keep
        # the remaining engagements audible even if the provider sent one cue.
        for choice in choices[:slots]:
            nearest = min(contacts, key=lambda cue: abs(cue["at"] - choice["at"]))
            nearest["soundId"] = choice["soundId"]
        synced.extend(contacts)
    return synced


def plan_sound_cues(cues, output: dict, storyboard: dict | None, *, preset_group: dict | None = None,
                    run_id: str | None = None) -> list[dict]:
    if not isinstance(cues, list):
        return []
    catalog = sound_catalog()
    groups = {beat["id"]: beat["group"] for beat in storyboard["scenes"]} if storyboard else {}
    fps = output["fps"]
    total = output["duration"] * fps
    planned = []
    seen = set()
    prefix = f'sfx-{run_id}' if run_id else 'sfx'
    for cue in cues:
        if not isinstance(cue, dict):
            continue
        sound_id, at, scene_id = cue.get("soundId"), cue.get("at"), cue.get("sceneId")
        if not isinstance(sound_id, str) or type(at) not in (int, float) or not 0 <= at < 100:
            continue
        sound = catalog.get(sound_id)
        group = groups.get(scene_id) if storyboard and isinstance(scene_id, str) else None
        if not sound or (storyboard and not group) or (not storyboard and scene_id is not None):
            continue
        if not storyboard:
            group = preset_group
        left, right = (group["start"], group["end"]) if group else (0, total)
        start = min(right - 1, left + int((right - left) * at / 100))
        group_id = group["id"] if group else None
        key = (group_id, start, sound_id)
        if key in seen:
            continue
        seen.add(key)
        layer = {
            "id": f"{prefix}-{len(planned) + 1}", "name": sound["name"], "kind": "sound",
            "soundId": sound_id, "sourceOffset": 0, "volume": .65, "start": start,
            "end": min(right, start + math.ceil(sound["duration"] * fps)), "groupId": group_id,
            "hidden": False, "x": 0, "y": 0, "width": 1, "height": 1, "opacity": 1,
        }
        planned.append({"layer": layer, "range": [left, right], "finishOnly": storyboard is None})
        if len(planned) == MAX_SOUND_LAYERS:
            break
    return planned


def apply_sound_cues(document: dict, pending: list, touched: list, plan: list, published: list, *, finished=False) -> list[str]:
    layers = document["layers"]
    groups = {group["id"]: group for group in document["groups"]}
    ready = [layer for layer in layers if layer["kind"] not in ("effect", "sound") and
             (layer["kind"] != "image" or layer.get("assetId"))]
    ready_groups = {layer.get("groupId") for layer in ready}
    reserved = {layer["id"] for layer in [*layers, *pending]} | set(groups) | set(touched)
    count = sum(layer["kind"] == "sound" for layer in layers)
    settled = list(published)
    for cue in plan:
        layer = cue["layer"]
        layer_id, group_id = layer["id"], layer["groupId"]
        if layer_id in settled:
            continue
        if layer_id in reserved or count >= MAX_SOUND_LAYERS:
            settled.append(layer_id)
            continue
        if cue.get("finishOnly") and not finished:
            continue
        if group_id is None:
            if not finished or not ready:
                continue
        elif group_id in groups and group_id in ready_groups:
            group = groups[group_id]
            original_start, original_end = cue["range"]
            if group["end"] - group["start"] == original_end - original_start:
                offset = group["start"] - original_start
                layer = {**layer, "start": layer["start"] + offset, "end": layer["end"] + offset}
        else:
            continue
        layers.append(layer)
        count += 1
        settled.append(layer_id)
    return settled


def build_sound_plan(run, run_id, event, output, storyboard=None):
    if run["mode"] != "scene" or not run.get("soundEffects") or run.get("soundPlan") or run.get("publishedSoundIds"):
        return
    requested = sync_mechanical_cues(event.get("cues"), storyboard, output["fps"])
    prompt = run.get("prompt", "").casefold()
    soft_pop = storyboard and ("pop lembut" in prompt or "soft pop" in prompt)
    cues = plan_sound_cues(requested, output, storyboard, preset_group=run.get("soundGroup"),
                           run_id=run_id)
    if not cues and not soft_pop:
        cues = plan_sound_cues(automatic_cues(storyboard, output["fps"]), output, storyboard, preset_group=run.get("soundGroup"),
                               run_id=run_id)
    if soft_pop:
        if not any(cue["layer"]["soundId"] == "builtin:sfx:pop" for cue in cues):
            accents = []
            for beat in storyboard["scenes"]:
                if beat.get("mechanism"):
                    # Substitute a contact accent so the final stop still has a sound slot.
                    first = min((cue for cue in requested if cue["sceneId"] == beat["id"]),
                                key=lambda cue: cue["at"], default=None)
                    if first is not None:
                        first["soundId"] = "builtin:sfx:pop"
                        continue
                accents.append({"sceneId": beat["id"], "soundId": "builtin:sfx:pop", "at": 0})
            cues = plan_sound_cues(accents + (requested if isinstance(requested, list) else []),
                                   output, storyboard, run_id=run_id)
        for cue in cues:
            if cue["layer"]["soundId"] == "builtin:sfx:pop":
                cue["layer"]["volume"] = .30
    return cues
