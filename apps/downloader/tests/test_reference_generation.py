import base64
import io
import json
import os
import subprocess
from copy import deepcopy
from pathlib import Path

import pytest
from PIL import Image

from app.errors import JobError
from app.hyperframes import reference_repair, reference_review, reference_style, swiss_grid
from app.hyperframes.action_direction import VisualDirectionError
from app.hyperframes.brief_planner import brief_intent, brief_outline, compile_brief_storyboard, compile_reference_shots
from app.hyperframes.fonts import font_manifest
from tests.reference_market import BRIEF, OUTPUT, REQUEST, STYLE, sample_records

FONTS = sorted({f["family"] for f in font_manifest()})
EMPTY = {"version": 1, "output": OUTPUT, "groups": [], "layers": []}
HAS_REVIEW_BROWSER = all(Path(os.getenv(key, "")).is_file()
                         for key in ("KLIPMATIC_REFERENCE_PLAYER", "BROWSER_EXECUTABLE"))


def verdict(shot):
    return {"id": shot, "art": True, "motion": True, "brief": True, "takeFrames": [1, 4],
            "referenceCue": "A suited figure gestures in front of a paneled set.",
            "takeCue": "The trader extends an arm over a crate as it changes hands."}



@pytest.fixture
def reference_browser(tmp_path, monkeypatch):
    for variable, name in (("KLIPMATIC_REFERENCE_PLAYER", "player.js"), ("BROWSER_EXECUTABLE", "chrome.exe")):
        executable = tmp_path / name
        executable.touch()
        executable.chmod(0o700)
        monkeypatch.setenv(variable, str(executable))


def render_answer(command, groups):
    frames = {"strips": ["x" * 120 for _ in groups], "movingPairs": {group: [[1, 4]] for group in groups}}
    return subprocess.CompletedProcess(command, 0, json.dumps({"id": "frames", "value": json.dumps(frames)}).encode())


def run_review():
    plan, scene = reference_review.candidate(sample_records(), REQUEST, EMPTY, [], FONTS, None)
    candidates = {
        beat["id"]: {"beat": beat, "layers": [layer for layer in scene["layers"] if layer.get("groupId") == beat["group"]["id"]]}
        for beat in plan["scenes"]
    }
    state = {"outline": plan["scenes"], "approved": {}, "intent": {"mode": plan["intentMode"]}}
    return candidates, state


def test_reference_review_retry_reuses_the_candidate_and_reviews_once(reference_browser, monkeypatch):
    candidates, state = run_review()
    attempts, reviews = [], []

    def render(command, *, timeout, **options):
        folder = Path(command[3])
        groups = json.loads((folder / "data.js").read_text().split("=", 1)[1])["groups"]
        attempts.append((folder, groups))
        assert timeout <= 75
        if len(attempts) == 1:
            raise subprocess.TimeoutExpired(command, timeout)
        return render_answer(command, groups)

    def judge(_prompt, images, *, review):
        assert review
        reviews.append(images)
        return iter([{"shots": [verdict(shot) for shot in candidates]}])

    monkeypatch.setattr(reference_review.subprocess, "run", render)
    errors = {}
    result = reference_repair.review_shots(EMPTY, state, candidates, errors, REQUEST, STYLE, [], ("ref",), judge, False)
    assert result.keys() == candidates.keys() and not errors
    assert len(attempts) == 2 and attempts[0][0] != attempts[1][0]
    assert attempts[0][1] == attempts[1][1]
    assert len(reviews) == 1 and len(reviews[0]) == 4


def test_reference_review_isolates_a_painter_failure(reference_browser, monkeypatch, caplog):
    candidates, state = run_review()
    attempts, reviews = [], []

    def render(command, **options):
        groups = json.loads((Path(command[3]) / "data.js").read_text().split("=", 1)[1])["groups"]
        attempts.append(groups)
        if len(groups) > 1 or groups == ["scene-pasokan"]:
            return subprocess.CompletedProcess(command, 0, b'{"id":"render-error","value":"omit this detail"}')
        return render_answer(command, groups)

    def judge(_prompt, images, *, review):
        assert review
        reviews.append(images)
        return iter([{"shots": [verdict("pasar"), verdict("sepakat")]}])

    monkeypatch.setattr(reference_review.subprocess, "run", render)
    errors = {}
    result = reference_repair.review_shots(EMPTY, state, candidates, errors, REQUEST, STYLE, [], ("ref",), judge, False)
    assert list(result) == ["pasar", "sepakat"]
    assert set(errors) == {"pasokan"}
    assert len(attempts) == 4 and len(reviews[0]) == 3 and len(reviews) == 1
    events = [record.event_fields for record in caplog.records if record.getMessage() == "style_review.render_failed"]
    assert any(event["phase"] == "paint" and event["candidate_id"] == "pasokan" for event in events)
    assert "omit this detail" not in caplog.text


