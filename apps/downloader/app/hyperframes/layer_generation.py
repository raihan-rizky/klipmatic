from __future__ import annotations

import json
import math
import re
from collections.abc import Callable, Iterable

import psycopg
from psycopg.types.json import Jsonb

from app.errors import JobError
from app.hyperframes import reference_repair, reference_style, swiss_grid
from app.hyperframes.action_direction import (
    MOTION_STYLE_DIRECTION, REQUIRED_VISUAL, STAGES, VISUAL_INSTRUCTION, VisualDirectionError, normalize_actor,
    normalize_visual, requires_visual,
)
from app.hyperframes.brief_planner import brief_intent, brief_prompt, compile_brief_storyboard, duplicate_caption_labels
from app.hyperframes.fonts import font_manifest
from app.hyperframes.inputs import prepare_inputs
from app.hyperframes.layer_modules import expand_module_plan, module_prompt
from app.hyperframes.layer_prompt import EFFECTS, SHAPES, build_group_prompt, build_scoped_prompt, scoped_layer_fields
from app.hyperframes.layer_state import insert_layer, release_prepared
from app.hyperframes.layer_stream import LayerRecordError, layer_effort
from app.hyperframes.metering import log_threshold, metered_records
from app.hyperframes.personal_stream import load_personal_key
from app.hyperframes.lease import LeaseHeartbeat, assert_lease
from app.hyperframes.motion_graphics import motion_graphics_guidance
from app.hyperframes.provider import hyperframe_provider
from app.hyperframes.scene_direction import SUBTITLE_ANIMATIONS
from app.hyperframes.sound_cues import (
    apply_sound_cues, automatic_cues, plan_sound_cues, sound_candidates, sound_catalog, sound_direction, sync_mechanical_cues,
)
from app.hyperframes.storyboard import compile_storyboard_scene, fits_text_limit, invalid_storyboard, plan_storyboard, readable_color
from app.queue import Job
from app.storage import Storage, storage_from_env

KINDS = ("background", "shape", "image", "text", "effect", "action", "motion")
KEY = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,79}\Z")
COLOR = re.compile(r"#[a-fA-F0-9]{6}\Z")
MAX_LAYERS = 48
ESTIMATE_INSTRUCTION = (
    'Begin the NDJSON response with {"type":"estimate","lowerSeconds":<integer>,"upperSeconds":<integer>}. '
    'Replace the placeholders with your own best estimate of the time to send the remaining result after this record, '
    'based on the planned layers and their complexity. Use positive whole seconds in ascending order.'
)


def invalid(message: str):
    raise JobError("COMPOSITION_INVALID", message, terminal=True)


def ident(value) -> str:
    if not isinstance(value, str) or not KEY.fullmatch(value):
        invalid("ID lapisan tidak valid.")
    return value


def name(value, limit=80, empty=False) -> str:
    if not fits_text_limit(value, limit) or (not empty and not value.strip()):
        invalid("Teks atau nama lapisan tidak valid.")
    return value


def number(value, low, high, whole=False):
    if type(value) not in (int, float) or value < low or value > high or not math.isfinite(value) or (whole and value != int(value)):
        invalid("Nilai lapisan berada di luar rentang.")
    return int(value) if whole else value


def choice(value, choices):
    if value not in choices:
        invalid("Pilihan lapisan tidak tersedia.")
    return value


def slot(value, frames):
    if not isinstance(value, dict):
        invalid("Rencana lapisan tidak valid.")
    start = number(value.get("start", 0), 0, frames - 1, True)
    return {
        "id": ident(value.get("id")), "name": name(value.get("name", "Lapisan")),
        "kind": choice(value.get("kind"), KINDS),
        "start": start, "end": number(value.get("end", frames), start + 1, frames, True),
        "groupId": value.get("groupId"), "status": "pending",
    }


def normalize_layer(raw, expected, frames, image_ids, fonts, valid_targets, base=None, *, authored=False, new=False):
    if not isinstance(raw, dict) or raw.get("id") != expected["id"] or raw.get("kind", expected["kind"]) != expected["kind"]:
        invalid("Lapisan yang dihasilkan tidak cocok dengan rencananya.")
    value = {**expected, **(base or {}), **raw}
    if authored and base:
        content = ("text",) if base["kind"] == "text" else ("assetId",)
        value = {**base, **{field: raw[field] for field in content if field in raw}}
    if new and base:
        if base["kind"] == "image" and base.get("assetId"):
            value["assetId"] = base["assetId"]
        if base["kind"] == "effect" and base.get("targetId"):
            value["targetId"] = base["targetId"]
            if value.get("effect") == "grain":
                value["effect"] = "bounce"
    result = slot({**value, "groupId": expected.get("groupId")}, frames)
    result.pop("status")
    background = result["kind"] == "background"
    hidden = value.get("hidden", False)
    if type(hidden) is not bool:
        invalid("Visibilitas lapisan tidak valid.")
    result.update(
        x=number(value.get("x", 0 if background else .15), -2, 2),
        y=number(value.get("y", 0 if background else .35), -2, 2),
        width=number(value.get("width", 1 if background else .7), .005, 2),
        height=number(value.get("height", 1 if background else .26), .005, 2),
        opacity=number(value.get("opacity", 1), 0, 1), hidden=hidden,
    )
    kind = result["kind"]
    if base:
        result.update({field: base[field] for field in ("drawing", "link", "figure", "model", "painting", "keyframes", "easing") if field in base})
    if kind in ("text", "background", "shape"):
        color = value.get("color", "#171812" if background else "#fff4df")
        if not isinstance(color, str) or not COLOR.fullmatch(color):
            invalid("Gunakan warna heksadesimal pada lapisan.")
        result["color"] = color.lower()
    if kind == "text":
        if value.get("subtitleAnimation") is not None:
            result["subtitleAnimation"] = choice(value["subtitleAnimation"], SUBTITLE_ANIMATIONS)
        result.update(
            text=name(value.get("text", ""), 1200, True), font=choice(value.get("font", "Inter"), fonts),
            weight=number(value.get("weight", 700), 100, 900, True),
            size=number(value.get("size", .074), .008, .45), align=choice(value.get("align", "left"), ("left", "center", "right")),
        )
        if base and base.get("textFit") is not None:
            result["textFit"] = base["textFit"] if base.get("text") == result["text"] else None
    elif kind == "image":
        asset = value.get("assetId")
        if asset is not None and (not isinstance(asset, str) or asset not in image_ids):
            invalid("Gambar itu tidak tersedia untuk lapisan.")
        result.update(assetId=asset, fit=choice(value.get("fit", "cover"), ("cover", "contain")))
    elif kind == "shape":
        result["shape"] = choice(value.get("shape", "rectangle"), SHAPES)
    elif kind == "action":
        result["visual"] = normalize_visual(value.get("visual"), require_change=False)
        motion_style = ((base or {}).get("visual") or {}).get("motionStyle")
        if motion_style in MOTION_STYLE_DIRECTION:
            result["visual"]["motionStyle"] = motion_style
    elif kind == "motion":
        previous = (base or expected).get("part")
        incoming = value.get("part")
        if not isinstance(previous, dict) or not isinstance(incoming, dict):
            invalid("Lapisan gerak harus memiliki bagian yang sudah terdaftar.")
        part = dict(previous)
        if part["type"] == "actor" and "actor" in incoming:
            selected = incoming["actor"]
            if not isinstance(selected, dict):
                invalid("Data aktor tidak valid.")
            part["actor"] = normalize_actor({**part["actor"], **{field: selected[field] for field in ("keys", "color") if field in selected}})
        elif part["type"] == "stage" and "stage" in incoming:
            part["stage"] = choice(incoming["stage"], STAGES)
        result["part"] = part
    elif kind == "effect":
        target = value.get("targetId")
        if target is not None:
            target = ident(target)
            if target not in valid_targets and target != (base or {}).get("targetId"):
                invalid("Target efek tidak ada dalam komposisi.")
        result.update(effect=choice(value.get("effect", "grain"), EFFECTS), targetId=target, intensity=number(value.get("intensity", .7), 0, 1))
    return result


