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
from app.hyperframes import draft_shots, reference_review, reference_style, swiss_grid
from app.hyperframes.action_direction import VisualDirectionError
from app.hyperframes.brief_planner import brief_intent, brief_outline, compile_brief_storyboard, compile_draft_shots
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
    compiled = compile_draft_shots(outline, {shot["id"]: shot for shot in raw}, intent, EMPTY, [], FONTS, REQUEST, None, errors)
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


ENGINE_OUTPUT = {"width": 1080, "height": 1920, "duration": 30, "fps": 30}
ENGINE_PROMPT = "cara mesin motor bekerja"
ENGINE_REQUEST = {
    **REQUEST, "prompt": ENGINE_PROMPT, "motionStyleId": "animation-diagram",
    "profile": {"id": "animation-diagram", "version": 1},
    "referenceDigest": reference_style.catalog()["animation-diagram"]["sourceDigest"],
}


def engine_records():
    part = {"id": "piston", "name": "Piston", "kind": "shape", "x": .32, "y": .25, "width": .34,
            "height": .38, "shape": "rectangle", "color": "#c27c27"}
    scenes = [
        {"id": key, "name": name, "weight": 3, "shot": "detail", "subjects": ["engine"],
         "before": "Piston berada di silinder.", "action": "Piston mendorong poros.",
         "payoff": "Poros memutar roda.", "captions": False, "elements": [dict(part)]}
        for key, name in (("overview", "Susunan mesin"), ("combust", "Pembakaran"), ("cycle", "Siklus"))
    ]
    return [{"type": "intent", "mode": "visual", "subjects": [{"id": "engine", "evidence": "mesin motor"}]},
            {"type": "storyboard", "scenes": scenes}]


def test_still_diagram_opens_in_the_editor_after_one_response(conn, monkeypatch):
    from tests.test_brief_planner import run_brief

    (doc, state), error, calls = run_brief(conn, monkeypatch, [engine_records()], request=ENGINE_REQUEST, output=ENGINE_OUTPUT)
    assert error is None and state == "ready"
    assert len(calls) == 1
    assert [group["id"] for group in doc["groups"]] == ["scene-overview", "scene-combust", "scene-cycle"]
    assert doc["groups"][0]["start"] == 0 and doc["groups"][-1]["end"] == 900
    assert sum(layer["kind"] == "shape" for layer in doc["layers"]) == 3


def test_optional_missing_caption_does_not_discard_renderable_art(conn, monkeypatch):
    from tests.test_brief_planner import run_brief

    records = engine_records()
    records[1]["scenes"][0]["captions"] = True
    (doc, state), error, calls = run_brief(conn, monkeypatch, [records], request=ENGINE_REQUEST, output=ENGINE_OUTPUT)
    assert error is None and state == "ready"
    assert len(calls) == 1
    assert any(layer["id"] == "scene-overview-piston" for layer in doc["layers"])
    assert all(layer["id"] != "scene-overview-title" for layer in doc["layers"])


def test_malformed_font_in_one_shot_does_not_discard_its_neighbors(conn, monkeypatch):
    from tests.test_brief_planner import run_brief

    records = engine_records()
    records[1]["scenes"][-1]["elements"][0]["font"] = []
    (doc, state), error, calls = run_brief(conn, monkeypatch, [records], request=ENGINE_REQUEST, output=ENGINE_OUTPUT)
    assert error is None and state == "ready" and len(calls) == 1
    assert [group["id"] for group in doc["groups"]] == ["scene-overview", "scene-combust", "scene-cycle"]


def test_invalid_mechanism_in_one_shot_does_not_discard_its_neighbors(conn, monkeypatch):
    from tests.test_brief_planner import run_brief

    records = engine_records()
    records[1]["scenes"][-1].update(subjects=[], elements=[], mechanism={"type": "gears"})
    (doc, state), error, calls = run_brief(conn, monkeypatch, [records], request=ENGINE_REQUEST, output=ENGINE_OUTPUT)
    assert error.code == "DRAFT_VALIDATION_FAILED" and state == "failed" and len(calls) == 1
    assert [group["id"] for group in doc["groups"]] == ["scene-overview", "scene-combust"]


def test_unused_painting_field_does_not_prevent_rendering_a_label(conn, monkeypatch):
    from tests.test_brief_planner import run_brief

    records = engine_records()
    records[1]["scenes"][-1]["elements"][0].update(kind="text", text="Piston", painting=None)
    (doc, state), error, calls = run_brief(conn, monkeypatch, [records], request=ENGINE_REQUEST, output=ENGINE_OUTPUT)
    assert error is None and state == "ready" and len(calls) == 1
    assert any(layer["id"] == "scene-cycle-piston" and layer["kind"] == "text" for layer in doc["layers"])


