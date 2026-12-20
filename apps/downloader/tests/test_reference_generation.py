import base64
import io
import json
import os
from copy import deepcopy
from pathlib import Path

import pytest
from PIL import Image

from app.hyperframes import reference_review, reference_style
from app.hyperframes.action_direction import VisualDirectionError
from app.hyperframes.brief_planner import brief_intent, compile_brief_storyboard
from app.hyperframes.fonts import font_manifest
from tests.reference_market import BRIEF, OUTPUT, REQUEST, STYLE, sample_records

FONTS = sorted({f["family"] for f in font_manifest()})
EMPTY = {"version": 1, "output": OUTPUT, "groups": [], "layers": []}


def verdict(shot):
    return {"id": shot, "art": True, "motion": True, "brief": True, "takeFrames": [1, 4],
            "referenceCue": "A suited figure gestures in front of a paneled set.",
            "takeCue": "The trader extends an arm over a crate as it changes hands."}


def chart_only():
    intent = brief_intent({"type": "intent", "mode": "visual", "action": None,
                           "subjects": [{"id": "demand", "evidence": "demand"}]}, BRIEF)
    line = {"id": "curve", "name": "Demand curve", "kind": "shape", "subjectId": "demand",
            "color": "#ffce44", "x": .12, "y": .15, "width": .7, "height": .58,
            "drawing": [{"stroke": .016, "commands": [["M", 0, 0], ["Q", .45, .8, 1, 1]]}],
            "keyframes": [[0, 0, 0, 1, 0, 1, .1], [100, 0, 0, 1, 0, 1, 1]]}
    beat = {"id": "pasar", "name": "Permintaan", "weight": 3, "shot": "wide", "subjects": ["demand"],
            "before": "Harga naik", "action": "Demand falls as the curve is drawn", "payoff": "Demand is lower",
            "elements": [line], "palette": {"background": "#0D0C2B"}}
    return intent, {"type": "storyboard", "scenes": [beat]}


def test_chart_only_supply_demand_cannot_complete_bold_flat_motion():
    intent, event = chart_only()
    legacy = dict(REQUEST)
    legacy.pop("referenceArt")
    assert compile_brief_storyboard(deepcopy(event), intent, OUTPUT, [], FONTS, legacy, None)["scenes"]
    with pytest.raises(VisualDirectionError, match="illustrated"):
        compile_brief_storyboard(event, intent, OUTPUT, [], FONTS, REQUEST, None)


def test_every_selected_film_has_its_own_chronological_generation_reference():
    assets = reference_style.DIRECTORY.parent
    picker = json.loads((assets/"style-examples.json").read_bytes())
    profiles = {p["id"] for p in json.loads((assets/"luna-profiles.json").read_bytes())["profiles"]} - {"auto"}
    assert profiles == set(picker) == set(reference_style.catalog())
    digests = set()
    for key, entry in reference_style.catalog().items():
        assert entry["sourceDigest"] == picker[key]["sourceDigest"]
        assert len(entry["frameIndices"]) >= 4 and entry["frameIndices"] == sorted(set(entry["frameIndices"]))
        assert picker[key]["frame"] in entry["frameIndices"]
        motion = entry["motionFrameIndices"]
        assert len(motion) == len(entry["frameIndices"]) and motion == sorted(set(motion))
        assert len(set(entry["motionTimesMs"])) == len(motion) and motion[-1] < picker[key]["frameCount"]
        assert key == reference_style.selected({"profile": {"id": key}, "referenceArt": 1})
        with Image.open(io.BytesIO(base64.b64decode(reference_style.film_image(key), validate=True))) as sheet:
            assert sheet.format == "JPEG" and sheet.width == len(entry["frameIndices"]) * 256
            assert sheet.height == 2 * round(256 * picker[key]["height"] / picker[key]["width"])
        assert reference_style.art_direction(key)
        digests.add(entry["sourceDigest"])
    assert len(digests) == 134
    with pytest.raises(VisualDirectionError, match="same example film revision"):
        reference_style.selected({**REQUEST, "referenceDigest": "outdated"})


@pytest.mark.parametrize("provider", ["openai_compat", "anthropic_compat", "gemini"])
def test_native_requests_keep_exact_image_order(provider):
    body = {"contents": [{"parts": [{"text":"brief"}]}]} if provider == "gemini" else {"messages":[{"role":"user","content":"brief"}]}
    reference_style.attach_images(body, provider, ["REF", "FIRST", "SECOND"])
    if provider == "gemini":
        parts = body["contents"][0]["parts"]
        assert [p["inlineData"]["data"] for p in parts[1:]] == ["REF","FIRST","SECOND"]
    else:
        parts = body["messages"][0]["content"]
        assert parts[0]["text"] == "brief"
        assert [(p["source"]["data"] if provider=="anthropic_compat" else p["image_url"]["url"].split(",")[1])
                for p in parts[1:]] == ["REF","FIRST","SECOND"]