def test_reference_review_reports_the_browser_stage(reference_browser, monkeypatch):
    plan, scene = reference_review.candidate(sample_records(), REQUEST, EMPTY, [], FONTS, None)

    def fail_to_navigate(command, **_):
        data = b'{"id":"driver-error","phase":"navigate","reason":"browser_timeout"}'
        return subprocess.CompletedProcess(command, 0, data)

    monkeypatch.setattr(reference_review.subprocess, "run", fail_to_navigate)
    with pytest.raises(reference_review.ReviewRenderError) as failed:
        reference_review.render_samples(scene, plan, [])
    assert failed.value.phase == "navigate"
    assert failed.value.reason == "browser_timeout" and failed.value.transient


def test_reference_review_budget_preserves_the_usable_shot(monkeypatch):
    candidates, state = run_review()
    now = [10]
    attempts = []

    def render(_take, plan, _assets, *, timeout):
        keys = [beat["id"] for beat in plan["scenes"]]
        attempts.append((keys, timeout))
        if len(keys) > 1:
            now[0] += timeout
            if len(attempts) == 1:
                raise reference_review.ReviewRenderError("browser_timeout", "driver")
            raise reference_review.ReviewRenderError("painter_failed", "paint")
        if keys == ["pasar"]:
            now[0] += timeout
            plan["movingFramePairs"] = {"pasar": [[1, 4]]}
            return ["sample"]
        now[0] += timeout
        raise reference_review.ReviewRenderError("browser_timeout", "driver")

    def judge(_prompt, images, *, review):
        assert images == ("ref", "sample") and review
        return iter([{"shots": [verdict("pasar")]}])

    monkeypatch.setattr(reference_repair, "monotonic", lambda: now[0])
    monkeypatch.setattr(reference_review, "render_samples", render)
    errors = {}
    result = reference_repair.review_shots(EMPTY, state, candidates, errors, REQUEST, STYLE, [], ("ref",), judge, False)
    assert list(result) == ["pasar"] and set(errors) == {"pasokan", "sepakat"}
    assert [timeout for _, timeout in attempts] == [75, 75, 75, 15]
    assert attempts[-1][0] == ["pasokan"] and now[0] == 250


def test_isolation_keeps_artwork_feedback_when_another_shot_times_out(monkeypatch):
    candidates, state = run_review()

    def render(_take, plan, _assets, *, timeout):
        keys = [beat["id"] for beat in plan["scenes"]]
        if len(keys) > 1:
            raise reference_review.ReviewRenderError("painter_failed", "paint")
        if keys == ["pasar"]:
            raise reference_review.ReviewRenderError("browser_timeout", "frames")
        plan["renderErrors"] = {"pasokan": "Show the subject moving."}
        return [None]

    def judge(*args, **kwargs):
        pytest.fail("Rejected shots have no frames for the reviewer.")

    monkeypatch.setattr(reference_review, "render_samples", render)
    errors = {}
    eligible = {key: candidates[key] for key in ("pasar", "pasokan")}
    result = reference_repair.review_shots(EMPTY, state, eligible, errors, REQUEST, STYLE, [], (), judge, False)
    assert result == {}
    assert "Retry generation" in errors["pasar"]
    assert errors["pasokan"] == "Show the subject moving."


def test_persistent_single_shot_browser_failure_stops_before_provider_review(monkeypatch):
    candidates, state = run_review()
    attempts = []

    def render(_take, _plan, _assets, *, timeout):
        attempts.append(timeout)
        raise reference_review.ReviewRenderError("browser_unavailable", "launch")

    def judge(*args, **kwargs):
        pytest.fail("An unavailable browser cannot produce frames for the reviewer.")

    monkeypatch.setattr(reference_review, "render_samples", render)
    with pytest.raises(reference_review.ReviewRenderError, match="Retry generation") as failed:
        reference_repair.review_shots(EMPTY, state, {"pasar": candidates["pasar"]}, {}, REQUEST, STYLE, [], (), judge, False)
    assert len(attempts) == 2 and failed.value.phase == "launch"


