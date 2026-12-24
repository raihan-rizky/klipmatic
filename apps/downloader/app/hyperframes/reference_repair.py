"""Review and publish editable reference shots independently of unfinished shots."""

from copy import deepcopy
from time import monotonic

from psycopg.types.json import Jsonb

from app.errors import JobError
from app.hyperframes import reference_review, reference_style
from app.hyperframes.action_direction import VisualDirectionError
from app.hyperframes.brief_art import fail
from app.hyperframes.brief_planner import (
    MAX_TRACKS, brief_intent, brief_outline, compile_reference_shots, duplicate_caption_labels,
    scene_transition, validate_brief_coverage,
)
from app.hyperframes.brief_profiles import profile_for
from app.hyperframes.layer_state import insert_layer
from app.hyperframes.lease import assert_lease
from app.hyperframes.storyboard import compile_storyboard_scene

MAX_REPAIRS = 3
REVIEW_BUDGET_SECONDS = 240
REVIEW_ATTEMPT_SECONDS = 75
INCOMPLETE_RESPONSE = ("COMPOSITION_INVALID", "LAYER_STREAM_INCOMPLETE")
REPAIR_STRATEGIES = (
    "Correct each listed defect in place. Retain the beat and build any reused subject as local editable objects. "
    "Put turns and reveals on standalone artwork or native model parts.",
    "Redraw each unfinished shot from a fresh staging angle in the reference medium. Use fewer, more detailed "
    "objects and show a clear change in the subject's pose, placement or visible structure.",
    "Build each unfinished shot around one recognizable subject event with a strong start and end pose. "
    "Use the reference's clearest artwork and motion techniques, focusing the frame on that event.",
)
RESUME_DIRECTION = "Continue the saved generation. Use the latest errors to finish the remaining shots in the selected style."


def unfinished(state):
    return [shot for shot in state["outline"] if shot["id"] not in state["approved"]]


def repair_context(state, direction):
    errors = state["errors"]
    ready = []
    for shot in state["outline"]:
        approved = state["approved"].get(shot["id"])
        if approved is not None:
            beat = approved["beat"]
            ready.append({**shot, **{key: beat[key] for key in ("before", "action", "payoff") if key in beat}})
    return {
        "direction": direction,
        "intent": state.get("intent"),
        "pending": [{**shot, "issue": errors.get(shot["id"])} for shot in unfinished(state)],
        "ready": ready,
        "issue": state.get("issue"),
    }


def response_records(stream):
    records = []
    try:
        for event in stream:
            if not records or records[-1].get("type") != "done":
                records.append(event)
    except JobError as error:
        if error.code not in INCOMPLETE_RESPONSE:
            raise
    return records


def shot_records(records, state, run, output, fonts):
    boards = [record for record in records if record.get("type") == "storyboard"]
    if len(boards) != 1:
        fail("needs one complete illustrated storyboard in JSON.")
    scenes = boards[0].get("scenes")
    if not state["outline"]:
        if not records or [event.get("type") for event in records[:2]] != ["intent", "storyboard"]:
            fail("needs a grounded intent followed by an illustrated storyboard.")
        intent = brief_intent(records[0], run["prompt"])
        state["outline"] = brief_outline(scenes, output, run, fonts)
        state["intent"] = intent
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