def test_review_requires_visible_art_motion_and_original_subject_in_every_shot():
    plan, scene = reference_review.candidate(sample_records(), REQUEST, EMPTY, [], FONTS, None)
    assert {group["styleId"] for group in scene["groups"]} == {STYLE}
    assert sum(bool(layer.get("figure")) for layer in scene["layers"]) == 5
    assert plan["reviewedCaptions"][0]["headline"] == next(layer["text"] for layer in scene["layers"] if layer["kind"]=="text")
    passed = [verdict(beat["id"]) for beat in plan["scenes"]]
    assert len(reference_review.require_match(iter([{"shots":passed}]), plan)) == len(passed)
    with pytest.raises(VisualDirectionError, match="two rendered frames"):
        reference_review.require_match(iter([{"shots":[*passed[:-1], {**passed[-1], "takeFrames":[2,2]}]}]), plan)
    for key in ("art","motion","brief"):
        rejected = deepcopy(passed)
        rejected[-1][key] = False
        rejected[-1]["repair"] = "The diagram contains no visible exchange."
        with pytest.raises(VisualDirectionError, match="no visible exchange"):
            reference_review.require_match(iter([{"shots":rejected}]), plan)
    with pytest.raises(VisualDirectionError):
        reference_review.require_match(iter([{"shots":passed[:-1]}]), plan)


def test_worker_repairs_a_rejected_render_before_it_publishes(conn, monkeypatch):
    from tests.test_brief_planner import run_brief
    reviewed = []
    def samples(doc, plan, assets):
        reviewed.append(doc)
        assert conn.execute("select document->'layers' from hyperframe_layer_scenes").fetchone()[0] == []
        return ["sample"]*len(plan["scenes"])
    monkeypatch.setattr(reference_review, "render_samples", samples)
    pass_shots = [verdict(i) for i in ("pasar","pasokan","sepakat")]
    rejected = deepcopy(pass_shots)
    rejected[0].update(motion=False, repair="Show the fruit moving into the buyer's hand.")
    responses = [sample_records(), [{"shots": rejected}], sample_records(), [{"shots":pass_shots}]]
    (doc,state), error, calls = run_brief(conn, monkeypatch, responses, request=REQUEST, output=OUTPUT)
    assert error is None and state == "ready"
    assert len(calls) == 4 and "buyer's hand" in calls[2]
    assert len(reviewed) == 2
    assert doc["layers"] == reviewed[-1]["layers"]
    saved = conn.execute("select request->'storyboardPlan' from hyperframe_layer_runs").fetchone()[0]
    assert saved["referenceDigest"] == reference_style.catalog()[STYLE]["sourceDigest"]
    assert [s["id"] for s in saved["visualReview"]] == ["pasar","pasokan","sepakat"]


@pytest.mark.parametrize("consent,styled,allowed", [(False, True, False), (True, False, False), (True, True, True)])
def test_personal_film_review_requires_consent_and_a_styled_dispatched_run(conn, consent, styled, allowed):
    from psycopg.types.json import Jsonb
    from app.errors import JobError
    from app.hyperframes.metering import reserve_call
    from app.queue import claim_job
    user, = conn.execute("insert into auth.users(email) values ('styles@example.test') returning id").fetchone()
    conn.execute("insert into profiles(user_id) values(%s)", (user,))
    project, = conn.execute("insert into projects(user_id,kind,title) values(%s,'hyperframes','Market') returning id", (user,)).fetchone()
    conn.execute("insert into hyperframe_projects(project_id) values(%s)", (project,))
    revision, = conn.execute("insert into hyperframe_revisions(project_id,number,input) values(%s,1,'{}') returning id", (project,)).fetchone()
    conn.execute("insert into hyperframe_layer_scenes(project_id,revision_id,document) values(%s,%s,%s)",
                 (project, revision, Jsonb(EMPTY)))
    grant, = conn.execute("""insert into video_key_actions(id,owner_id,provider,model,endpoint,expires_at,allow_style_review)
        values(gen_random_uuid(),%s,'gemini','fixture','https://example.test',now()+interval '5 minutes',%s) returning id""",
        (user, consent)).fetchone()
    conn.execute("select set_config('klipmatic.video_key',%s,true)", (str(grant),))
    run, = conn.execute("""insert into hyperframe_layer_runs(id,project_id,revision_id,ordinal,request)
        values(gen_random_uuid(),%s,%s,1,%s) returning id""", (project, revision, Jsonb(REQUEST if styled else {"mode":"scene"}))).fetchone()
    conn.execute("insert into jobs(type,user_id,project_id,payload) values('hyperframes_layers',%s,%s,%s)",
                 (user, project, Jsonb({"run_id": str(run), "revision_id": str(revision)})))
    conn.commit()
    job = claim_job(conn, "review-test", ("hyperframes_layers",))
    conn.execute("update hyperframe_layer_runs set status='running' where id=%s", (run,))
    conn.commit()
    def denied():
        with pytest.raises(JobError) as red:
            reserve_call(conn, job, "check", personal=True, review=True, image_count=2)
        assert red.value.code == "KEY_REQUIRED"
    denied()
    reserve_call(conn, job, "create", personal=True, image_count=1)
    if allowed:
        assert reserve_call(conn, job, "check", personal=True, review=True, image_count=2)[1] == 2048
    denied()
    assert conn.execute("select count(*) from generation_calls where run_id=%s", (run,)).fetchone()[0] == 1 + allowed


