"""Compile and save ready shots while keeping unresolved shot intervals for Retry."""

from psycopg.types.json import Jsonb

from app.errors import JobError
from app.hyperframes.action_direction import VisualDirectionError
from app.hyperframes.brief_art import fail
from app.hyperframes.brief_planner import (
    MAX_TRACKS, brief_intent, brief_outline, compile_draft_shots, duplicate_caption_labels, scene_transition,
)
from app.hyperframes.layer_state import insert_layer
from app.hyperframes.lease import assert_lease
from app.hyperframes.sound_cues import apply_sound_cues, build_sound_plan
from app.hyperframes.storyboard import compile_storyboard_scene, fits_text_limit


def draft_state(run):
    return {"outline": [], "approved": {}, "errors": {}, **(run.get("shotRepair") or {}), "attempt": 0, "limit": 0}


def unfinished(state):
    return [shot for shot in state["outline"] if shot["id"] not in state["approved"]]


def repair_context(state, direction="Fill the missing shots using the existing timing."):
    errors = state["errors"]
    ready = []
    for shot in state["outline"]:
        approved = state["approved"].get(shot["id"])
        if approved is not None:
            beat = approved.get("beat", {})
            ready.append({**shot, **{key: beat[key] for key in ("before", "action", "payoff") if key in beat}})
    return {
        "direction": direction,
        "intent": state.get("intent"),
        "pending": [{**shot, "issue": errors.get(shot["id"])} for shot in unfinished(state)],
        "ready": ready,
        "issue": state.get("issue"),
    }


def shot_records(records, state, run, output, fonts):
    boards = [record for record in records if record.get("type") == "storyboard"]
    if len(boards) != 1:
        fail("needs one complete illustrated storyboard in JSON.")
    scenes = boards[0].get("scenes")
    if not state["outline"]:
        source = next((record for record in records if record.get("type") == "intent"), {})
        try:
            state["intent"] = brief_intent(source, run["prompt"])
        except VisualDirectionError:
            state["intent"] = {"mode": "typography" if source.get("mode") == "typography" else "visual",
                               "subjects": {}, "action": None, "coupling": None}
        state["outline"] = brief_outline(scenes, output, run, fonts)
    pending = {shot["id"] for shot in unfinished(state)}
    originals, captions, errors = {}, {}, {}
    for raw in scenes if isinstance(scenes, list) else []:
        key = raw.get("id") if isinstance(raw, dict) else None
        if not isinstance(key, str) or key not in pending:
            continue
        if key in originals:
            errors[key] = "Provide exactly one illustrated record for this shot."
        originals[key] = raw
    for record in records:
        key = record.get("id")
        if record.get("type") != "scene" or not isinstance(key, str) or key not in pending:
            continue
        if key in captions and record != captions[key]:
            errors[key] = "Provide one caption for this shot."
        captions[key] = record
    errors.update({key: "The response omitted this assigned shot." for key in pending - originals.keys()})
    sound = next((record.get("cues") for record in records if record.get("type") == "sounds"), None)
    return originals, captions, errors, sound if isinstance(sound, list) else []


def authored_shots(compiled, captions, sounds):
    result = {}
    for key, beat in compiled.items():
        caption = captions.get(key, {})
        try:
            layers = compile_storyboard_scene(beat, caption)
        except JobError as error:
            if error.code != "COMPOSITION_INVALID":
                raise
            if beat.get("titleQuote"):
                continue
            alternate = caption.get("shortHeadline")
            if fits_text_limit(alternate, 240) and alternate.strip():
                layers = compile_storyboard_scene(beat, {"headline": alternate})
            else:
                title_id = beat.get("titleLayerId", beat["group"]["id"] + "-title")
                layers = [layer for layer in beat["slots"] if layer["id"] != title_id]
        duplicates = duplicate_caption_labels(beat, layers)
        layers = [layer for layer in layers if layer["id"] not in duplicates]
        if any(layer["kind"] != "background" for layer in layers):
            result[key] = {"beat": beat, "layers": layers,
                           "sounds": [cue for cue in sounds if isinstance(cue, dict) and cue.get("sceneId") == key]}
    return result


