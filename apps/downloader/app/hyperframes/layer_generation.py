from __future__ import annotations

import json
import math
import re
from collections.abc import Callable, Iterable

import psycopg
from psycopg.types.json import Jsonb

from app.errors import JobError
from app.hyperframes.fonts import font_manifest
from app.hyperframes.inputs import prepare_inputs
from app.hyperframes.layer_modules import expand_module_plan, module_prompt
from app.hyperframes.layer_prompt import build_group_prompt, build_scoped_prompt, scoped_layer_fields
from app.hyperframes.layer_state import insert_layer, release_prepared
from app.hyperframes.layer_stream import layer_effort, provider_records
from app.hyperframes.lease import LeaseHeartbeat, assert_lease
from app.hyperframes.provider import hyperframe_provider
from app.queue import Job
from app.storage import Storage, storage_from_env

KINDS = ("background", "shape", "image", "text", "effect")
EFFECTS = ("rise", "focus", "grain", "snap", "wipe", "bounce", "heartbeat")
SHAPES = ("rectangle", "ellipse", "triangle", "grid", "shade")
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
    if not isinstance(value, str) or len(value) > limit or (not empty and not value.strip()):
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
    if kind in ("text", "background", "shape"):
        color = value.get("color", "#171812" if background else "#fff4df")
        if not isinstance(color, str) or not COLOR.fullmatch(color):
            invalid("Gunakan warna heksadesimal pada lapisan.")
        result["color"] = color.lower()
    if kind == "text":
        result.update(
            text=name(value.get("text", ""), 1200, True), font=choice(value.get("font", "Inter"), fonts),
            weight=number(value.get("weight", 700), 100, 900, True),
            size=number(value.get("size", .074), .008, .45), align=choice(value.get("align", "left"), ("left", "center", "right")),
        )
    elif kind == "image":
        asset = value.get("assetId")
        if asset is not None and (not isinstance(asset, str) or asset not in image_ids):
            invalid("Gambar itu tidak tersedia untuk lapisan.")
        result.update(assetId=asset, fit=choice(value.get("fit", "cover"), ("cover", "contain")))
    elif kind == "shape":
        result["shape"] = choice(value.get("shape", "rectangle"), SHAPES)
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