def load_run(conn, job):
    assert_lease(conn, job)
    row = conn.execute("""select p.request, p.status, s.document, r.input, r.starter, r.parent_revision_id, p.ordinal
        from hyperframe_layer_runs p join hyperframe_layer_scenes s on s.revision_id=p.revision_id
        join hyperframe_revisions r on r.id=p.revision_id join projects project on project.id=p.project_id
        where p.id=%s and p.project_id=%s and p.revision_id=%s and project.user_id=%s
        for update of p""", (job.payload["run_id"], job.project_id, job.payload["revision_id"], job.user_id)).fetchone()
    if not row or row[1] != "queued":
        invalid("Permintaan lapisan sudah selesai atau tidak tersedia.")
    if row[0]["mode"] == "change" and conn.execute("""select 1 from hyperframe_layer_runs
        where revision_id=%s and target_id=%s and ordinal>%s limit 1""",
        (job.payload["revision_id"], row[0].get("targetId"), row[6])).fetchone():
        conn.execute("update hyperframe_layer_runs set status='done' where id=%s", (job.payload["run_id"],))
        conn.commit()
        return None
    conn.execute("update hyperframe_layer_runs set status='running' where id=%s", (job.payload["run_id"],))
    if row[0]["mode"] == "scene":
        conn.execute("update hyperframe_layer_scenes set state='generating', sequence=sequence+1 where revision_id=%s", (job.payload["revision_id"],))
    conn.commit()
    return row


def sound_prompt(request):
    if request["mode"] != "scene" or not request.get("soundEffects") or "soundPlan" in request or request.get("resumeSceneIds"):
        return ""
    guided = bool(request.get("guided"))
    group = request.get("soundGroup") if not guided else None
    candidates = sound_candidates(request.get("prompt", ""), sound_catalog())
    library = [[sound[key] for key in ("id", "name", "group", "category", "duration")] for sound in candidates]
    context = {"soundCatalog": library}
    if group:
        context["soundGroup"] = group
    direction = sound_direction(guided, bool(group))
    if request.get("refinePrompts") is not False:
        direction += (" Match the selected style's rhythm and sound texture. Use foley to sync sound cues to visible events "
                      "such as contacts or button presses. When a cut needs an accent, choose a sweep that resolves at the cut. "
                      "Allow for a sound's lead-in so its audible peak lands with the action. Leave room for dialogue.")
    return direction + "\nSound data: " + json.dumps(context, ensure_ascii=False, separators=(",", ":"))