def test_reference_opening_keeps_a_subject_in_step_with_its_painted_joint():
    intent, event = chart_only()
    pointer = event["scenes"][0]["elements"][0]
    del pointer["drawing"]
    pointer["painting"] = [{"d": "M5 50L90 35L18 56Z", "color": "#FFCE44",
                            "pivot": [12, 50], "swing": 40, "window": [45, 60]}]
    rest = [0, 0, 1, 0, 1, 1]
    moved = [.12, 0, 1, 0, 1, 1]
    keys = [[0, *rest], [45, *rest], [60, *moved], [100, *moved]]
    pointer["keyframes"] = deepcopy(keys)
    request = {**REQUEST, "profile": {"id": "doorless-algorithm-manim-canvas", "version": 1}}
    plan = compile_brief_storyboard(event, intent, OUTPUT, [], FONTS, request, None)
    layer = next(slot for slot in plan["scenes"][0]["slots"] if slot.get("painting"))
    assert layer["easing"] == "step" and layer["keyframes"] == keys
    assert layer["painting"][0]["window"] == [45, 60]


def test_joint_motion_stops_and_camera_stops_preserve_rebounds_and_holds():
    part = {"mesh":"box","size":[1,1,1],"at":[0,0,0],"color":"#996633","spin":[0,80,0],
            "travel":[[0,0],[50,1.15],[72,.95],[100,1]],"interpolation":"linear","poseFps":12}
    track = [[0,15,22,1,0,0,0],[75,-18,12,1.8,.3,0,0],[100,-18,12,1.8,.3,0,0]]
    spec = {"projection":"orthographic","parts":[part],"cameraStops":track}
    model = reference_style.model(spec)
    assert model["cameraStops"] == track and model["parts"][0]["travel"] == part["travel"]
    still_part = {k: v for k, v in part.items() if k not in ("spin", "travel")}
    turntable = {"parts": [still_part], "orbit": 45}
    assert reference_style.intrinsic_motion({"model": turntable}) == [(0, 100)]
    assert reference_style.intrinsic_motion({"model": {**turntable, "cameraStops": track}}) == [(0, 75)]
    fixed = [[0, *track[-1][1:]], track[-1]]
    assert reference_style.intrinsic_motion({"model": {**turntable, "cameraStops": fixed}}) == []
    with pytest.raises(VisualDirectionError):
        reference_style.model({**spec, "cameraStops":[track[0],track[0],track[-1]]})
    with pytest.raises(VisualDirectionError):
        reference_style.painting([{"d":"M0 0L1e99 0Z","color":"#121212"}])


@pytest.mark.skipif(not (Path(os.getenv("KLIPMATIC_REFERENCE_PLAYER", "")).is_file()
                         and Path(os.getenv("BROWSER_EXECUTABLE", "")).is_file()), reason="requires the built worker player and Chromium")
def test_production_painter_accepts_the_market_and_rejects_motion_hidden_behind_it(conn, monkeypatch):
    from tests.test_brief_planner import run_brief
    result = {"shots": [verdict(i) for i in ("pasar", "pasokan", "sepakat")]}
    (doc, state), error, calls = run_brief(conn, monkeypatch, [sample_records(), [result]], request=REQUEST, output=OUTPUT)
    assert error is None and state == "ready" and len(calls) == 2
    plan = conn.execute("select request->'storyboardPlan' from hyperframe_layer_runs").fetchone()[0]
    group = doc["groups"][0]
    # Same pose keys and subject IDs. A full-frame opaque set in front hides every moving item.
    cover = next(layer for layer in doc["layers"] if layer.get("painting") and layer["groupId"] == group["id"])
    doc["layers"].append(dict(cover, id="occluding-set"))
    with pytest.raises(VisualDirectionError, match="stayed still"):
        reference_review.render_samples(doc, {**plan, "scenes": plan["scenes"][:1]}, [])