def authored_shots(compiled, captions, sounds, errors):
    result = {}
    for key, beat in compiled.items():
        caption = captions.get(key) if beat["hasCaption"] else None
        try:
            if beat["hasCaption"] and caption is None:
                fail("needs the missing caption for this shot.")
            layers = compile_storyboard_scene(beat, caption)
            duplicates = duplicate_caption_labels(beat, layers)
        except JobError as error:
            if error.code != "COMPOSITION_INVALID":
                raise
            errors[key] = str(error)
            continue
        result[key] = {"beat": beat, "caption": caption, "layers": [layer for layer in layers if layer["id"] not in duplicates],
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


def current_scene(conn, job, *, lock=False):
    suffix = " for update" if lock else ""
    row = conn.execute("""select document, pending, touched_layers from hyperframe_layer_scenes
        where revision_id=%s and project_id=%s""" + suffix, (job.payload["revision_id"], job.project_id)).fetchone()
    if row is None:
        raise JobError("COMPOSITION_INVALID", "The revision is no longer available.", terminal=True)
    return row


def checkpoint(conn, job, state, run, candidates=None, *, dispatch=False):
    assert_lease(conn, job)
    if candidates:
        document, pending, touched = current_scene(conn, job, lock=True)
        added, errors = add_shots(document, state, candidates, run["prompt"], reserved=[*touched, *(p["id"] for p in pending)])
        state["errors"].update(errors)
        if added:
            state["approved"].update({key: {field: data for field, data in item.items() if field != "layers"}
                                      for key, item in added.items()})
            conn.execute("""update hyperframe_layer_scenes
                set document=%s, sequence=sequence+1, updated_at=now() where revision_id=%s""",
                         (Jsonb(document), job.payload["revision_id"]))
            conn.execute("""select record_layer_generation_stage(%s,%s,'first_content',null)""",
                         (job.payload["run_id"], job.attempts))
            conn.execute("""update hyperframe_layer_run_attempts set first_ready_at=coalesce(first_ready_at,clock_timestamp()),
                first_layer_at=coalesce(first_layer_at,clock_timestamp()), ready_count=ready_count+%s
                where run_id=%s and attempt=%s and finished_at is null""",
                         (sum(len(entry["layers"]) for entry in added.values()), job.payload["run_id"], job.attempts))
    conn.execute("update hyperframe_layer_runs set request=request || %s where id=%s",
                 (Jsonb({"shotRepair": state}), job.payload["run_id"]))
    conn.execute("""update hyperframe_layer_run_attempts set updated_at=clock_timestamp(),
        first_plan_at=case when %s then coalesce(first_plan_at,clock_timestamp()) else first_plan_at end,
        luna_estimate_at=case when %s then null else luna_estimate_at end,
        luna_lower_at=case when %s then null else luna_lower_at end,
        luna_upper_at=case when %s then null else luna_upper_at end
        where run_id=%s and attempt=%s and finished_at is null""",
                 (bool(state["outline"]), dispatch, dispatch, dispatch, job.payload["run_id"], job.attempts))
    conn.execute("update jobs set updated_at=clock_timestamp() where id=%s", (job.id,))
    conn.commit()


def render_before_deadline(take, plan, assets, deadline):
    timeout = min(REVIEW_ATTEMPT_SECONDS, deadline - monotonic())
    if timeout < 1:
        raise reference_review.ReviewRenderError("budget_exhausted", "setup")
    return reference_review.render_samples(take, plan, assets, timeout=timeout)


def render_with_retry(take, plan, assets, deadline):
    try:
        return render_before_deadline(take, plan, assets, deadline)
    except reference_review.ReviewRenderError as error:
        if not error.transient or deadline - monotonic() < 1:
            raise
    return render_before_deadline(take, plan, assets, deadline)


def review_shots(document, state, candidates, errors, run, style, assets, reference_images, open_response, literal):
    if not candidates:
        return {}
    take = deepcopy(document)
    eligible, conflicts = add_shots(take, state, candidates, run["prompt"])
    errors.update(conflicts)
    if not eligible:
        return {}
    plan = {"scenes": [entry["beat"] for entry in eligible.values()], "intentMode": state["intent"]["mode"],
            "partialReview": True}
    deadline = monotonic() + REVIEW_BUDGET_SECONDS
    try:
        samples = render_with_retry(take, plan, assets, deadline)
    except (VisualDirectionError, reference_review.ReviewRenderError) as error:
        if isinstance(error, reference_review.ReviewRenderError):
            if not error.can_isolate or (len(eligible) == 1 and error.transient):
                raise
        if len(eligible) == 1:
            errors[next(iter(eligible))] = str(error)
            return {}
        return review_isolated(document, state, eligible, errors, run, style, assets, reference_images, open_response,
                               literal, deadline)
    errors.update(plan.get("renderErrors", {}))
    rendered = {key: entry for (key, entry), sample in zip(eligible.items(), samples) if sample}
    strips = [sample for sample in samples if sample]
    return finish_review(rendered, strips, plan.get("movingFramePairs", {}), state, errors, run, style,
                         reference_images, open_response, literal)


def review_isolated(document, state, eligible, errors, run, style, assets, reference_images, open_response,
                    literal, deadline):
    rendered, strips, moving_pairs = {}, [], {}
    outage = None
    received_result = False
    for key, candidate in eligible.items():
        if outage is not None and not outage.can_isolate:
            errors[key] = str(outage)
            continue
        take = deepcopy(document)
        add_shots(take, state, {key: candidate}, run["prompt"])
        plan = {"scenes": [candidate["beat"]], "intentMode": state["intent"]["mode"], "partialReview": True}
        try:
            sample, = render_before_deadline(take, plan, assets, deadline)
        except VisualDirectionError as error:
            errors[key] = str(error)
            continue
        except reference_review.ReviewRenderError as error:
            if error.transient or not error.can_isolate:
                outage = error
            errors[key] = str(error)
            continue
        received_result = True
        if sample is None:
            errors.update(plan["renderErrors"])
            continue
        rendered[key] = candidate
        strips.append(sample)
        moving_pairs.update(plan.get("movingFramePairs", {}))
    if outage is not None and not rendered:
        if not received_result or outage.reason in {"runtime_missing", "runtime_unavailable"}:
            raise outage
    return finish_review(rendered, strips, moving_pairs, state, errors, run, style, reference_images, open_response, literal)


def finish_review(rendered, strips, moving_pairs, state, errors, run, style, reference_images, open_response, literal):
    if not rendered or literal:
        return rendered
    plan = {"scenes": [entry["beat"] for entry in rendered.values()], "intentMode": state["intent"]["mode"]}
    if moving_pairs:
        plan["movingFramePairs"] = moving_pairs
    judge = reference_review.review_prompt(style, run, profile_for(run["profile"]), plan)
    try:
        verdicts = reference_review.read_verdicts(open_response(judge, (*reference_images, *strips), review=True))
        evidence, rejected = reference_review.match_shots(verdicts, plan)
    except JobError as error:
        if error.code not in INCOMPLETE_RESPONSE:
            raise
        errors.update({key: "Luna did not return a complete visual verdict for this shot." for key in rendered})
        return {}
    errors.update(rejected)
    return {key: {**rendered[key], "evidence": result} for key, result in evidence.items()}


def prevent_incomplete_coverage(state, candidates):
    combined = {**state["approved"], **candidates}
    try:
        validate_brief_coverage(state["intent"], [entry["beat"] for entry in combined.values()])
    except VisualDirectionError as error:
        if candidates and len(combined) == len(state["outline"]):
            # Leave a shot available for the missing subject or motion.
            key = next(reversed(candidates))
            candidates.pop(key)
            state["errors"][key] = str(error)
        else:
            state["issue"] = str(error)


def completed_plan(state, run, output, style):
    entries = [state["approved"][shot["id"]] for shot in state["outline"]]
    scenes = [entry["beat"] for entry in entries]
    transitions = [t for first, second in zip(scenes, scenes[1:])
                   if (t := scene_transition(second, output, run["prompt"], first["group"]["id"]))]
    return {"scenes": scenes, "transitions": transitions, "intentMode": state["intent"]["mode"],
            "reviewedCaptions": [entry["caption"] for entry in entries if entry.get("caption")],
            "visualReview": [entry["evidence"] for entry in entries if entry.get("evidence")],
            "referenceDigest": reference_style.catalog()[style]["sourceDigest"],
            "reviewedSounds": {"type": "sounds", "cues": [cue for entry in entries for cue in entry["sounds"]]}}


def generate_reference(conn, job, run, style, document, starter, image_ids, fonts, assets, initial_prompt,
                       repair_prompt, read_response, open_response, reference_images, *, literal=False):
    limit = 0 if run.get("personalVideo") or literal else MAX_REPAIRS
    saved = run.get("shotRepair", {})
    run_id = str(job.payload["run_id"])
    same_run = saved.get("runId") == run_id
    used = saved["attempt"] if same_run else -1
    state = {"outline": [], "approved": {}, "errors": {}, **saved, "runId": run_id, "attempt": max(0, used), "limit": limit}
    for attempt in range(used + 1, limit + 1):
        if state["outline"] and not unfinished(state):
            break
        state["attempt"] = attempt
        if attempt:
            prompt = repair_prompt(repair_context(state, REPAIR_STRATEGIES[attempt - 1]))
        else:
            prompt = repair_prompt(repair_context(state, RESUME_DIRECTION)) if saved else initial_prompt
        checkpoint(conn, job, state, run, dispatch=bool(attempt or saved))
        records = read_response(prompt)
        try:
            originals, captions, errors, sounds = shot_records(records, state, run, document["output"], fonts)
        except VisualDirectionError as error:
            state["issue"] = str(error)
            checkpoint(conn, job, state, run)
            continue
        current, _, _ = current_scene(conn, job)
        conn.commit()
        compiled = compile_reference_shots(state["outline"], originals, state["intent"], current, image_ids, fonts,
                                           run, starter, errors)
        candidates = authored_shots(compiled, captions, sounds, errors)
        state.pop("issue", None)
        state["errors"] = errors
        checkpoint(conn, job, state, run)
        approved = review_shots(current, state, candidates, errors, run, style, assets, reference_images, open_response, literal)
        prevent_incomplete_coverage(state, approved)
        checkpoint(conn, job, state, run, approved)

    if not state["outline"] or unfinished(state):
        count = len(state["approved"])
        message = ("Some shots still need work. Your ready shots are saved. Retry to finish the remaining shots." if count
                   else "We couldn't finish a shot for this style. Retry the generation to try a new take.")
        raise JobError("LAYER_STREAM_INCOMPLETE", message, terminal=True)
    plan = completed_plan(state, run, document["output"], style)
    assert_lease(conn, job)
    conn.execute("update hyperframe_layer_runs set request=request || %s where id=%s",
                 (Jsonb({"storyboardPlan": plan}), job.payload["run_id"]))
    conn.commit()
    return plan