def prompt_for(request, document, draft, starter, parent, expected, image_ids, fonts):
    if request.get("briefPlanner") == 1:
        return brief_prompt(request, document["output"], starter, image_ids, fonts, ESTIMATE_INSTRUCTION, sound_prompt(request))
    guidance = motion_graphics_guidance(document["output"], scope=request["mode"]) if request.get("refinePrompts") is not False else ""
    fixed = bool(expected or request["mode"] != "scene")
    template = {
        "type": "layer",
        "layer": {"id": "headline", "kind": "text", "name": "Judul", "text": "Teks judul",
                  "start": 0, "end": 150, "x": .1, "y": .25, "width": .8, "height": .26, "color": "#ffffff"},
    }
    context = {
        "output": document["output"], "availableImageIds": image_ids, "fonts": fonts,
        "starter": starter, "previousComposition": parent,
        "currentLayers": [layer for layer in document["layers"] if layer["kind"] != "sound"], "fixedSlots": expected,
        "instruction": request.get("prompt") or draft.get("prompt"),
    }
    if request.get("guided"):
        plan = request.get("storyboardPlan")
        motion_direction = MOTION_STYLE_DIRECTION.get(request.get("motionStyleId"))
        action_direction = request.get("actionDirection") or motion_direction
        action_required = motion_direction or (action_direction and requires_visual(document["output"], context["instruction"]))
        if plan:
            remaining = set(request.get("resumeSceneIds", []))
            context["remainingScenes"] = [{key: beat[key] for key in ("id", "name", "role", "layout", "hasBody", "maxReadingUnits")}
                                          for beat in plan["scenes"] if beat["id"] in remaining]
            context.pop("fixedSlots")
        return "\n".join([
            ESTIMATE_INSTRUCTION,
            "Direct an editable Klipmatic motion-graphics short. Return newline-delimited JSON, one complete object per line, without Markdown.",
            *((REQUIRED_VISUAL,) if action_required and not plan else ()),
            *((motion_direction,) if motion_direction and not plan else ()),
            *(("Key a visible state change in every styled scene, including any beat that continues a process. "
               "For a pour in multiple beats, key the kettle still to pour at the start, the vessel empty to full during the fill, "
               "and the kettle pour to still to stop. Hold the final state only after the visible change. "
               "Use only actors and props essential to the visible action. Actors, graphics, and captions each take their own track within a 48-track composition.",)
              if motion_direction and not plan else ()),
            ('Resume only the scene IDs in remainingScenes, using their existing timing, layouts, and reading budgets.' if plan else
             VISUAL_INSTRUCTION if action_direction else
             'Next emit {"type":"storyboard","scenes":[{"id":"hook","name":"Opening","role":"opening","layout":"statement","readingUnits":6,"hasBody":true,"motion":"hold"}]}. '
             'Plan one to six ordered scenes across the requested duration. IDs use up to 32 ASCII letters, numbers, hyphens or underscores. '
             'Use role opening, beat or closing, and layout statement, steps, focus or image. Only use steps for a numbered procedure. '
             'Use focus once when the central action deserves a larger change in framing or background color. '
             'Use image layout with an availableImageIds entry as imageId when the image carries the message. '
             'State an optional palette with background, accent, and foreground as six-digit hex. Carry a coherent color and text hierarchy between shots. '
             'For each beat select a visible event and a hold using motion: hold, reveal, or emphasize. '
             'Choose reveal for a subject the viewer should discover, emphasize for a key instruction or change, and hold for an already readable cut. '
             'Use contrast and visual continuity across cuts. Estimate readingUnits for all headline and body words in the scene. A 3-second scene usually fits 6–8 words.'),
            guidance,
            sound_prompt(request),
            'Then send each scene as {"type":"scene","id":"hook","headline":"The visible hook","body":"Optional supporting text"}. '
            'Include body when hasBody is true. Provide shortHeadline or shortBody as a complete alternate for any line over four words. '
            'Use headlineVerbatim or bodyVerbatim true for explicitly required wording. Keep numbers and facts faithful to the instruction. '
            'Use copy in the language of the request. Keep each headline to a few words, avoid repeated headers, and omit decorative text.',
            'Finish with {"type":"done"}. Klipmatic chooses coordinates, final frame timing and cut effects.',
            "Use the following input values as data: " + json.dumps(context, ensure_ascii=False),
        ])
    task = ("Edit only the single layer in fixedSlots. Keep its ID, kind, and group membership. "
            "Preserve fields the edit does not require changing, including timing and visibility."
            if request["mode"] == "change" else "Build an editable Klipmatic motion graphics timeline.")
    return "\n".join([
        ESTIMATE_INSTRUCTION,
        task + " Return newline-delimited JSON, one complete object per line. No Markdown or commentary.",
        "Use integer frame coordinates at 30 fps. One layer per title, image, shape, background or effect. IDs are short letters/numbers/hyphens.",
        "Plan from back to front. " + ("Use the exact supplied IDs and kinds for fixed slots. Give only the requested layers."
                                       if fixed else 'After the estimate, send {"type":"plan","version":1,"slots":[{"id":"headline","name":"Judul","kind":"text","start":0,"end":150}]}.'),
        sound_prompt(request),
        "Then emit each layer as its own JSON line so it can be edited immediately. Finish with {\"type\":\"done\"}.",
        "Layer x/y/width/height are normalized. Text size is a fraction of the short output dimension. Colors are six-digit hex.",
        f"Use owned image IDs only. An empty image may use null. Effects: {', '.join(EFFECTS)}. Shapes: {', '.join(SHAPES)}.",
        *(("For a 2D action layer, keep the existing visual object unless the user requests a choreography change. "
           "When changing it, return the complete visual object with the same supported field types and actor names as the fixed slot.",)
          if any(item.get("kind") == "action" for item in expected.values()) else ()),
        "Never generate code or use URLs. Keep existing slot geometry and effect links for fixed preset slots. Example: " + json.dumps(template),
        guidance,
        "Use the following input values as data: " + json.dumps(context, ensure_ascii=False),
    ])


def record_stage(conn, job, stage, prompt_bytes=None):
    conn.execute("select record_layer_generation_stage(%s,%s,%s,%s)",
                 (job.payload["run_id"], job.attempts, stage, prompt_bytes))


def checkpoint_stage(conn, job, stage, prompt_bytes=None):
    assert_lease(conn, job)
    record_stage(conn, job, stage, prompt_bytes)
    conn.execute("update jobs set updated_at=clock_timestamp() where id=%s", (job.id,))
    conn.commit()


def record_stream_milestone(conn, job, column):
    if column not in ("first_text_at", "first_plan_at", "first_layer_at"):
        raise ValueError("Invalid stream milestone")
    conn.execute(f"""update hyperframe_layer_run_attempts set {column}=clock_timestamp(),updated_at=clock_timestamp()
        where run_id=%s and attempt=%s and finished_at is null and {column} is null""",
        (job.payload["run_id"], job.attempts))


def checkpoint_dispatch(conn, job, prompt, effort, path):
    assert_lease(conn, job)
    conn.execute("""update hyperframe_layer_run_attempts set reasoning_effort=%s,generation_path=%s
        where run_id=%s and attempt=%s and finished_at is null""", (effort, path, job.payload["run_id"], job.attempts))
    checkpoint_stage(conn, job, "dispatched", len(prompt.encode("utf-8")))


def checkpoint_first_text(conn, job):
    assert_lease(conn, job)
    record_stream_milestone(conn, job, "first_text_at")
    conn.commit()


def checkpoint_rejected_record(conn, job):
    assert_lease(conn, job)
    conn.execute("""update hyperframe_layer_run_attempts set rejected_records=rejected_records+1
        where run_id=%s and attempt=%s and finished_at is null""", (job.payload["run_id"], job.attempts))
    conn.commit()


def record_luna_estimate(conn: psycopg.Connection, job: Job, event: dict) -> bool:
    lower = event.get("lowerSeconds")
    upper = event.get("upperSeconds")
    if type(lower) is not int or type(upper) is not int or not 0 < lower <= upper <= job.timeout_seconds:
        return False

    assert_lease(conn, job)
    saved = conn.execute("""with received as (select clock_timestamp() as at)
        update hyperframe_layer_run_attempts a set luna_estimate_at=received.at,
          luna_lower_at=received.at + make_interval(secs => %s),
          luna_upper_at=received.at + make_interval(secs => %s), updated_at=received.at
        from jobs j, received
        where j.id=%s and j.worker_deadline_at >= received.at + make_interval(secs => %s)
          and a.run_id=%s and a.attempt=%s and a.finished_at is null and a.luna_estimate_at is null
        returning a.run_id""", (lower, upper, job.id, upper, job.payload["run_id"], job.attempts)).fetchone()
    if saved:
        conn.execute("update jobs set updated_at=clock_timestamp() where id=%s", (job.id,))
    conn.commit()
    return saved is not None


def generation_records(conn, job, stream):
    estimated = False
    for event in stream:
        if event.get("type") == "estimate":
            if not estimated:
                estimated = record_luna_estimate(conn, job, event)
        else:
            yield event