def test_draft_fallback_salvages_bad_motion_and_retry_only_fills_failed_shot(conn, monkeypatch):
    from tests.test_brief_planner import run_brief

    initial = engine_records()
    overview, combust, cycle = initial[1]["scenes"]
    combust["elements"][0]["keyframes"] = [[200, 0, 0, 1, 0, 1, 1]]
    cycle["elements"][0].update(kind="image", assetId="unavailable")
    (doc, state), error, calls = run_brief(conn, monkeypatch, [initial], request=ENGINE_REQUEST, output=ENGINE_OUTPUT)
    assert error.code == "DRAFT_VALIDATION_FAILED" and state == "failed"
    assert len(calls) == 1
    assert [group["id"] for group in doc["groups"]] == ["scene-overview", "scene-combust"]
    assert next(layer for layer in doc["layers"] if layer["id"] == "scene-combust-piston").get("keyframes") is None
    saved = conn.execute("select request->'shotRepair' from hyperframe_layer_runs").fetchone()[0]
    assert set(saved["approved"]) == {"overview", "combust"}
    assert set(saved["errors"]) == {"cycle"}
    fresh = engine_records()[1]
    retry_shot = fresh["scenes"][-1]
    resume_diagram_shot(conn, doc, saved, {**fresh, "scenes": [overview, retry_shot]})


def resume_diagram_shot(conn, doc, saved, storyboard):
    from psycopg.types.json import Jsonb
    from app.hyperframes import layer_generation
    from app.queue import claim_job

    old, revision, project, user = conn.execute("""select r.request,r.revision_id,r.project_id,p.user_id
        from hyperframe_layer_runs r join projects p on p.id=r.project_id""").fetchone()
    doc["layers"][1]["name"] = "User edit"
    conn.execute("update hyperframe_layer_scenes set document=%s where revision_id=%s", (Jsonb(doc), revision))
    run, = conn.execute("""insert into hyperframe_layer_runs(id,revision_id,project_id,ordinal,request)
        values (gen_random_uuid(),%s,%s,2,%s) returning id""",
        (revision, project, Jsonb({**old, "shotRepair": {**saved, "attempt": 0}}))).fetchone()
    conn.execute("""insert into jobs(type,user_id,project_id,payload,max_attempts)
        values ('hyperframes_layers',%s,%s,%s,1)""",
        (user, project, Jsonb({"revision_id": str(revision), "run_id": str(run)})))
    conn.commit()
    job = claim_job(conn, "draft-retry", ("hyperframes_layers",))
    prompts = []

    def provider(_key, prompt):
        prompts.append(prompt)
        return [storyboard]

    layer_generation.generate_layers(conn, job, None, call=provider)
    assert len(prompts) == 1
    pending, = json.loads(prompts[0].split("Input: ")[-1])["repair"]["pending"]
    assert pending["id"] == "cycle"
    repaired, status = conn.execute("select document,state from hyperframe_layer_scenes").fetchone()
    assert status == "ready"
    assert repaired["layers"][:len(doc["layers"])] == doc["layers"]
    assert [g["id"] for g in repaired["groups"]] == ["scene-overview", "scene-combust", "scene-cycle"]
    assert (repaired["groups"][-1]["start"], repaired["groups"][-1]["end"]) == (pending["start"], pending["end"])


def test_repair_context_can_resume_a_checkpoint_with_only_the_saved_action():
    shot = {"id": "opening", "name": "Opening", "start": 0, "end": 90}
    state = {"errors": {}, "outline": [shot], "approved": {"opening": {"beat": {"action": "Reveal the logo."}}}}
    assert draft_shots.repair_context(state, "Finish the take.")["ready"] == [
        {**shot, "action": "Reveal the logo."}
    ]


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
    monkeypatch.setattr(reference_review, "render_samples", lambda *_: pytest.fail("Draft publication called visual review"))
    (doc, state), error, calls = run_brief(conn, monkeypatch, [[opening, storyboard, {"type": "done"}]],
                                         request=request, output=OUTPUT)
    assert error is None and state == "ready"
    assert calls == []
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
    (doc, state), error, calls = run_brief(conn, monkeypatch, [sample_records()], request=REQUEST, output=OUTPUT)
    assert error is None and state == "ready" and len(calls) == 1
    repair = conn.execute("select request->'shotRepair' from hyperframe_layer_runs").fetchone()[0]
    plan = {
        "scenes": [repair["approved"][shot["id"]]["beat"] for shot in repair["outline"]],
        "intentMode": repair["intent"]["mode"],
    }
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