def test_reference_review_missing_runtime_is_terminal(reference_browser, monkeypatch):
    plan, scene = reference_review.candidate(sample_records(), REQUEST, EMPTY, [], FONTS, None)
    monkeypatch.setenv("KLIPMATIC_REFERENCE_PLAYER", str(Path(os.environ["KLIPMATIC_REFERENCE_PLAYER"]).with_name("missing")))
    with pytest.raises(JobError) as failed:
        reference_review.render_samples(scene, plan, [])
    assert failed.value.code == "STYLE_REVIEW_UNAVAILABLE"
    assert failed.value.reason == "runtime_missing" and failed.value.terminal


@pytest.mark.parametrize("malformed", [
    [],
    {"strips": [None, None, None], "failures": [], "movingPairs": {}},
    {"strips": ["x" * 120] * 3, "movingPairs": None},
    {"strips": ["x" * 120] * 3, "movingPairs": {
        "scene-pasar": [True, 2], "scene-pasokan": [[1, 4]], "scene-sepakat": [[1, 4]],
    }},
])
def test_reference_review_rejects_a_malformed_frame_response(reference_browser, monkeypatch, malformed):
    plan, scene = reference_review.candidate(sample_records(), REQUEST, EMPTY, [], FONTS, None)
    response = malformed if isinstance(malformed, list) else {"id": "frames", "value": json.dumps(malformed)}
    monkeypatch.setattr(reference_review.subprocess, "run",
                        lambda cmd, **kw: subprocess.CompletedProcess(cmd, 0, json.dumps(response).encode()))
    with pytest.raises(JobError) as failed:
        reference_review.render_samples(scene, plan, [])
    assert failed.value.reason == "output_invalid"
    assert "movingFramePairs" not in plan


@pytest.mark.parametrize("weight", [None, 0, 13, 2.5, "3"])
def test_reference_shot_with_locked_timing_uses_default_weight(weight):
    records = sample_records()
    intent = brief_intent(records[0], BRIEF)
    raw = records[1]["scenes"]
    outline = brief_outline(raw, OUTPUT, REQUEST, FONTS)
    raw[0]["weight"] = weight
    errors = {}
    compiled = compile_reference_shots(outline, {shot["id"]: shot for shot in raw}, intent, EMPTY, [], FONTS, REQUEST, None, errors)
    group = compiled[raw[0]["id"]]["group"]
    assert not errors
    assert (group["start"], group["end"]) == (outline[0]["start"], outline[0]["end"])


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


def test_review_cannot_use_a_pair_that_shows_no_measured_motion():
    plan, _ = reference_review.candidate(sample_records(), REQUEST, EMPTY, [], FONTS, None)
    shots = [verdict(beat["id"]) for beat in plan["scenes"]]
    plan["movingFramePairs"] = {beat["id"]: [[2, 4]] for beat in plan["scenes"]}
    with pytest.raises(VisualDirectionError, match="visible change between"):
        reference_review.require_match(iter([{"shots": shots}]), plan)
    for shot in shots:
        shot["takeFrames"] = [2, 4]
    assert reference_review.require_match(iter([{"shots": shots}]), plan)[0]["takeFrames"] == [2, 4]


def test_dimensional_references_require_geometry_even_for_a_title_brief():
    for style, reference in reference_style.catalog().items():
        if reference["medium"] == "volume":
            with pytest.raises(VisualDirectionError, match="modeled subject or setting"):
                reference_style.check_art(style, [{"elements": [{"kind": "text", "width": .7, "height": .2}]}], "typography")