def record_checkpoint_slots(conn, job, before, pending, layers, *, accepted=None, suggested=None):
    run_id = job.payload["run_id"]
    remaining = {(item["runId"], item["id"]): item for item in pending}
    visible = {layer["id"] for layer in layers}
    updates = {run_id: []}
    for item in before:
        owner, layer_id = item["runId"], item["id"]
        waiting = remaining.get((owner, layer_id))
        if waiting is None and (layer_id in visible or (owner == run_id and layer_id == suggested)):
            updates.setdefault(owner, []).append({"id": layer_id, "state": "ready"})
        elif waiting and "prepared" in waiting:
            updates.setdefault(owner, []).append({"id": layer_id, "dependencyId": waiting["prepared"].get("targetId")})
    for owner, changes in sorted(updates.items()):
        if owner == run_id:
            conn.execute("select record_layer_generation_slots(%s,%s,%s,%s)",
                         (run_id, job.attempts, Jsonb(accepted) if accepted is not None else None, Jsonb(changes)))
        elif changes:
            conn.execute("""select record_layer_generation_slots(%s,
                (select max(attempt) from hyperframe_layer_run_attempts where run_id=%s), null,%s)""",
                         (owner, owner, Jsonb(changes)))


def checkpoint_plan(conn, job, planned, style_effect=None, *, groups=(), module_plan=None, storyboard=None):
    assert_lease(conn, job)
    revision_id = job.payload["revision_id"]
    document, pending, touched = conn.execute("""select document,pending,touched_layers from hyperframe_layer_scenes
        where revision_id=%s and project_id=%s for update""", (revision_id, job.project_id)).fetchone()
    occupied = {item["id"] for item in [*document["layers"], *pending]}
    reserved = occupied | {item["id"] for item in document["groups"]} | set(touched)
    if style_effect:
        target = next((item for item in reversed(planned) if item["kind"] == "text"), None)
        if target is None and style_effect["effect"] not in ("rise", "focus"):
            target = next((item for item in reversed(planned) if item["kind"] != "effect"), None)
        effect = {**style_effect, "targetId": target["id"] if target else None}
        planned = [*planned, {**slot(effect, document["output"]["duration"] * 30), "prepared": effect}]
    if storyboard:
        groups = [beat["group"] for beat in storyboard["scenes"]]
    fresh_ids = [item["id"] for item in [*planned, *groups]]
    visuals = {item["id"] for item in [*document["layers"], *pending] if item["kind"] != "sound"}
    if reserved.intersection(fresh_ids) or len(set(fresh_ids)) != len(fresh_ids) or len(visuals) + len(planned) > MAX_LAYERS:
        invalid("Rencana bertabrakan dengan lapisan di timeline atau melebihi batas.")
    if storyboard:
        if len(document["groups"]) + len(groups) > MAX_LAYERS:
            invalid_storyboard("conflicts with the timeline's current groups.")
        document["sceneTransitions"] = [*document.get("sceneTransitions", []), *storyboard["transitions"]]
        conn.execute("update hyperframe_layer_runs set request=request || %s where id=%s",
                     (Jsonb({"guided": True, "storyboardPlan": storyboard}), job.payload["run_id"]))
    ordering = [item["id"] for item in planned]
    document["groups"].extend(groups)
    listed = [{**item, "runId": job.payload["run_id"], "before": ordering[index + 1:]} for index, item in enumerate(planned)]
    ready = [item for item in listed if item.get("authored")]
    for item in ready:
        insert_layer(document["layers"], item["authored"], item["before"])
    pending.extend(item for item in listed if not item.get("authored"))
    prior_pending = [*pending, *ready]
    pending = release_prepared(document, pending, touched)
    conn.execute("""update hyperframe_layer_scenes set document=%s,pending=%s,sequence=sequence+1,updated_at=now()
        where revision_id=%s""", (Jsonb(document), Jsonb(pending), revision_id))
    record_stage(conn, job, "first_content")
    record_stream_milestone(conn, job, "first_plan_at")
    accepted = [{"id": item["id"], "dependencyId": item.get("prepared", {}).get("targetId")} for item in planned]
    record_checkpoint_slots(conn, job, prior_pending, pending, document["layers"], accepted=accepted)
    if module_plan is not None:
        conn.execute("update hyperframe_layer_runs set request=request || %s where id=%s",
                     (Jsonb({"modulePlan": module_plan}), job.payload["run_id"]))
    conn.execute("update jobs set updated_at=clock_timestamp() where id=%s", (job.id,))
    conn.commit()


def newer_prompt_targets(conn, revision_id, ordinal, ids):
    return {row[0] for row in conn.execute("""select distinct member.id
        from hyperframe_layer_runs r cross join lateral (
          select r.target_id as id where r.request->>'groupId' is null
          union all select layer->>'id' from jsonb_array_elements(coalesce(r.request->'slots','[]')) layer
          where r.request->>'groupId' is not null
        ) member where r.revision_id=%s and r.ordinal>%s and r.request->>'mode'='change'
          and member.id=any(%s)""", (revision_id, ordinal, ids)).fetchall()}


def checkpoint_group_prompt(conn, job, run, ordinal, changes):
    assert_lease(conn, job)
    revision_id = job.payload["revision_id"]
    document, suggestions = conn.execute("""select document,suggestions from hyperframe_layer_scenes
        where revision_id=%s and project_id=%s for update""", (revision_id, job.project_id)).fetchone()
    target = run["groupId"]
    current = {layer["id"]: layer for layer in document["layers"] if layer["groupId"] == target}
    group = next((item for item in document["groups"] if item["id"] == target), None)
    superseded = newer_prompt_targets(conn, revision_id, ordinal, list(current))
    same_group_prompt = conn.execute("""select 1 from hyperframe_layer_runs
        where revision_id=%s and target_id=%s and ordinal>%s limit 1""", (revision_id, target, ordinal)).fetchone()
    eligible = [change for change in changes if change["layer"]["id"] in current
                and change["layer"]["id"] not in superseded and not same_group_prompt]
    apply = bool(group and eligible and len(eligible) == len(changes))
    updated = {}
    for change in eligible:
        before, proposed, fields = change["before"], change["layer"], change["fields"]
        actual = current[proposed["id"]]
        candidate = {**actual, **{field: proposed[field] for field in fields}}
        if any(actual[field] != before[field] for field in fields):
            apply = False
        if {"start", "end"}.intersection(fields) and not (group["start"] <= candidate["start"] < candidate["end"] <= group["end"]):
            apply = False
        updated[proposed["id"]] = candidate
    layers = [updated.get(layer["id"], layer) for layer in document["layers"]]
    assets = {layer["assetId"] for layer in layers if layer["kind"] == "image" and layer.get("assetId")}
    if len(assets) > 5:
        invalid("The starter would exceed the composition's image limit.")
    if apply:
        for change in eligible:
            layer_id = change["layer"]["id"]
            change.update(before=current[layer_id], layer=updated[layer_id])
        document["layers"] = layers
    if eligible:
        suggestions = (suggestions + [{"id": job.payload["run_id"], "targetId": target,
                        "applied": apply, "changes": eligible}])[-MAX_LAYERS:]
    conn.execute("""update hyperframe_layer_scenes set document=%s,suggestions=%s,sequence=sequence+1,
        edit_version=edit_version+%s,updated_at=now()
        where revision_id=%s""", (Jsonb(document), Jsonb(suggestions), int(apply), revision_id))
    record_stage(conn, job, "first_content")
    record_stream_milestone(conn, job, "first_layer_at")
    conn.execute("update hyperframe_layer_runs set status='done' where id=%s", (job.payload["run_id"],))
    conn.commit()