def prompt_for(request, document, draft, starter, parent, expected, image_ids, fonts):
    fixed = bool(expected or request["mode"] != "scene")
    template = {
        "type": "layer",
        "layer": {"id": "headline", "kind": "text", "name": "Judul", "text": "Teks judul",
                  "start": 0, "end": 150, "x": .1, "y": .25, "width": .8, "height": .26, "color": "#ffffff"},
    }
    context = {
        "output": document["output"], "availableImageIds": image_ids, "fonts": fonts,
        "starter": starter, "previousComposition": parent,
        "currentLayers": document["layers"], "fixedSlots": expected,
        "instruction": request.get("prompt") or draft.get("prompt"),
    }
    task = ("Edit only the single layer in fixedSlots. Keep its ID, kind, and group membership. "
            "Preserve fields the edit does not require changing, including timing and visibility."
            if request["mode"] == "change" else "Build an editable Klipmatic motion graphics timeline.")
    return "\n".join([
        task + " Return newline-delimited JSON, one complete object per line. No Markdown or commentary.",
        "Use integer frame coordinates at 30 fps. One layer per title, image, shape, background or effect. IDs are short letters/numbers/hyphens.",
        "Plan from back to front. " + ("Use the exact supplied IDs and kinds for fixed slots. Give only the requested layers."
                                       if fixed else 'After the estimate, send {"type":"plan","version":1,"slots":[{"id":"headline","name":"Judul","kind":"text","start":0,"end":150}]}.'),
        "Then emit each layer as its own JSON line so it can be edited immediately. Finish with {\"type\":\"done\"}.",
        "Layer x/y/width/height are normalized. Text size is a fraction of the short output dimension. Colors are six-digit hex.",
        "Use owned image IDs only. An empty image may use null. Effects: rise, focus, grain, snap, wipe, bounce, heartbeat. Shapes: rectangle, ellipse, triangle, grid, shade.",
        "Never generate code or use URLs. Keep existing slot geometry and effect links for fixed preset slots. Example: " + json.dumps(template),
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


def checkpoint_plan(conn, job, planned, style_effect=None, *, groups=(), module_plan=None):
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
    fresh_ids = [item["id"] for item in [*planned, *groups]]
    if reserved.intersection(fresh_ids) or len(set(fresh_ids)) != len(fresh_ids) or len(occupied) + len(planned) > MAX_LAYERS:
        invalid("Rencana bertabrakan dengan lapisan di timeline atau melebihi batas.")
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
    targets = {item["id"] for item in document["layers"] if item["kind"] != "effect"}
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


def checkpoint_layer(conn, job, layer, run, ordinal, ordering):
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
    if run["mode"] == "change":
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
        if not group_id or any(item["id"] == group_id for item in document["groups"]):
            before = waiting[0].get("before", ordering[ordering.index(layer_id) + 1:])
            if layer["kind"] == "effect":
                pending.append({**waiting[0], "before": before, "prepared": layer})
            else:
                insert_layer(layers, layer, before)
    document["layers"] = layers
    pending = release_prepared(document, pending, touched)
    if len({item["id"] for item in [*layers, *pending]}) > MAX_LAYERS:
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
    if parent_id and run["mode"] == "scene":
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
    fonts = sorted({font["family"] for font in font_manifest()})
    frames = document["output"]["duration"] * document["output"]["fps"]
    originals = {layer["id"]: layer for layer in slots}
    expected = {key: slot(value, frames) for key, value in originals.items()}
    ordering = list(expected)
    completed = set()
    finished = False
    catalog = run.get("moduleCatalog")
    module_selected = bool(run.get("modulePlan"))
    key = hyperframe_provider()
    prompt = (build_group_prompt(run, document, image_ids, fonts) if group_edit else
              build_scoped_prompt(run, document, image_ids, fonts) if scoped else
              module_prompt(catalog, run, document, image_ids, fonts) if catalog and not slots else
              prompt_for(run, document, draft, starter, parent, originals, image_ids, fonts))
    prompt = ESTIMATE_INSTRUCTION + "\n" + prompt
    generation_path = "group" if group_edit else "modules" if catalog else "layers"
    effort = layer_effort(run["mode"] if generation_path == "layers" else generation_path)
    checkpoint_dispatch(conn, job, prompt, effort, generation_path)
    response = (call(key, prompt) if call is not None else provider_records(
        key, prompt, effort=effort, on_text=lambda: checkpoint_first_text(conn, job)))
    stream = generation_records(conn, job, response)
    if group_edit:
        generate_group_edit(conn, job, run, ordinal, document, frames, image_ids, fonts, stream)
        return
    for event in stream:
        if event.get("type") == "plan":
            if expected:
                checkpoint_rejected_record(conn, job)
                continue
            if catalog and "modules" in event:
                layers, groups = expand_module_plan(event, catalog, document, MAX_LAYERS)
                targets = {item["id"] for item in [*layers, *document["layers"]] if item["kind"] != "effect"}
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
                targets = {item["id"] for item in [*expected.values(), *document["layers"]] if item["kind"] != "effect"}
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
    assert_lease(conn, job)
    received_all = finished and bool(expected)
    unfinished = received_all and conn.execute("""select exists (select 1 from hyperframe_layer_scenes s,
        jsonb_array_elements(s.pending) item where s.revision_id=%s and item->>'runId'=%s)""",
        (revision_id, job.payload["run_id"])).fetchone()[0]
    if not received_all or unfinished:
        raise JobError("LAYER_STREAM_INCOMPLETE", "Beberapa lapisan belum selesai. Coba lagi untuk melanjutkan.", terminal=True)
    if run["mode"] == "scene":
        conn.execute("select project_id from hyperframe_projects where project_id=%s for update", (job.project_id,))
    conn.execute("update hyperframe_layer_runs set status='done' where id=%s", (job.payload["run_id"],))
    if run["mode"] == "scene":
        conn.execute("update hyperframe_layer_scenes set state='ready', error_message=null,sequence=sequence+1 where revision_id=%s", (revision_id,))
        conn.execute("update hyperframe_projects set active_revision_id=null where project_id=%s and active_revision_id=%s", (job.project_id, revision_id))
    conn.commit()


def handle_layer_generation(conn: psycopg.Connection, job: Job):
    with LeaseHeartbeat(conn, job):
        generate_layers(conn, job, storage_from_env())