def test_worker_repairs_a_rejected_render_before_it_publishes(conn, monkeypatch):
    from tests.test_brief_planner import run_brief
    reviewed = []
    def samples(doc, plan, assets, *, timeout):
        reviewed.append(doc)
        saved = conn.execute("select document->'layers' from hyperframe_layer_scenes").fetchone()[0]
        assert {layer["groupId"] for layer in saved} == (set() if len(reviewed) == 1 else {"scene-pasar", "scene-sepakat"})
        return ["sample"]*len(plan["scenes"])
    monkeypatch.setattr(reference_review, "render_samples", samples)
    pass_shots = [verdict(i) for i in ("pasar","pasokan","sepakat")]
    rejected = deepcopy(pass_shots)
    rejected[1].update(motion=False, repair="Show the second crate coming into view.")
    replacement = sample_records()
    replacement[1]["scenes"] = replacement[1]["scenes"][1:2]
    responses = [sample_records(), [{"shots": rejected}], replacement, [{"shots": pass_shots[1:2]}]]
    (doc,state), error, calls = run_brief(conn, monkeypatch, responses, request=REQUEST, output=OUTPUT)
    assert error is None and state == "ready"
    assert len(calls) == 4 and "second crate" in calls[2]
    instructions, payload = calls[2].rsplit("\nInput: ", 1)
    repair = json.loads(payload)["repair"]
    pending, = repair["pending"]
    first, last = repair["ready"]
    assert pending["id"] == "pasokan"
    assert first["id"] == "pasar" and first["before"] == "Satu peti menunggu di meja."
    assert first["payoff"] == "Peti jeruk berpindah ke pembeli."
    assert last["id"] == "sepakat" and last["before"] == "Pembeli dan pedagang menunggu."
    assert first["end"] == pending["start"] and pending["end"] == last["start"]
    assert "preceding shot's payoff" in instructions and "following shot's opening" in instructions
    assert "open on a composed first frame" not in instructions
    assert len(reviewed) == 2
    assert {layer["id"]: layer for layer in doc["layers"]} == {layer["id"]: layer for layer in reviewed[-1]["layers"]}
    saved = conn.execute("select request->'storyboardPlan' from hyperframe_layer_runs").fetchone()[0]
    assert saved["referenceDigest"] == reference_style.catalog()[STYLE]["sourceDigest"]
    assert [s["id"] for s in saved["visualReview"]] == ["pasar","pasokan","sepakat"]


def test_repair_context_can_resume_a_checkpoint_with_only_the_saved_action():
    shot = {"id": "opening", "name": "Opening", "start": 0, "end": 90}
    state = {"errors": {}, "outline": [shot], "approved": {"opening": {"beat": {"action": "Reveal the logo."}}}}
    assert reference_repair.repair_context(state, "Finish the take.")["ready"] == [
        {**shot, "action": "Reveal the logo."}
    ]


@pytest.mark.parametrize("last_attempt_succeeds", [True, False])
def test_worker_keeps_ready_shots_through_three_different_instance_repairs(conn, monkeypatch, last_attempt_succeeds):
    from tests.test_brief_planner import run_brief

    def pending_records(problem):
        records = sample_records()
        beat = records[1]["scenes"][0]
        if problem == "rotation":
            beat["elements"].append({"id": "turn", "kind": "shape", "name": "Trading card", "x": .1, "y": .2,
                                     "width": .22, "height": .20, "color": "#118833",
                                     "keyframes": [[0, 0, 0, 1, 0, 1, 1], [100, 0, 0, 1, 16, 1, 1]]})
            beat["instances"] = [{"id": "card", "parts": ["turn"]},
                                 {"id": "cloth", "parts": [beat["elements"][0]["id"]]}]
            beat["instances"][0]["parts"].append(beat["elements"][1]["id"])
        elif problem == "missing":
            beat["instances"] = [{"id": "wrong-id", "fromScene": "somewhere"}]
        return records

    monkeypatch.setattr(reference_review, "render_samples", lambda doc, plan, assets, **options: ["sample"] * len(plan["scenes"]))
    initial = pending_records("rotation")
    repair = pending_records("missing")
    good = pending_records(None)
    for records in (repair, good):
        records[1]["scenes"] = records[1]["scenes"][:1]
    responses = [initial, [{"shots": [verdict("pasokan"), verdict("sepakat")]}], repair, repair,
                 good if last_attempt_succeeds else repair, [{"shots": [verdict("pasar")]}]]
    (doc, state), error, calls = run_brief(conn, monkeypatch, responses, request=REQUEST, output=OUTPUT)
    repairs = calls[2:5]
    assert len(repairs) == len(set(repairs)) == 3
    assert "translation-only" in repairs[0] and "existing instance ID" in repairs[1]
    for prompt in repairs:
        data = json.loads(prompt.split("Input: ")[-1])
        assert data["brief"] == BRIEF
        assert [shot["id"] for shot in data["repair"]["pending"]] == ["pasar"]
        assert [shot["id"] for shot in data["repair"]["ready"]] == ["pasokan", "sepakat"]
    saved = conn.execute("select request->'shotRepair' from hyperframe_layer_runs").fetchone()[0]
    assert saved["attempt"] == 3
    assert {g["id"] for g in doc["groups"]} >= {"scene-pasokan", "scene-sepakat"}
    if last_attempt_succeeds:
        assert error is None and state == "ready" and len(calls) == 6
        assert len(doc["groups"]) == 3
    else:
        assert error and state == "failed" and len(calls) == 5
        assert len(doc["groups"]) == 2
        resume_failed_shot(conn, doc, good, saved)