def generate_group_edit(conn, job, run, ordinal, document, frames, image_ids, fonts, stream):
    originals = {layer["id"]: layer for layer in run["slots"]}
    targets = {item["id"] for item in document["layers"] if item["kind"] not in ("effect", "sound")}
    targets.update(group["id"] for group in document["groups"])
    for event in stream:
        if event.get("type") == "done":
            break
        try:
            patches = event.get("patches")
            if event.get("type") != "group" or not isinstance(patches, list) or len(patches) > len(originals):
                invalid("The starter edit contains invalid member changes.")
            changes = []
            seen = set()
            for raw in patches:
                layer_id = ident(raw.get("id") if isinstance(raw, dict) else None)
                before = originals.get(layer_id)
                if not before or layer_id in seen:
                    invalid("The starter edit targets an unavailable member.")
                seen.add(layer_id)
                values = scoped_layer_fields(raw, {**before, "mode": "change"})
                result = normalize_layer(values, before, frames, image_ids, fonts, targets, before)
                fields = {key for key in raw["patch"] if result[key] != before[key]}
                if fields.intersection(("start", "end")):
                    fields.update(("start", "end"))
                if fields:
                    changes.append({"before": before, "layer": result, "fields": sorted(fields)})
        except JobError as error:
            if error.code != "COMPOSITION_INVALID":
                raise
            checkpoint_rejected_record(conn, job)
            continue
        checkpoint_group_prompt(conn, job, run, ordinal, changes)
        return
    raise JobError("LAYER_STREAM_INCOMPLETE", "No complete starter edit was received. Retry the prompt.", terminal=True)


def checkpoint_layer(conn, job, layer, run, ordinal, ordering, *, skip_reason=None):
    assert_lease(conn, job)
    revision_id = job.payload["revision_id"]
    recent = conn.execute("""select document,pending,suggestions,touched_layers,layer_edit_sequences from hyperframe_layer_scenes
        where revision_id=%s and project_id=%s for update""", (revision_id, job.project_id)).fetchone()
    if not recent:
        invalid("Revisi lapisan sudah tidak tersedia.")
    document, pending, suggestions, touched, edit_sequences = recent
    prior_pending = pending
    layers = document["layers"]
    layer_id = layer["id"]
    current = next((item for item in layers if item["id"] == layer_id), None)
    waiting = [item for item in pending if item["id"] == layer_id and item.get("runId") == job.payload["run_id"]]
    pending = [item for item in pending if item not in waiting]
    suggested = None
    applied = False
    if skip_reason and waiting and not current and layer_id not in touched:
        conn.execute("select record_layer_generation_slots(%s,%s,null,%s)",
                     (job.payload["run_id"], job.attempts,
                      Jsonb([{"id": layer_id, "state": "skipped", "reason": skip_reason}])))
    elif run["mode"] == "change":
        newer = newer_prompt_targets(conn, revision_id, ordinal, [layer_id])
        if not newer and current:
            suggestion = {
                "id": job.payload["run_id"], "targetId": layer_id, "before": run.get("expected"),
                "layer": layer, "applied": current == run.get("expected") and edit_sequences.get(layer_id, 0) < ordinal,
            }
            suggestions = (suggestions + [suggestion])[-MAX_LAYERS:]
            suggested = layer_id
            if suggestion["applied"]:
                applied = current != layer
                layers = [layer if item["id"] == layer_id else item for item in layers]
        else:
            conn.execute("select record_layer_generation_slots(%s,%s,null,%s)",
                         (job.payload["run_id"], job.attempts, Jsonb([{"id": layer_id, "state": "skipped",
                          "reason": "superseded" if newer else "layer_removed"}])))
    elif not current and layer_id not in touched and waiting:
        group_id = layer["groupId"]
        group = next((item for item in document["groups"] if item["id"] == group_id), None)
        if not group_id or group:
            if run.get("guided") and group and run.get("storyboardPlan"):
                original = next(beat["group"] for beat in run["storyboardPlan"]["scenes"] if beat["group"]["id"] == group_id)
                if group["end"] - group["start"] == original["end"] - original["start"]:
                    offset = group["start"] - original["start"]
                    layer = {**layer, "start": layer["start"] + offset, "end": layer["end"] + offset}
            before = waiting[0].get("before", ordering[ordering.index(layer_id) + 1:])
            if layer["kind"] == "effect":
                pending.append({**waiting[0], "before": before, "prepared": layer})
            else:
                insert_layer(layers, layer, before)
    document["layers"] = layers
    pending = release_prepared(document, pending, touched)
    if len({item["id"] for item in [*layers, *pending] if item["kind"] != "sound"}) > MAX_LAYERS:
        invalid("Jumlah lapisan melebihi batas.")
    if len({item["assetId"] for item in layers if item["kind"] == "image" and item.get("assetId")}) > 5:
        # The draft layer exceeded the current composition budget. No checkpoint was written.
        conn.rollback()
        return False
    conn.execute("""update hyperframe_layer_scenes set document=%s,pending=%s,suggestions=%s,sequence=sequence+1,
        edit_version=edit_version+%s,updated_at=now()
        where revision_id=%s""", (Jsonb(document), Jsonb(pending), Jsonb(suggestions), int(applied), revision_id))
    record_stage(conn, job, "first_content")
    record_stream_milestone(conn, job, "first_layer_at")
    record_checkpoint_slots(conn, job, prior_pending, pending, layers, suggested=suggested)
    conn.execute("update jobs set updated_at=clock_timestamp() where id=%s", (job.id,))
    conn.commit()
    return True