def add_shots(document, state, candidates, prompt, *, reserved=()):
    """Insert new groups back into their timeline order while preserving editor changes."""
    groups = document["groups"]
    layers = document["layers"]
    occupied = {item["id"] for item in [*groups, *layers]} | set(reserved)
    visuals = sum(layer["kind"] != "sound" for layer in layers)
    assets = {layer["assetId"] for layer in layers if layer["kind"] == "image" and layer.get("assetId")}
    ordered_groups = [f"scene-{shot['id']}" for shot in state["outline"]]
    added, errors = {}, {}
    for index, shot in enumerate(state["outline"]):
        key = shot["id"]
        if key not in candidates:
            continue
        entry = candidates[key]
        group, incoming = entry["beat"]["group"], entry["layers"]
        ids = {item["id"] for item in [group, *incoming]}
        images = assets | {layer["assetId"] for layer in incoming if layer["kind"] == "image" and layer.get("assetId")}
        room_for_pending = 2 * sum(
            following["id"] not in state["approved"] and following["id"] not in added
            for following in state["outline"] if following["id"] != key
        )
        if (len(ids) != 1 + len(incoming) or occupied.intersection(ids) or len(groups) >= MAX_TRACKS
                or visuals + len(incoming) + room_for_pending > MAX_TRACKS or len(images) > 5):
            errors[key] = "Fit the artwork in the remaining timeline tracks using distinct layer IDs."
            continue
        following = set(ordered_groups[index + 1:])
        before = [layer["id"] for layer in layers if layer.get("groupId") in following]
        group_position = next((i for i, current in enumerate(groups) if current["id"] in following), len(groups))
        groups.insert(group_position, group)
        for layer in incoming:
            insert_layer(layers, layer, before)
        occupied.update(ids)
        visuals += len(incoming)
        assets = images
        added[key] = entry
    by_group_id = {group["id"]: group for group in groups}
    transitions = list(document.get("sceneTransitions", []))
    for index, shot in enumerate(state["outline"][1:], 1):
        previous_key, key = state["outline"][index - 1]["id"], shot["id"]
        if key not in added and previous_key not in added:
            continue
        source, target = by_group_id.get(ordered_groups[index - 1]), by_group_id.get(ordered_groups[index])
        entry = added.get(key) or state["approved"].get(key)
        if (not entry or not source or not target or source["end"] != target["start"]
                or any(t["fromGroupId"] == source["id"] and t["toGroupId"] == target["id"] for t in transitions)):
            continue
        transition = scene_transition(entry["beat"], document["output"], prompt, source["id"])
        if transition:
            transitions.append(transition)
    if transitions or "sceneTransitions" in document:
        document["sceneTransitions"] = transitions
    return added, errors


def current_scene(conn, job):
    row = conn.execute("""select document, pending, touched_layers from hyperframe_layer_scenes
        where revision_id=%s and project_id=%s for update""", (job.payload["revision_id"], job.project_id)).fetchone()
    if row is None:
        raise JobError("COMPOSITION_INVALID", "The revision is no longer available.", terminal=True)
    return row


def save_draft(conn, job, run, state, records, starter, image_ids, fonts):
    assert_lease(conn, job)
    document, pending, touched = current_scene(conn, job)
    added = {}
    try:
        output = document["output"]
        originals, captions, errors, sounds = shot_records(records, state, run, output, fonts)
    except VisualDirectionError as error:
        state["issue"] = str(error)
    else:
        state.pop("issue", None)
        compiled = compile_draft_shots(state["outline"], originals, state["intent"], document,
                                      image_ids, fonts, run, starter, errors)
        candidates = authored_shots(compiled, captions, sounds)
        for key in compiled.keys() - candidates.keys():
            errors[key] = "This shot needs visible artwork or valid caption text."
        added, conflicts = add_shots(document, state, candidates, run["prompt"],
                                    reserved=[*touched, *(item["id"] for item in pending)])
        state["errors"] = {**errors, **conflicts}
        state["approved"].update({key: {"beat": item["beat"]} for key, item in added.items()})

    sounds = {}
    if added:
        plan = {"scenes": [item["beat"] for item in added.values()]}
        cues = [cue for item in added.values() for cue in item["sounds"]]
        sound_plan = build_sound_plan(run, job.payload["run_id"], {"cues": cues}, document["output"], plan)
        if sound_plan is not None:
            published = apply_sound_cues(document, pending, touched, sound_plan, [], finished=True)
            sounds = {"soundPlan": sound_plan, "publishedSoundIds": published}
            run.update(sounds)

    assert_lease(conn, job)
    if added:
        conn.execute("""update hyperframe_layer_scenes set document=%s,sequence=sequence+1,updated_at=now()
            where revision_id=%s""", (Jsonb(document), job.payload["revision_id"]))
        conn.execute("select record_layer_generation_stage(%s,%s,'first_content',null)", (job.payload["run_id"], job.attempts))
        conn.execute("""update hyperframe_layer_run_attempts set first_ready_at=coalesce(first_ready_at,clock_timestamp()),
            first_layer_at=coalesce(first_layer_at,clock_timestamp()), ready_count=ready_count+%s
            where run_id=%s and attempt=%s and finished_at is null""",
            (sum(len(entry["layers"]) for entry in added.values()), job.payload["run_id"], job.attempts))
    conn.execute("update hyperframe_layer_runs set request=request || %s where id=%s",
                 (Jsonb({"shotRepair": state, **sounds}), job.payload["run_id"]))
    conn.execute("""update hyperframe_layer_run_attempts set updated_at=clock_timestamp(),
        first_plan_at=case when %s then coalesce(first_plan_at,clock_timestamp()) else first_plan_at end
        where run_id=%s and attempt=%s and finished_at is null""",
        (bool(state["outline"]), job.payload["run_id"], job.attempts))
    conn.execute("update jobs set updated_at=clock_timestamp() where id=%s", (job.id,))
    conn.commit()