def resume_failed_shot(conn, doc, replacement, state):
    from psycopg.types.json import Jsonb
    from app.hyperframes import layer_generation
    from app.queue import claim_job

    old, revision, project, user = conn.execute("""select r.request,r.revision_id,r.project_id,p.user_id
        from hyperframe_layer_runs r join projects p on p.id=r.project_id""").fetchone()
    layer = next(item for item in doc["layers"] if item["groupId"] == "scene-pasokan")
    layer["name"] = "User's edit"
    conn.execute("update hyperframe_layer_scenes set document=%s where revision_id=%s", (Jsonb(doc), revision))
    new_run, = conn.execute("""insert into hyperframe_layer_runs(id,revision_id,project_id,ordinal,request)
        values (gen_random_uuid(),%s,%s,2,%s) returning id""",
        (revision, project, Jsonb({**old, "shotRepair": {**state, "attempt": 0}}))).fetchone()
    conn.execute("""insert into jobs(type,user_id,project_id,payload,max_attempts) values ('hyperframes_layers',%s,%s,%s,1)""",
                 (user, project, Jsonb({"revision_id": str(revision), "run_id": str(new_run)})))
    conn.commit()
    job = claim_job(conn, "repair-resume", ("hyperframes_layers",))
    calls = []

    def provider(_key, prompt):
        calls.append(prompt)
        return iter([{"shots": [verdict("pasar")]}] if len(calls) > 1 else replacement)

    layer_generation.generate_layers(conn, job, None, call=provider)
    assert len(calls) == 2 and "Continue the saved generation" in calls[0]
    assert [shot["id"] for shot in json.loads(calls[0].split("Input: ")[-1])["repair"]["pending"]] == ["pasar"]
    repaired, status = conn.execute("select document,state from hyperframe_layer_scenes").fetchone()
    assert status == "ready"
    assert [item for item in repaired["layers"] if item["groupId"] != "scene-pasar"] == doc["layers"]
    assert repaired["groups"][1:] == doc["groups"]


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


def test_reference_label_keeps_its_place_and_ink_on_the_painted_ribbon():
    intent, event = chart_only()
    beat = event["scenes"][0]
    beat["captions"] = False
    label = {"id": "price-label", "name": "Label harga", "kind": "text", "text": "Harga turun",
             "x": .19, "y": .87, "width": .62, "height": .055, "color": "#161626"}
    beat["elements"].extend([
        {"id": "ribbon", "name": "Pita kertas", "kind": "shape",
         "x": .17, "y": .85, "width": .66, "height": .10,
         "painting": [{"d": "M0 0H100V100H0Z", "color": "#f9dfaa", "surface": "paper"}]},
        label,
    ])
    run = {**REQUEST, "profile": {"id": "editorial-cutout", "version": 1}}
    plan = compile_brief_storyboard(event, intent, OUTPUT, [], FONTS, run, None)
    text = next(layer for layer in plan["scenes"][0]["slots"] if layer["kind"] == "text")
    assert {key: text[key] for key in ("x", "y", "width", "height", "color")} == {
        key: label[key] for key in ("x", "y", "width", "height", "color")
    }
    assert "backingColor" not in text["textFit"]