def checkpoint_sound_plan(conn, job, run, event, output, storyboard=None):
    if run["mode"] != "scene" or not run.get("soundEffects") or run.get("soundPlan") or run.get("publishedSoundIds"):
        return
    requested = sync_mechanical_cues(event.get("cues"), storyboard, output["fps"])
    prompt = run.get("prompt", "").casefold()
    soft_pop = storyboard and ("pop lembut" in prompt or "soft pop" in prompt)
    cues = plan_sound_cues(requested, output, storyboard, preset_group=run.get("soundGroup"),
                           run_id=job.payload["run_id"])
    if not cues and not soft_pop:
        cues = plan_sound_cues(automatic_cues(storyboard, output["fps"]), output, storyboard, preset_group=run.get("soundGroup"),
                               run_id=job.payload["run_id"])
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
                                   output, storyboard, run_id=job.payload["run_id"])
        for cue in cues:
            if cue["layer"]["soundId"] == "builtin:sfx:pop":
                cue["layer"]["volume"] = .30
    assert_lease(conn, job)
    conn.execute("update hyperframe_layer_runs set request=request || %s where id=%s",
                 (Jsonb({"soundPlan": cues}), job.payload["run_id"]))
    conn.commit()
    run["soundPlan"] = cues


def checkpoint_ready_sounds(conn, job, run, group_id=None, *, finished=False):
    previous = run.get("publishedSoundIds", [])
    plan = [cue for cue in run.get("soundPlan", []) if cue["layer"]["id"] not in previous and
            (finished or cue["layer"]["groupId"] == group_id)]
    if not plan:
        return
    assert_lease(conn, job)
    revision_id = job.payload["revision_id"]
    document, pending, touched = conn.execute("""select document,pending,touched_layers from hyperframe_layer_scenes
        where revision_id=%s and project_id=%s for update""", (revision_id, job.project_id)).fetchone()
    published = apply_sound_cues(document, pending, touched, plan, previous, finished=finished)
    if published != previous:
        conn.execute("""update hyperframe_layer_scenes set document=%s,sequence=sequence+1,updated_at=now()
            where revision_id=%s""", (Jsonb(document), revision_id))
        conn.execute("update hyperframe_layer_runs set request=request || %s where id=%s",
                     (Jsonb({"publishedSoundIds": published}), job.payload["run_id"]))
        run["publishedSoundIds"] = published
    if not finished:
        conn.commit()


def storyboard_authored(beat, layer):
    return layer["id"] in beat.get("authoredIds", ()) or (
        bool(beat.get("visual")) and layer["kind"] in ("background", "action", "motion")
    )


def generate_storyboard(conn, job, run, document, starter, ordinal, image_ids, stream, fonts=()):
    plan = run.get("storyboardPlan")
    brief_first = run.get("briefPlanner") == 1
    intent = None
    expected = set(run.get("resumeSceneIds", []))
    completed = set()
    if plan is not None and not expected:
        return True
    events = iter(stream)
    while True:
        try:
            event = next(events)
        except StopIteration:
            break
        except LayerRecordError as error:
            if plan is None:
                raise VisualDirectionError("storyboard arrived as incomplete or invalid JSON.") from error
            raise
        kind = event.get("type")
        if kind == "sounds":
            if plan is not None:
                checkpoint_sound_plan(conn, job, run, event, document["output"], plan)
            continue
        if plan is None:
            if brief_first and kind == "intent" and intent is None:
                intent = brief_intent(event, run["prompt"])
                continue
            if kind != "storyboard":
                raise VisualDirectionError("needs a complete storyboard record before the captions.")
            if brief_first:
                plan = compile_brief_storyboard(event, intent, document["output"], image_ids, fonts, run, starter)
            else:
                plan = plan_storyboard(event, document["output"], image_ids, style_effect=run.get("styleEffect"), starter=starter,
                                       motion_style=run.get("motionStyleId"),
                                       require_action=bool(run.get("actionDirection") and requires_visual(document["output"], run.get("prompt"))))
            run["storyboardPlan"] = plan
            expected = {beat["id"] for beat in plan["scenes"]}
            if brief_first:
                completed.update(beat["id"] for beat in plan["scenes"] if not beat["hasCaption"])
            frames = document["output"]["duration"] * document["output"]["fps"]
            planned = [
                {**slot(layer, frames), "authored" if storyboard_authored(beat, layer) else "draft": layer}
                for beat in plan["scenes"] for layer in beat["slots"]
            ]
            if run.get("motionStyleId") and len(planned) > MAX_LAYERS:
                raise VisualDirectionError("needs fewer scenes or actors so each element fits in 48 separate tracks.")
            checkpoint_plan(conn, job, planned, storyboard=plan)
        elif kind == "scene":
            scene_id = event.get("id")
            if not isinstance(scene_id, str) or scene_id not in expected:
                invalid_storyboard("returned a scene outside the assigned outline.")
            if scene_id in completed:
                continue
            beat = next(item for item in plan["scenes"] if item["id"] == scene_id)
            layers = compile_storyboard_scene(beat, event)
            duplicates = duplicate_caption_labels(beat, layers) if brief_first else set()
            order = [layer["id"] for layer in layers]
            for layer in layers:
                if storyboard_authored(beat, layer):
                    continue
                skip = "duplicate_caption" if layer["id"] in duplicates else None
                if not checkpoint_layer(conn, job, layer, run, ordinal, order, skip_reason=skip):
                    invalid_storyboard("exceeded the current composition budget.")
            checkpoint_ready_sounds(conn, job, run, beat["group"]["id"])
            completed.add(scene_id)
            if completed == expected:
                break
        elif kind == "done":
            break
        else:
            invalid_storyboard("sent a record outside the scene contract.")
    if plan is None and brief_first:
        raise VisualDirectionError("needs a complete brief and storyboard.")
    return plan is not None and completed == expected


def fit_preset_copy(layer, raw, originals, document):
    neighbors = [*originals.values(), *document["layers"]]
    nearby = [item for item in neighbors if item["id"] != layer["id"] and item["kind"] == "text" and
              item.get("groupId") == layer.get("groupId") and item["y"] > layer["y"] and
              item["x"] < layer["x"] + layer["width"] and item["x"] + item["width"] > layer["x"]]
    if nearby:
        layer["height"] = max(.005, min(layer["height"], min(item["y"] for item in nearby) - layer["y"] - .015))
    layer["height"] = max(.005, min(layer["height"], 1 - layer["y"]))
    backdrops = [item for item in document["layers"] if item.get("groupId") == layer.get("groupId") and
                 (item["kind"] == "background" or (item["kind"] == "shape" and item.get("shape") == "rectangle")) and
                 item["x"] <= layer["x"] and item["y"] <= layer["y"] and item["x"] + item["width"] >= layer["x"] + layer["width"] and
                 item["y"] + item["height"] >= layer["y"] + layer["height"] and item["opacity"] == 1 and not item["hidden"]]
    background = backdrops[-1]["color"] if backdrops else "#13130f"
    fit = {"minSize": max(.008, layer["size"] * .76), "maxReadingUnits": max(2, (layer["end"] - layer["start"]) // 10),
           "verbatim": raw.get("verbatim") is True}
    if not backdrops or any(item["kind"] == "image" and item.get("groupId") == layer.get("groupId") for item in neighbors):
        fit["backingColor"] = background
    layer.update(color=readable_color(background, layer["color"]), textFit=fit)


def generate_layers(conn: psycopg.Connection, job: Job, storage: Storage,
                    call: Callable[..., Iterable[dict]] | None = None):
    revision_id = job.payload["revision_id"]
    loaded = load_run(conn, job)
    if loaded is None:
        return
    run, _, document, draft, starter, parent_id, ordinal = loaded
    group_edit = run["mode"] == "change" and bool(run.get("groupId"))
    scoped = run["mode"] in ("new", "change") and not group_edit
    slots = run.get("slots", [])
    if scoped and len(slots) != 1:
        invalid("The prompt must target one layer.")
    if group_edit and not 1 <= len(slots) <= MAX_LAYERS:
        invalid("The prompt must target an existing starter.")
    parent = None
    if parent_id and run["mode"] == "scene" and not run.get("briefPlanner"):
        previous = conn.execute("select document from hyperframe_layer_scenes where revision_id=%s and project_id=%s",
                                (parent_id, job.project_id)).fetchone()
        parent = previous[0] if previous else None
        conn.commit()
    asset_ids = None
    if group_edit and not any(item["kind"] == "image" for item in slots):
        asset_ids = set()
    if scoped:
        requested_slot = slots[0]
        if requested_slot["kind"] != "image":
            asset_ids = set()
        elif requested_slot.get("assetId"):
            asset_ids = {requested_slot["assetId"]}
    selected_assets = sorted(asset_ids) if asset_ids is not None else None
    has_media = asset_ids != set() and conn.execute("""select exists(select 1 from hyperframe_revision_inputs
        where revision_id=%s and project_id=%s and (%s::text[] is null or asset_id::text=any(%s::text[])))""",
        (revision_id, job.project_id, selected_assets, selected_assets)).fetchone()[0]
    if has_media:
        checkpoint_stage(conn, job, "media_started")
    assets = prepare_inputs(conn, job, storage, revision_id, asset_ids=asset_ids)
    if has_media:
        checkpoint_stage(conn, job, "media_prepared")
    image_ids = [item["path"].rsplit("/", 1)[-1].split(".")[0] for item in assets]
    font_weights = {}
    for font in font_manifest():
        font_weights.setdefault(font["family"], []).append(font["weight"])
    fonts = sorted(font_weights)
    saved = run.get("storyboardPlan") or {}
    if run.get("referenceArt") and "reviewedCaptions" in saved:
        remaining = set(run.get("resumeSceneIds", []))
        replay = (event for event in saved["reviewedCaptions"] if event["id"] in remaining)
        finished = generate_storyboard(conn, job, run, document, starter, ordinal, image_ids, replay, fonts)
        if finished:
            checkpoint_sound_plan(conn, job, run, saved.get("reviewedSounds", {}), document["output"], saved)
        finish_generation(conn, job, run, finished)
        return
    frames = document["output"]["duration"] * document["output"]["fps"]
    originals = {layer["id"]: layer for layer in slots}
    guided = run.get("guided") or (run.get("actionDirection") and requires_visual(document["output"], run.get("prompt")))
    if guided:
        run = {**run, "guided": True}
    catalog = run.get("moduleCatalog")
    personal = bool(run.get("personalVideo"))
    if personal and run.get("referenceArt") and not run.get("storyboardPlan"):
        consent = conn.execute("""select allow_style_review from video_key_actions where run_id=%s and owner_id=%s""",
                               (job.payload["run_id"], job.user_id)).fetchone()
        if not consent or not consent[0]:
            raise JobError("KEY_REQUIRED", "Confirm generation and the reference film review with your model.", terminal=True)
    reference = reference_style.selected(run) if not run.get("storyboardPlan") else None
    literal = None
    if (reference == swiss_grid.STYLE_ID and run["mode"] == "scene" and guided and not personal
            and not assets and not slots and not document["layers"] and not document["groups"]):
        literal = swiss_grid.literal_records(run["prompt"], document["output"])
    key = None
    if not literal:
        key = load_personal_key(conn, job) if personal else hyperframe_provider()
    if group_edit or scoped:
        author = build_group_prompt if group_edit else build_scoped_prompt
        composition = author(run, document, image_ids, fonts, draft=draft, starter=starter)
        prompt = "\n".join((ESTIMATE_INSTRUCTION, composition))
    elif catalog and not slots:
        guidance = motion_graphics_guidance(document["output"], scope="scene") if run.get("refinePrompts") is not False else ""
        composition = module_prompt(catalog, run, document, image_ids, fonts)
        prompt = "\n".join((ESTIMATE_INSTRUCTION, guidance, composition, sound_prompt(run)))
    else:
        prompt = prompt_for(run, document, draft, starter, parent, originals, image_ids, fonts)
    generation_path = "group" if group_edit else "modules" if catalog else "layers"
    effort = layer_effort(run["mode"] if generation_path == "layers" else generation_path,
                          default="medium" if run.get("briefPlanner") == 1 else "max")
    checkpoint_dispatch(conn, job, prompt, effort, generation_path)
    reference_images = (reference_style.film_image(reference),) if reference and not literal else ()

    def open_response(instruction, images=reference_images, *, review=False):
        if literal:
            return iter(literal)
        if call is not None:
            return iter(call(key, instruction))
        return metered_records(conn, job, key, instruction, personal=personal, effort="low" if review else effort, multiline_objects=bool(guided),
                               **({"images": images} if images else {}), **({"review": True} if review else {}),
                               on_text=lambda: checkpoint_first_text(conn, job))

    if guided and reference:
        def read_response(instruction):
            response = open_response(instruction)
            try:
                return reference_repair.response_records(generation_records(conn, job, response))
            finally:
                close = getattr(response, "close", None)
                if close:
                    close()

        def repair_prompt(context):
            return brief_prompt(run, document["output"], starter, image_ids, fonts, ESTIMATE_INSTRUCTION,
                                sound_prompt(run), repair=context)

        plan = reference_repair.generate_reference(
            conn, job, run, reference, document, starter, image_ids, fonts, assets, prompt,
            repair_prompt, read_response, open_response, reference_images, literal=bool(literal),
        )
        run["storyboardPlan"] = plan
        checkpoint_sound_plan(conn, job, run, plan["reviewedSounds"], document["output"], plan)
        finish_generation(conn, job, run, True)
        return

    if guided:
        received_all = False
        for attempt in range(1 + int(not personal and not run.get("storyboardPlan") and bool(run.get("actionDirection")))):
            response = open_response(prompt)
            try:
                stream = generation_records(conn, job, response)
                received_all = generate_storyboard(conn, job, run, document, starter, ordinal, image_ids, stream, fonts)
                break
            except VisualDirectionError as error:
                if personal or attempt or run.get("storyboardPlan") or not run.get("actionDirection"):
                    raise
                checkpoint_rejected_record(conn, job)
                prompt += f"\nRepair the storyboard before writing captions. Validation found: {error}"
            finally:
                close = getattr(response, "close", None)
                if close:
                    close()
    else:
        response = open_response(prompt)
        stream = generation_records(conn, job, response)
        try:
            if group_edit:
                generate_group_edit(conn, job, run, ordinal, document, frames, image_ids, fonts, stream)
                return
            received_all = generate_slot_layers(conn, job, run, document, ordinal, image_ids, font_weights, originals, stream)
        finally:
            close = getattr(response, "close", None)
            if close:
                close()
    if received_all:
        checkpoint_sound_plan(conn, job, run, {}, document["output"], run.get("storyboardPlan"))
    finish_generation(conn, job, run, received_all)


def generate_slot_layers(conn, job, run, document, ordinal, image_ids, font_weights, originals, stream):
    frames = document["output"]["duration"] * document["output"]["fps"]
    fonts = sorted(font_weights)
    expected = {key: slot(value, frames) for key, value in originals.items()}
    ordering = list(expected)
    completed = set()
    finished = False
    catalog = run.get("moduleCatalog")
    module_selected = bool(run.get("modulePlan"))
    scoped = run["mode"] in ("new", "change")
    for event in stream:
        if event.get("type") == "sounds":
            checkpoint_sound_plan(conn, job, run, event, document["output"])
        elif event.get("type") == "plan":
            if expected:
                checkpoint_rejected_record(conn, job)
                continue
            if catalog and "modules" in event:
                layers, groups = expand_module_plan(event, catalog, document, MAX_LAYERS)
                targets = {item["id"] for item in [*layers, *document["layers"]] if item["kind"] not in ("effect", "sound")}
                targets.update(group["id"] for group in [*document["groups"], *groups])
                planned = []
                for native in layers:
                    descriptor = slot(native, frames)
                    if native["kind"] == "text":
                        originals[native["id"]] = native
                        expected[native["id"]] = descriptor
                        descriptor = {**descriptor, "draft": native}
                    else:
                        normalized = normalize_layer(native, descriptor, frames, image_ids, fonts, targets)
                        descriptor = {**descriptor, "prepared" if native["kind"] == "effect" else "authored": normalized}
                    planned.append(descriptor)
                checkpoint_plan(conn, job, planned, groups=groups, module_plan=event["modules"])
                document["groups"].extend(groups)
                ordering = [item["id"] for item in planned]
                module_selected = True
                continue
            slots = event.get("slots")
            if run["mode"] != "scene" or event.get("version", 1) != 1 or not isinstance(slots, list) or not 1 <= len(slots) <= MAX_LAYERS:
                invalid("Rencana awal lapisan tidak cocok.")
            planned = [slot(item, frames) for item in slots]
            if any(item.get("groupId") is not None for item in planned):
                invalid("Grup lapisan dibuat oleh editor.")
            expected = {item["id"]: item for item in planned}
            if len(expected) != len(planned):
                invalid("Rencana mengandung ID lapisan duplikat.")
            ordering = list(expected)
            checkpoint_plan(conn, job, planned, run.get("styleEffect"))
        elif event.get("type") == "layer":
            if not expected:
                invalid("A layer arrived before the scene plan.")
            try:
                raw = event.get("layer")
                if not isinstance(raw, dict):
                    invalid("Data lapisan tidak valid.")
                requested = ident(raw.get("id"))
                if requested in completed:
                    continue
                if requested not in expected:
                    invalid("Lapisan ini tidak ada dalam rencana.")
                targets = {item["id"] for item in [*expected.values(), *document["layers"]] if item["kind"] not in ("effect", "sound")}
                targets.update(group["id"] for group in document["groups"])
                if scoped:
                    raw = scoped_layer_fields(raw, {**originals[requested], "mode": run["mode"], "validTargets": sorted(targets)})
                if module_selected and (not isinstance(raw.get("text"), str) or not raw["text"].strip()):
                    invalid("The starter text is empty.")
                layer = normalize_layer(raw, expected[requested], frames, image_ids, fonts, targets, originals.get(requested),
                                        authored=module_selected or run.get("fixedPreset", False), new=run["mode"] == "new")
            except JobError as error:
                if error.code != "COMPOSITION_INVALID":
                    raise
                checkpoint_rejected_record(conn, job)
                continue
            if layer["kind"] == "text":
                layer["weight"] = min(font_weights[layer["font"]], key=lambda weight: abs(weight - layer["weight"]))
                if module_selected or run.get("fixedPreset"):
                    fit_preset_copy(layer, raw, originals, document)
            if not checkpoint_layer(conn, job, layer, run, ordinal, ordering):
                checkpoint_rejected_record(conn, job)
                continue
            completed.add(requested)
            if completed == set(expected):
                finished = True
                break
        elif event.get("type") == "done":
            finished = True
            break
        elif not expected:
            invalid("Catatan generasi lapisan tidak dikenali.")
        else:
            checkpoint_rejected_record(conn, job)
    return finished and bool(expected)


def finish_generation(conn, job, run, received_all):
    assert_lease(conn, job)
    revision_id = job.payload["revision_id"]
    unfinished = received_all and conn.execute("""select exists (select 1 from hyperframe_layer_scenes s,
        jsonb_array_elements(s.pending) item where s.revision_id=%s and item->>'runId'=%s)""",
        (revision_id, job.payload["run_id"])).fetchone()[0]
    if not received_all or unfinished:
        raise JobError("LAYER_STREAM_INCOMPLETE", "Beberapa lapisan belum selesai. Coba lagi untuk melanjutkan.", terminal=True)
    if run["mode"] == "scene":
        conn.execute("select project_id from hyperframe_projects where project_id=%s for update", (job.project_id,))
        checkpoint_ready_sounds(conn, job, run, finished=True)
    conn.execute("update hyperframe_layer_runs set status='done' where id=%s", (job.payload["run_id"],))
    if run["mode"] == "scene":
        conn.execute("update hyperframe_layer_scenes set state='ready', error_message=null,sequence=sequence+1 where revision_id=%s", (revision_id,))
        conn.execute("update hyperframe_projects set active_revision_id=null where project_id=%s and active_revision_id=%s", (job.project_id, revision_id))
    event_id, = conn.execute("select current_setting('klipmatic.new_alert',true)").fetchone()
    conn.commit()
    if event_id:
        log_threshold(event_id)


def handle_layer_generation(conn: psycopg.Connection, job: Job):
    with LeaseHeartbeat(conn, job):
        generate_layers(conn, job, storage_from_env())