def test_swiss_wordmark_uses_the_grid_and_moving_ink_instead_of_tiny_accents(conn, monkeypatch):
    from tests.test_brief_planner import run_brief

    opening = {"type": "intent", "mode": "typography", "subjects": [{"id": "title", "evidence": "Klipmatic"}]}
    small_square = {"id": "square", "name": "Red square", "kind": "shape", "color": "#ff3b00",
                    "x": .46, "y": .32, "width": .045, "height": .025,
                    "keyframes": [[0, 0, 0, 1, 0, 1, 1], [100, .27, 0, 1, 0, 1, 1]]}
    small_rule = {**small_square, "id": "rule", "name": "Blue line", "color": "#2563eb", "x": .53,
                  "y": .45, "width": .26, "height": .008,
                  "keyframes": [[0, 0, 0, 1, 0, 1, 1], [100, -.32, 0, 1, 0, 1, 1]]}
    title = {"id": "name", "name": "Klipmatic", "text": "Klipmatic", "kind": "text", "subjectId": "title",
             "x": .07, "y": .69, "width": .6, "height": .1, "size": .045, "color": "#0d0d0d"}
    storyboard = {"type": "storyboard", "scenes": [{
        "id": "wordmark", "name": "Klipmatic", "subjects": ["title"], "weight": 1, "shot": "wide",
        "before": "Two small shapes", "action": "Move the shapes apart", "payoff": "Klipmatic appears",
        "titleRole": "primary", "captions": False, "elements": [small_square, small_rule, title],
    }]}
    request = {**REQUEST, "prompt": "Klipmatic", "profile": {"id": swiss_grid.STYLE_ID, "version": 1}}
    samples = []

    def render(document, plan, assets, *, timeout):
        samples.append(document)
        return ["frame strip"] * len(plan["scenes"])

    monkeypatch.setattr(reference_review, "render_samples", render)
    (doc, state), error, calls = run_brief(conn, monkeypatch, [[opening, storyboard, {"type": "done"}]],
                                         request=request, output=OUTPUT)
    assert error is None and state == "ready"
    assert calls == []
    assert doc["layers"] == samples[0]["layers"]
    assert len(doc["groups"]) >= 4 and doc["groups"][-1]["end"] == 450
    titles = [layer for layer in doc["layers"] if layer["kind"] == "text"]
    assert len(titles) == len(doc["groups"]) and all(layer["text"] == "Klipmatic" and layer["size"] >= .1 for layer in titles)
    plates = [[part["d"] for part in layer["painting"]] for layer in doc["layers"]
              if layer.get("painting") and any(part.get("window") for part in layer["painting"])]
    assert len({tuple(paths) for paths in plates}) >= 4


PHONE_BRIEF = "video promosi hp samsul galaksi a67"


def swiss_phone_detail():
    subject = {"id": "phone", "evidence": "hp samsul galaksi a67"}
    phone = {
        "id": "case", "name": "Bodi ponsel", "kind": "shape", "subjectId": "phone",
        "x": .28, "y": .28, "width": .44, "height": .48,
        "painting": [
            {"d": "M12 1H88Q99 1 99 12V88Q99 99 88 99H12Q1 99 1 88V12Q1 1 12 1Z", "color": "#131820"},
            {"d": "M15 5H85Q94 5 94 14V86Q94 95 85 95H15Q6 95 6 86V14Q6 5 15 5Z", "color": "#515672"},
            {"d": "M8 15H91V91H8ZM12 19V80H86V19Z", "color": "#9b9dc2"},
            {"d": "M30 28a13 10 0 1 0 26 0a13 10 0 1 0 -26 0Z", "color": "#161921"},
            {"d": "M30 57a13 10 0 1 0 26 0a13 10 0 1 0 -26 0Z", "color": "#161921"},
            {"d": "M35 28a8 6 0 1 0 16 0a8 6 0 1 0 -16 0Z", "color": "#7d96cf"},
        ],
        "keyframes": [[0, .19, -.04, .84, 14, 1, 1], [48, 0, 0, 1, 0, 1, 1], [100, 0, 0, 1, 0, 1, 1]],
    }
    beat = {"id": "detail", "name": "Ritme kamera", "subjects": ["phone"], "weight": 3,
            "before": "Lensa di luar grid", "action": "Kamera ponsel bergeser ke tengah",
            "payoff": "Cincin lensa sejajar", "shot": "detail", "camera": "locked", "elements": [phone]}
    return [{"type": "intent", "mode": "visual", "subjects": [subject]},
            {"type": "storyboard", "scenes": [beat]},
            {"type": "scene", "id": "detail", "headline": "Samsul Galaksi A67"}, {"type": "done"}]


@pytest.mark.parametrize("brief", [PHONE_BRIEF, PHONE_BRIEF + ". Tanpa teks."])
def test_swiss_finishing_keeps_phone_art_and_supports_a_missing_registration_plate(brief):
    records = swiss_phone_detail()
    request = {**REQUEST, "prompt": brief, "profile": {"id": swiss_grid.STYLE_ID, "version": 1}}
    plan, document = reference_review.candidate(records, request, EMPTY, [], FONTS, None)
    layers = document["layers"]
    product = next(layer for layer in layers if layer["id"] == "scene-detail-case")
    assert product["keyframes"] == records[1]["scenes"][0]["elements"][0]["keyframes"]
    assert len([layer for layer in layers if layer.get("painting")]) == 3
    if brief == PHONE_BRIEF:
        text, = [layer for layer in layers if layer["kind"] == "text"]
        assert text["text"] == "Samsul Galaksi A67" and text["size"] >= .085
    else:
        assert not any(layer["kind"] == "text" for layer in layers)
    if HAS_REVIEW_BROWSER:
        assert len(reference_review.render_samples(document, plan, [])) == 1


def test_swiss_phone_keeps_detailed_vector_paths_and_the_full_subject_motion():
    records = swiss_phone_detail()
    phone = records[1]["scenes"][0]["elements"][0]
    del phone["painting"]
    phone["drawing"] = [
        {"commands": [["M", .04, .03], ["L", .96, .03], ["L", .96, .97], ["L", .04, .97], ["Z"]],
         "stroke": 0, "color": "#22223b"},
        {"commands": [["M", .09, .07], ["L", .91, .07], ["L", .91, .93], ["L", .09, .93], ["Z"]],
         "stroke": 0, "color": "#595976"},
    ] + [
        {"commands": [["M", .14, .14 + i * .06], ["Q", .46, .14 + i * .06, .86, .17 + i * .06]],
         "stroke": .025, "color": "#171723" if i % 2 else "#abaac9"}
        for i in range(12)
    ]
    request = {**REQUEST, "prompt": PHONE_BRIEF, "profile": {"id": swiss_grid.STYLE_ID, "version": 1}}
    plan, scene = reference_review.candidate(records, request, EMPTY, [], FONTS, None)
    product = next(layer for layer in scene["layers"] if layer["id"] == "scene-detail-case")
    assert product["drawing"] == phone["drawing"]
    assert product["keyframes"] == phone["keyframes"]
    if HAS_REVIEW_BROWSER:
        assert len(reference_review.render_samples(scene, plan, [])) == 1


@pytest.mark.skipif(not HAS_REVIEW_BROWSER, reason="requires the built worker player and Chromium")
@pytest.mark.parametrize("style", [swiss_grid.STYLE_ID, "editorial-cutout", "doorless-bento-keynote",
                                   "doorless-local-vs-cloud-stack"])
def test_painter_rejects_a_still_poster_with_only_a_moving_accent(style):
    request = {**REQUEST, "prompt": "Klipmatic", "profile": {"id": swiss_grid.STYLE_ID, "version": 1}}
    plan, scene = reference_review.candidate(swiss_grid.literal_records(request["prompt"], OUTPUT), request,
                                             EMPTY, [], FONTS, None)
    first = plan["scenes"][0]
    group = first["group"]
    group["styleId"] = style
    for layer in scene["layers"]:
        if layer["groupId"] != group["id"]:
            continue
        layer.pop("keyframes", None)
        for part in layer.get("painting", []):
            part.pop("shift", None)
            part.pop("swing", None)
    plate = next(layer for layer in scene["layers"] if layer["id"] == group["id"] + "-ink-plate")
    accent = {k: v for k, v in plate.items() if k != "painting"}
    accent.update(id="tiny-accent", color="#ff3b00", x=.5, y=.81, width=.02, height=.015,
                  keyframes=[[0, 0, 0, 1, 0, 1, 1], [100, .3, 0, 1, 0, 1, 1]], easing="linear")
    scene["layers"].append(accent)
    with pytest.raises(VisualDirectionError, match="needs visible subject motion"):
        reference_review.render_samples(scene, {**plan, "scenes": [first]}, [])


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


@pytest.mark.skipif(not HAS_REVIEW_BROWSER, reason="requires the built worker player and Chromium")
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
    partial = {**plan, "partialReview": True}
    strips = reference_review.render_samples(doc, partial, [])
    assert strips[0] is None and all(strips[1:])
    assert set(partial["renderErrors"]) == {"pasar"}
    assert set(partial["movingFramePairs"]) == {"pasokan", "sepakat"}
