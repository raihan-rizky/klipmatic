import json
from copy import deepcopy

import pytest
from psycopg.types.json import Jsonb

from app.errors import JobError
from app.hyperframes import layer_generation
from app.hyperframes.brief_planner import brief_intent, brief_prompt, compile_brief_storyboard
from app.hyperframes.brief_profiles import profile_for, profiles
from app.hyperframes.fonts import font_manifest
from app.queue import claim_job, fail_job


OUTPUT = {"width": 1080, "height": 1920, "duration": 10, "fps": 30}
BRIEF = "Dua sisi resleting merapat saat penggeser naik."
PROFILE = {"id": "animation-diagram", "version": 1}
REQUEST = {
    "mode": "scene", "prompt": BRIEF, "guided": True, "actionDirection": True,
    "slots": [], "motionStyleId": "animation-diagram", "briefPlanner": 1, "profile": PROFILE,
}


def test_brief_prompt_does_not_seed_a_previous_timeline_or_sample():
    prompt = layer_generation.prompt_for(REQUEST, {"output": OUTPUT, "layers": []}, {}, None,
                                         {"layers": [{"name": "OLD_SCENE_MARKER"}]}, {}, [], ["Inter"])
    assert "OLD_SCENE_MARKER" not in prompt
    assert "Ball rolls across the table" not in prompt
    assert "key the kettle still to pour" not in prompt
    assert BRIEF in prompt
    assert '"type":"intent"' in prompt
    assert "Give each visual scene a changing subject track" in prompt


@pytest.mark.parametrize("style, medium", [
    ("auto", "Allowed element kinds: shape and text only"),
    ("doorless-swiss-kinetic", "Swiss print poster"),
    ("doorless-bento-keynote", "real WebGL model"),
])
def test_promo_refinement_uses_the_original_brief_and_selected_medium(style, medium):
    brief = "Make a video promotion for my YouTube channel Klipmatic."
    output = {**OUTPUT, "duration": 15}
    request = {"mode": "scene", "prompt": brief, "profile": {"id": style, "version": 1},
               "briefPlanner": 1, "guided": True, "soundEffects": True}
    if style != "auto":
        request["referenceArt"] = 1
    prompt = layer_generation.prompt_for(request, {"output": output, "layers": []}, {}, None, None, {}, [], ["Inter"])
    instructions, payload = prompt.rsplit("\nInput: ", 1)
    data = json.loads(payload)
    assert data["brief"] == brief and data["output"] == output
    assert medium in instructions
    assert "open on a composed first frame" in instructions
    assert "carry the motion or visual motif across the cut" in instructions
    assert "hold the closing invitation long enough to read" in instructions
    assert "do not invent a channel niche" in instructions.lower()
    style_source = "from styleRules" if style == "auto" else "from the selected film"
    assert style_source in instructions
    assert "sync sound cues to visible events" in instructions and "Sound data:" in instructions


def test_refinement_respects_a_timed_brief_and_output_settings():
    brief = '0–3 detik judul “Klipmatic”. 3–8 detik tampilkan logo. 8–15 detik judul “Subscribe”.'
    output = {**OUTPUT, "width": 1920, "height": 1080, "duration": 15}
    request = {**REQUEST, "prompt": brief, "soundEffects": False}
    prompt = layer_generation.prompt_for(request, {"output": output, "layers": []}, {}, None, None, {},
                                         ["channel-logo"], ["Inter"])
    instructions, payload = prompt.rsplit("\nInput: ", 1)
    data = json.loads(payload)
    assert data["brief"] == brief and data["output"] == output
    assert data["availableImageIds"] == ["channel-logo"]
    assert data["sceneFrameDurations"] == [90, 150, 210]
    assert "explicit order" in instructions and "exact wording" in instructions
    assert "Sound data:" not in instructions and "omit sound records" in instructions
    assert "bottom 20%" not in instructions
    portrait = layer_generation.prompt_for(request, {"output": {**OUTPUT, "duration": 15}, "layers": []},
                                            {}, None, None, {}, ["channel-logo"], ["Inter"])
    assert "bottom 20%" in portrait


def test_refinement_can_be_disabled_without_changing_the_style_or_generation_contract():
    request = {**REQUEST, "prompt": 'Promote “Klipmatic”.', "referenceArt": 1, "soundEffects": True,
               "profile": {"id": "doorless-bento-keynote", "version": 1}}

    def prompt(**options):
        run = {**request, **options}
        return brief_prompt(run, OUTPUT, None, ["owned-logo"], ["Inter"], "estimate", layer_generation.sound_prompt(run))

    default = prompt()
    enabled, data = default.rsplit("\nInput: ", 1)
    disabled, same_data = prompt(refinePrompts=False).rsplit("\nInput: ", 1)
    assert default == prompt(refinePrompts=True)
    for creative in ("composed first frame", "carry the motion or visual motif", "Give a camera move a reason",
                     "Match the selected style's rhythm and sound texture", "Motion Graphics Skill Pack"):
        assert creative in enabled and creative not in disabled
    for required in ('"type":"intent"', '"type":"storyboard"', '"type":"sounds"', "real WebGL model", "exact wording"):
        assert required in disabled
    assert data == same_data


def test_caption_resume_does_not_plan_new_shots():
    request = {**REQUEST, "storyboardPlan": {"scenes": [
        {"id": "close", "name": "Celah merapat", "action": "Penggeser naik", "hasCaption": True, "maxReadingUnits": 5},
    ]}, "resumeSceneIds": ["close"]}
    prompt = layer_generation.prompt_for(request, {"output": OUTPUT, "layers": []}, {}, None, None, {}, [], ["Inter"])
    instructions, payload = prompt.rsplit("\nInput: ", 1)
    assert [scene["id"] for scene in json.loads(payload)["remainingScenes"]] == ["close"]
    assert "Resume caption records" in instructions
    assert "carry the motion or visual motif across the cut" not in instructions


def test_sound_enabled_repair_limits_new_cues_to_pending_shots():
    request = {**REQUEST, "soundEffects": True}
    pending = {"id": "close", "start": 90, "end": 300}
    ready = {"id": "opening", "start": 0, "end": 90}
    repair = {"direction": "Finish the take.", "pending": [pending], "ready": [ready]}
    prompt = brief_prompt(request, OUTPUT, None, [], ["Inter"], "", layer_generation.sound_prompt(request), repair=repair)
    instructions, payload = prompt.rsplit("\nInput: ", 1)
    assert json.loads(payload)["repair"]["pending"] == [pending]
    assert "Include sound cues only for the shots listed in repair.pending" in instructions
    assert "Return only the listed replacement shots and their caption records" not in instructions


def zipper_records():
    def obj(key, name, subject, x, y, width, height, move, color):
        return {"id": key, "kind": "shape", "name": name, "subjectId": subject, "shape": "rectangle",
                "x": x, "y": y, "width": width, "height": height, "color": color,
                "keyframes": [[0, 0, 0, 1, 0, 1, 1], [18, *move, 1, 0, 1, 1],
                              [100, *move, 1, 0, 1, 1]]}
    return [
        {"type": "intent", "mode": "visual", "action": "merapat saat penggeser naik",
         "subjects": [{"id": "zip", "evidence": "resleting"}, {"id": "slider", "evidence": "penggeser"}]},
        {"type": "storyboard", "scenes": [{
            "id": "close", "name": "Celah merapat", "subjects": ["zip", "slider"], "weight": 4,
            "shot": "detail", "before": "Dua sisi terbuka", "action": "Penggeser naik", "payoff": "Celah tertutup",
            "elements": [
                obj("left", "Gigi kiri", "zip", .10, .12, .18, .76, [.14, 0], "#234455"),
                obj("right", "Gigi kanan", "zip", .67, .12, .18, .76, [-.12, 0], "#234455"),
                obj("pull", "Penggeser", "slider", .42, .70, .20, .20, [0, -.45], "#a42e24"),
            ],
        }]},
        {"type": "scene", "id": "close", "headline": "Tarik penggeser"},
        {"type": "done"},
    ]


@pytest.mark.parametrize("style", ["animation-diagram", "editorial-cutout", "doorless-before-after-ux-slider"])
def test_source_style_reaches_prompt_and_editable_scene_defaults(style):
    reference = {"id": style, "version": 1}
    profile = profile_for(reference)
    request = {**REQUEST, "profile": reference}
    families = [item["family"] for item in font_manifest()]
    prompt = layer_generation.prompt_for(request, {"output": OUTPUT, "layers": []}, {}, None, None, {}, [], families)
    rules = json.loads(prompt.split("Input: ")[-1])["styleRules"]
    assert rules["palette"] == profile["palette"] and rules["direction"] == profile["direction"]
    assert "sourceFile" not in rules and "description" not in rules
    intent, board, *_ = zipper_records()
    def compile(starter=None):
        result = compile_brief_storyboard(board, brief_intent(intent, BRIEF), OUTPUT, [], families, request, starter)
        return result["scenes"][0]["slots"]
    layers = compile()
    assert layers[0]["color"].lower() == profile["background"].lower()
    assert layers[-1]["font"] == rules["display"] == profile["display"]
    board["scenes"][0]["palette"] = {"background": "#e2d2c2"}
    layers = compile({"display": "Inter", "palette": ["#d1c1b1"]})
    assert layers[0]["color"] == "#e2d2c2" and layers[-1]["font"] == "Inter"


@pytest.mark.parametrize("quoted", ['"Panggung Utama"', '“Panggung\nUtama”', '‘Panggung Utama’', "'Today's Stage'"])
def test_title_quote_survives_caption_fill(quoted):
    from app.hyperframes.storyboard import compile_storyboard_scene
    opening, board, caption, _ = zipper_records()
    brief = BRIEF + " Detik 0-10 judul " + quoted
    literal = quoted[1:-1]
    board["scenes"][0].update(titleRole="primary", titleQuote=literal)
    plan = compile_brief_storyboard(board, brief_intent(opening, brief), OUTPUT, [], ["Inter"], {**REQUEST, "prompt": brief}, None)
    title = compile_storyboard_scene(plan["scenes"][0], {**caption, "shortHeadline": "Singkat"})[-1]
    assert title["text"] == literal and title["textFit"]["verbatim"]
    assert "alternate" not in title["textFit"]


@pytest.mark.parametrize("width,height", [(1080, 1920), (1920, 1080), (1080, 1080)])
def test_role_title_clears_moving_subject(width, height):
    opening, board, _, _ = zipper_records()
    board["scenes"][0]["titleRole"] = "primary"
    output = {**OUTPUT, "width": width, "height": height}
    plan = compile_brief_storyboard(board, brief_intent(opening, BRIEF), output, [], ["Inter"], REQUEST, None)
    title = plan["scenes"][0]["slots"][-1]
    assert title["size"] == .15 and title["width"] == .70
    assert title["start"] == 0 and title["y"] > .5
    assert title["x"] + title["width"] / 2 == pytest.approx(.5)
    assert title["y"] + title["height"] <= 1
    for part in plan["scenes"][0]["slots"][1:-1]:
        for key in part["keyframes"]:
            bottom = part["y"] + key[2] + part["height"]
            assert title["y"] > .5 + (bottom - .5) * 1.08


def test_resumed_brief_accepts_a_legacy_saved_caption_slot():
    from app.hyperframes.storyboard import compile_storyboard_scene
    slot = {"id": "scene-old-title", "kind": "text", "x": .07, "y": .67, "width": .82, "height": .07,
            "start": 20, "end": 150, "size": .059, "text": "", "groupId": "scene-old"}
    saved = {"id": "old", "group": {"id": "scene-old"}, "slots": [slot], "maxReadingUnits": 10, "hasBody": False}
    layers = compile_storyboard_scene(saved, {"id": "old", "headline": "Saved headline"})
    assert layers == [{**slot, "text": "Saved headline", "textFit": {"minSize": .058, "maxReadingUnits": 2,
                                                                    "verbatim": False, "verticalAlign": "center"}}]
    assert saved["slots"][0]["text"] == ""


def test_shared_seconds_unit_for_complete_schedule():
    from app.hyperframes.brief_planner import requested_durations
    output = {**OUTPUT, "duration": 15}
    assert requested_durations("Judul 0–3 detik, lokasi 3–8, tanggal 8–15", output) == [90, 150, 210]
    assert requested_durations("Usia 0–3, 3–8 dan 8–15 tahun", output) == []
    assert requested_durations("0–3 detik, usia 3–8 dan 8–15 tahun", output) == []
    assert requested_durations("0–" + "9" * 450 + " detik", output) == []


def test_no_text_applies_only_to_the_requested_time_clause():
    from app.hyperframes.brief_planner import direct_titles, scene_schedule
    brief = '0–4 detik tanpa teks. 4–10 detik judul “No text here”, teks statis.'
    event = {"scenes": [{"elements": [{"kind": "text"}]}, {"elements": []}]}
    first, second = direct_titles(event, brief, scene_schedule(brief, OUTPUT))["scenes"]
    assert first["elements"] == [] and not first["captions"]
    assert second.get("captions", True) and second["titleQuote"] == "No text here"
    assert "subtitleAnimation" not in first and second["subtitleAnimation"] == "none"
    event["scenes"][0]["titleQuote"] = "No text here"
    with pytest.raises(JobError, match="matching shot"):
        direct_titles(event, brief, scene_schedule(brief, OUTPUT))


@pytest.mark.parametrize("opening", [{"captions": False}, {"elements": [{"kind": "text"}]}])
def test_untimed_opening_without_text_allows_a_quoted_closing_title(opening):
    from app.hyperframes.brief_planner import direct_titles
    first, last = direct_titles({"scenes": [opening, {"titleQuote": "30%", "titleRole": "primary"}]},
                                'Adegan awal tanpa teks. Akhiri dengan judul “30%”.', [])["scenes"]
    assert first.get("captions") is False and not first.get("elements")
    assert last.get("captions", True) and last["titleQuote"] == "30%"


@pytest.mark.parametrize("opening", ["Judul “Garis Awal” pada 0–4 detik", "0–4 detik judul “Garis Awal”"])
def test_quoted_title_before_its_time_range_stays_in_that_shot(opening):
    from app.hyperframes.brief_planner import direct_titles, scene_schedule
    brief = opening + '; judul “Garis Akhir” pada 4–10 detik.'
    schedule = scene_schedule(brief, OUTPUT)
    event = {"scenes": [{"titleRole": "primary", "titleQuote": s} for s in ("Garis Awal", "Garis Akhir")]}
    assert direct_titles(event, brief, schedule) == event
    bound = direct_titles({"scenes": [{}, {}]}, brief, schedule)
    assert [scene.get("titleQuote") for scene in bound["scenes"]] == ["Garis Awal", "Garis Akhir"]


@pytest.mark.parametrize("captions", [False, True])
def test_typography_role_binds_to_one_editable_title(captions):
    from app.hyperframes.storyboard import compile_storyboard_scene
    brief = 'Tipografi dengan judul “Buka Panggung”. Teks statis.'
    intent = {"mode": "typography", "subjects": [{"id": "copy", "evidence": "Buka Panggung"}]}
    _, board, _, _ = zipper_records()
    scene = board["scenes"][0]
    scene.update(subjects=["copy"], titleRole="primary", titleQuote="Buka Panggung", captions=captions, elements=[{
        "id": "sign", "name": "Judul", "subjectId": "copy", "kind": "text", "text": "Alternate wording",
        "x": .1, "y": .25, "width": .8, "height": .3, "color": "#242424"}])
    if captions:
        scene["elements"][0]["keyframes"] = [[0, 0, .04, 1, 0, .2, 1], [100, 0, 0, 1, 0, 1, 1]]
    beat = compile_brief_storyboard(board, brief_intent(intent, brief), OUTPUT, [], ["Inter"], {**REQUEST, "prompt": brief}, None)["scenes"][0]
    layers = compile_storyboard_scene(beat, {"headline": "Different"})
    only, = [layer for layer in layers if layer["kind"] == "text"]
    assert only["text"] == "Buka Panggung" and only["textFit"]["preserveWhole"]
    assert only["size"] == .15 and only["subtitleAnimation"] == "none" and "keyframes" not in only
    assert only["start"] == beat["group"]["start"]


def test_handwashing_subject_repetitions_still_compile_editable_hand_layers():
    brief = "video cara mencuci tangan dengan benar"
    opening, board, *_ = zipper_records()
    opening.update(action="mencuci tangan", subjects=[
        {"id": "hands", "evidence": "tangan"}, {"id": "hands", "evidence": "Tangan"},
        {"id": "left_hand", "evidence": "tangan"}, {"id": "unused_alias", "evidence": "tangan"},
    ])
    shot = board["scenes"][0]
    shot.update(subjects=["hands"], action="Kedua tangan bergerak", elements=shot["elements"][:2])
    for part, ref, name in zip(shot["elements"], ["left_hand", "hands"], ["Tangan kiri", "Tangan kanan"]):
        part.update(subjectId=ref, name=name)
    plan = compile_brief_storyboard(board, brief_intent(opening, brief), {**OUTPUT, "duration": 15},
                                    [], ["Inter"], {**REQUEST, "prompt": brief}, None)
    assert [slot["name"] for slot in plan["scenes"][0]["slots"]] == ["Background", "Tangan kiri", "Tangan kanan", "Caption"]


@pytest.mark.parametrize("second,reason", [("sabun", "without support"), ("benar", "different source phrases")])
def test_repeated_subject_id_still_requires_consistent_grounded_evidence(second, reason):
    from app.hyperframes.action_direction import VisualDirectionError
    event = {"mode": "visual", "subjects": [{"id": "hands", "evidence": phrase} for phrase in ("tangan", second)]}
    with pytest.raises(VisualDirectionError, match=reason):
        brief_intent(event, "video cara mencuci tangan dengan benar")


def test_explicit_scene_times_override_opening_cap_and_weighted_rhythm():
    opening, board, *_ = zipper_records()
    board["scenes"] = [{**board["scenes"][0], "id": f"beat-{i}", "weight": w}
                       for i, w in enumerate([1, 12, 4])]
    prompt = BRIEF + " Detik 0-5, buka. Detik 5-10, tarik. Detik 10-15, tahan. Transisi halus."
    scene = compile_brief_storyboard(board, brief_intent(opening, prompt), {**OUTPUT, "duration": 15},
                                     [], ["Inter"], {**REQUEST, "prompt": prompt}, None)
    assert [(s["group"]["start"], s["group"]["end"], s["slots"][-1]["start"]) for s in scene["scenes"]] == [
        (0, 150, 0), (150, 300, 150), (300, 450, 300)]
    assert [cut["style"] for cut in scene["transitions"]] == ["fade-through-color"] * 2


def test_repeated_subject_list_across_shots_requires_actual_artwork_somewhere():
    from app.hyperframes.brief_planner import scene_inputs
    opening, board, *_ = zipper_records()
    intent = brief_intent(opening, BRIEF)
    first = board["scenes"][0]
    second = {**first, "id": "pull", "elements": first["elements"][2:]}
    first["elements"] = first["elements"][:2]
    first["action"] = "Dua sisi resleting merapat"
    board["scenes"].append(second)
    output = {**OUTPUT, "duration": 15}
    profile = profile_for(PROFILE)
    beats = scene_inputs(board, intent, set(), {"Inter"}, output, profile, None)
    assert [beat["subjects"] for beat in beats] == [["zip"], ["slider"]]
    board["scenes"].pop()
    from app.hyperframes.action_direction import VisualDirectionError
    with pytest.raises(VisualDirectionError, match="missing visual action"):
        scene_inputs(board, intent, set(), {"Inter"}, output, profile, None)


@pytest.mark.parametrize("width,height", [(1080, 1920), (1920, 1080), (1080, 1080)])
def test_each_catalog_profile_compiles_a_native_timeline(width, height):
    references = [(key, version) for (key, version), profile in profiles().items() if profile.get("sourceId")]
    assert len(references) == 132
    assert len({profiles()[ref]["direction"] for ref in references}) == len(references)
    output = {**OUTPUT, "width": width, "height": height}
    for key, version in references:
        opening, storyboard, _, _ = zipper_records()
        request = {**REQUEST, "profile": {"id": key, "version": version}}
        plan = compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), output, [], ["Inter"], request, None)
        beat = plan["scenes"][0]
        assert beat["group"]["styleId"] == key
        assert beat["group"]["presentation"] == "separate"
        assert beat["group"]["end"] == output["duration"] * output["fps"]
        assert [layer["name"] for layer in beat["slots"]] == ["Background", "Gigi kiri", "Gigi kanan", "Penggeser", "Caption"]
        assert 0 < beat["slots"][-1]["start"] < output["fps"]


def run_brief(conn, monkeypatch, responses, request=REQUEST, *, output=OUTPUT):
    user = conn.execute("insert into auth.users(email) values ('brief-planner@example.test') returning id").fetchone()[0]
    conn.execute("insert into profiles(user_id) values (%s)", (user,))
    project = conn.execute("""insert into projects(user_id,kind,title)
        values (%s,'hyperframes','Brief fixture') returning id""", (user,)).fetchone()[0]
    conn.execute("insert into hyperframe_projects(project_id) values (%s)", (project,))
    revision = conn.execute("""insert into hyperframe_revisions(project_id,number,input)
        values (%s,1,'{}') returning id""", (project,)).fetchone()[0]
    conn.execute("""insert into hyperframe_layer_scenes(revision_id,project_id,document,state)
        values (%s,%s,%s,'pending')""", (revision, project, Jsonb({"version": 1, "output": output, "layers": [], "groups": []})))
    run = conn.execute("""insert into hyperframe_layer_runs(id,revision_id,project_id,ordinal,request)
        values (gen_random_uuid(),%s,%s,1,%s) returning id""", (revision, project, Jsonb(request))).fetchone()[0]
    conn.execute("""insert into jobs(type,user_id,project_id,payload,max_attempts)
        values ('hyperframes_layers',%s,%s,%s,1)""",
        (user, project, Jsonb({"revision_id": str(revision), "run_id": str(run)})))
    conn.commit()
    job = claim_job(conn, "brief-fixture", ("hyperframes_layers",))
    monkeypatch.setattr(layer_generation, "hyperframe_provider", lambda: object())
    calls = []
    def provider(_key, prompt):
        calls.append(prompt)
        return iter(deepcopy(responses[min(len(calls) - 1, len(responses) - 1)]))

    failure = None
    try:
        layer_generation.generate_layers(conn, job, None, call=provider)
    except JobError as error:
        failure = error
        conn.rollback()
        fail_job(conn, job.id, error.code, str(error), terminal=True)
    result = conn.execute("select document,state from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()
    return result, failure, calls


@pytest.mark.parametrize("cues", [None, [], [{"soundId": "invalid", "sceneId": "close", "at": 5}]])
def test_sound_enabled_brief_always_gets_editable_cues_even_without_captions(conn, monkeypatch, cues):
    opening, storyboard, _, end = zipper_records()
    storyboard["scenes"][0]["captions"] = False
    records = [opening, storyboard]
    if cues is not None:
        records.append({"type": "sounds", "cues": cues})
    records.append(end)
    (document, state), error, _ = run_brief(conn, monkeypatch, [records], {**REQUEST, "soundEffects": True})
    assert error is None and state == "ready"
    sounds = [layer for layer in document["layers"] if layer["kind"] == "sound"]
    assert 1 <= len(sounds) <= 3
    assert all(0 <= s["start"] < s["end"] <= 300 and s["groupId"] == "scene-close" for s in sounds)
    assert sounds[0]["soundId"] == "builtin:sfx:whoosh"
    stored = conn.execute("select request from hyperframe_layer_runs").fetchone()[0]
    assert [item["layer"]["id"] for item in stored["soundPlan"]] == stored["publishedSoundIds"]


def test_disabled_brief_ignores_generated_sounds(conn, monkeypatch):
    records = zipper_records()
    records.insert(2, {"type": "sounds", "cues": [{"soundId": "builtin:sfx:pop", "sceneId": "close", "at": 25}]})
    (document, state), error, _ = run_brief(conn, monkeypatch, [records], {**REQUEST, "soundEffects": False})
    assert error is None and state == "ready"
    assert not any(layer["kind"] == "sound" for layer in document["layers"])


def test_requested_soft_pop_keeps_the_mechanical_contacts_and_stop(conn, monkeypatch):
    opening, board, caption, done = zipper_records()
    opening["coupling"] = "interlock"
    board["scenes"][0].update(elements=[], mechanism={"type": "interlock", "driver": "slider", "follower": "zip"})
    request = {**REQUEST, "prompt": BRIEF + " Tambahkan pop lembut.", "soundEffects": True}
    records = [opening, board, {"type": "sounds", "cues": []}, caption, done]
    (doc, state), error, _ = run_brief(conn, monkeypatch, [records], request)
    assert error is None and state == "ready"
    sounds = sorted((item for item in doc["layers"] if item["kind"] == "sound"), key=lambda item: item["start"])
    assert sounds[0]["soundId"] == "builtin:sfx:pop" and sounds[0]["volume"] == .30
    assert any(item["soundId"] == "builtin:sfx:tooth-lock" for item in sounds)
    assert sounds[-1]["soundId"] == "builtin:sfx:axle-stop" and sounds[-1]["start"] == 270


def test_brief_worker_checkpoints_individual_layers(conn, monkeypatch):
    monkeypatch.delenv("HYPERFRAMES_LAYER_SCENE_EFFORT", raising=False)
    (document, state), error, calls = run_brief(conn, monkeypatch, [zipper_records()])
    assert error is None
    assert state == "ready"
    assert len(calls) == 1
    assert conn.execute("select reasoning_effort from hyperframe_layer_run_attempts").fetchone() == ("medium",)
    assert document["groups"][0]["presentation"] == "separate"
    assert [(l["name"], l["kind"]) for l in document["layers"]] == [
        ("Background", "background"), ("Gigi kiri", "shape"), ("Gigi kanan", "shape"),
        ("Penggeser", "shape"), ("Caption", "text"),
    ]
    assert len({l["id"] for l in document["layers"]}) == 5
    assert [l["keyframes"][-1][1:3] for l in document["layers"][1:4]] == [[.14, 0], [-.12, 0], [0, -.45]]
    assert document["layers"][-1]["start"] > 0
    assert document["layers"][-1]["text"] == "Tarik penggeser"


def test_brief_worker_rejects_an_unrelated_subject_before_publishing(conn, monkeypatch):
    wrong = zipper_records()
    wrong[0]["subjects"][0]["evidence"] = "teko"
    (document, state), error, calls = run_brief(conn, monkeypatch, [wrong, wrong])
    assert error is not None and error.code == "COMPOSITION_INVALID"
    assert "teko" in str(error)
    assert state == "failed" and document["layers"] == []
    assert len(calls) == 2 and "teko" in calls[1]


def test_brief_worker_repair_names_the_invalid_keyframe_field(conn, monkeypatch):
    wrong = zipper_records()
    wrong[1]["scenes"][0]["elements"][0]["keyframes"][1][1] = .95
    (_, state), error, calls = run_brief(conn, monkeypatch, [wrong, zipper_records()])
    assert error is None and state == "ready"
    assert len(calls) == 2 and "horizontal offset to be between -0.8 and 0.8" in calls[1]


def test_brief_worker_keeps_the_caption_once_and_preserves_object_labels(conn, monkeypatch):
    records = zipper_records()
    elements = records[1]["scenes"][0]["elements"]
    label = {"kind": "text", "color": "#ffffff", "x": .24, "y": .11, "width": .5, "height": .15}
    elements.extend([
        {**label, "id": "duplicate", "name": "Copy", "text": "TARIK penggeser."},
        {**label, "id": "guide", "name": "Part label", "text": "Gigi"},
    ])
    (document, state), error, _ = run_brief(conn, monkeypatch, [records])
    assert error is None and state == "ready"
    captions = [layer["text"] for layer in document["layers"] if layer["kind"] == "text"]
    assert captions == ["Gigi", "Tarik penggeser"]


def test_vector_and_link_can_inherit_ink_and_expand_short_hex_colors():
    opening, storyboard, _, _ = zipper_records()
    scene = storyboard["scenes"][0]
    scene["palette"] = {"background": "#ffffff", "foreground": "#24364a"}
    parts = scene["elements"]
    del parts[2]["color"]
    parts[2]["drawing"] = [{"commands": [["M", 0, 0], ["L", 1, 0], ["L", 1, 1], ["Z"]], "color": "#C42"}]
    parts.append({"id": "guide", "name": "Arrow", "kind": "shape",
                  "link": {"from": "left", "to": "pull", "style": "arrow"}})
    plan = compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), OUTPUT, [], ["Inter"], REQUEST, None)
    layers = plan["scenes"][0]["slots"]
    assert layers[3]["drawing"][0]["color"] == "#cc4422"
    assert layers[3]["color"] == layers[4]["color"] == "#24364a"


def test_invalid_art_color_names_the_field_for_repair():
    opening, storyboard, _, _ = zipper_records()
    storyboard["scenes"][0]["elements"][0]["color"] = "url(unknown)"
    with pytest.raises(JobError, match="#RRGGBB"):
        compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), OUTPUT, [], ["Inter"], REQUEST, None)


@pytest.mark.parametrize("explicit", [True, False])
def test_attached_detail_has_its_own_matching_motion_track(explicit):
    opening, storyboard, _, _ = zipper_records()
    parts = storyboard["scenes"][0]["elements"]
    parts[2]["name"] = "Kepala penggeser berlubang"
    parts[2]["drawing"] = [{"commands": [["M", 0, 0], ["L", 1, 0], ["L", 1, 1], ["Z"]]}]
    detail = {"id": "hole", "name": "Lubang kepala penggeser", "kind": "shape",
              "subjectId": "slider", "shape": "ellipse", "x": .47, "y": .73,
              "width": .10, "height": .04, "color": "#fffaf0"}
    if explicit:
        detail.update(name="Cutout", moveWith="pull")
    parts.append(detail)
    parts.append({**detail, "id": "stationary", "subjectId": "zip", "name": "Mark", "moveWith": None})
    plan = compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), OUTPUT, [], ["Inter"], REQUEST, None)
    parent, child, mark = plan["scenes"][0]["slots"][3:6]
    assert parent["keyframes"] == child["keyframes"]
    assert parent["id"] != child["id"] and "moveWith" not in child
    assert child["y"] + child["keyframes"][-1][2] >= .1699
    assert "keyframes" not in mark
    child["keyframes"][1][1] += .03
    assert parent["keyframes"][1][1] == 0


def test_visual_labels_avoid_other_text_and_have_readable_backing():
    opening, storyboard, _, _ = zipper_records()
    scene = storyboard["scenes"][0]
    scene["palette"] = {"background": "#101010"}
    for key in ("A", "B"):
        scene["elements"].append({"id": key, "name": key, "kind": "text", "text": key,
                                  "x": .1, "y": .82, "width": .55, "height": .16, "color": "#111111"})
    plan = compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), OUTPUT, [], ["Inter"], REQUEST, None)
    labels = [layer for layer in plan["scenes"][0]["slots"] if layer["kind"] == "text"]
    assert len(labels) == 3
    by_height = sorted(labels, key=lambda layer: layer["y"])
    for first, second in zip(by_height, by_height[1:]):
        assert first["y"] + first["height"] < second["y"]
    for layer in labels[:2]:
        assert layer["textFit"]["backingColor"] == "#101010"
        assert layer["color"] == "#ffffff"


def test_provider_keys_and_repeated_closed_contours_compile_into_native_paths():
    opening, storyboard, _, _ = zipper_records()
    parts = storyboard["scenes"][0]["elements"]
    parts[2]["keys"] = parts[2].pop("keyframes")
    parts.append({"id": "ring", "name": "Ring", "kind": "shape", "x": .47, "y": .67,
                  "width": .1, "height": .1, "color": "#999999", "moveWith": "pull"})
    commands = []
    for i in range(10):
        y = i / 10
        commands.extend([["M", 0, y], ["L", 1, y], ["L", 1, y + .07], ["L", 0, y + .07], ["Z"]])
    parts[0]["drawing"] = [{"commands": commands}]
    plan = compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), OUTPUT, [], ["Inter"], REQUEST, None)
    layers = plan["scenes"][0]["slots"]
    assert layers[4]["keyframes"] == layers[3]["keyframes"]
    paths = layers[1]["drawing"]
    assert all(len(path["commands"]) <= 48 for path in paths)
    assert [command for path in paths for command in path["commands"]] == commands


def test_disc_and_matching_contour_share_pixel_bounds():
    opening, storyboard, _, _ = zipper_records()
    parts = storyboard["scenes"][0]["elements"]
    parts[0].update(shape="circle", x=.16, y=.32, width=.68, height=.36)
    parts.append({**parts[0], "id": "outline", "shape": "path", "x": .17, "y": .33, "width": .66, "height": .34,
                  "drawing": [{"commands": [["M", 0, .5], ["Q", .5, 0, 1, .5]], "stroke": .025}]})
    plan = compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), OUTPUT, [], ["Inter"], REQUEST, None)
    layers = plan["scenes"][0]["slots"]
    for layer in (layers[1], layers[4]):
        assert layer["width"] * OUTPUT["width"] == pytest.approx(layer["height"] * OUTPUT["height"])
        assert layer["x"] + layer["width"] / 2 == pytest.approx(.5)
        assert layer["y"] + layer["height"] / 2 == pytest.approx(.405)
    assert layers[4]["width"] / layers[1]["width"] == pytest.approx(.66 / .68)
    assert layers[1]["width"] > .5


def test_brief_circle_uses_equal_pixel_dimensions():
    opening, storyboard, _, _ = zipper_records()
    source = storyboard["scenes"][0]["elements"][0]
    source["shape"] = "circle"
    plan = compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), OUTPUT, [], ["Inter"], REQUEST, None)
    circle = plan["scenes"][0]["slots"][1]
    assert circle["shape"] == "ellipse"
    assert circle["width"] * OUTPUT["width"] == pytest.approx(circle["height"] * OUTPUT["height"])


def test_motion_already_underway_keeps_its_full_trajectory():
    opening, storyboard, _, _ = zipper_records()
    pull = storyboard["scenes"][0]["elements"][2]
    pull["keyframes"][1][0] = 65
    plan = compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), OUTPUT, [], ["Inter"], REQUEST, None)
    motion = next(layer for layer in plan["scenes"][0]["slots"] if layer["name"] == "Penggeser")
    assert motion["keyframes"] == pull["keyframes"]


def test_brief_without_attachments_excludes_image_tools_from_plan_and_repair(conn, monkeypatch):
    invalid = zipper_records()
    invalid[1]["scenes"][0]["elements"][0].update(kind="image", assetId="made-up")
    (_, state), error, prompts = run_brief(conn, monkeypatch, [invalid, zipper_records()])
    assert error is None and state == "ready"
    assert len(prompts) == 2
    assert all("Allowed element kinds: shape and text only" in prompt for prompt in prompts)
    assert all("Use shape, image, or text" not in prompt for prompt in prompts)
    assert "draw the missing object" in prompts[1]
    with_image = layer_generation.prompt_for(REQUEST, {"output": OUTPUT}, {}, None, None, {}, ["owned"], ["Inter"])
    assert "availableImageIds" in with_image and "owned" in with_image and "assetId" in with_image


def test_invisible_keyframes_do_not_count_as_action():
    opening, storyboard, _, _ = zipper_records()
    for item in storyboard["scenes"][0]["elements"]:
        for key in item["keyframes"]:
            key[6] = 0
    with pytest.raises(JobError, match="visible action"):
        compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), OUTPUT, [], ["Inter"], REQUEST, None)


def test_delayed_or_short_opening_does_not_freeze_before_the_first_caption():
    opening, storyboard, _, _ = zipper_records()
    scene = storyboard["scenes"][0]
    scene["elements"][0]["keyframes"][1][0] = 23
    storyboard["scenes"].append({**deepcopy(scene), "id": "after"})
    plan = compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), OUTPUT, [], ["Inter"], REQUEST, None)
    beat = plan["scenes"][0]
    assert beat["group"]["end"] == 90
    animated = [slot for slot in beat["slots"] if "keyframes" in slot]
    assert max(item["keyframes"][1][0] for item in animated) >= 60
    assert animated[0]["keyframes"][1][0] > animated[1]["keyframes"][1][0]
    assert all(item["keyframes"][-1][0] == 100 for item in animated)


def test_step_styles_show_progress_before_the_caption_even_for_a_long_first_key():
    opening, storyboard, _, _ = zipper_records()
    for item in storyboard["scenes"][0]["elements"]:
        item["keyframes"][1][0] = 80
    request = {**REQUEST, "profile": {"id": "doorless-algorithm-manim-canvas", "version": 1}}
    beat = compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), OUTPUT, [], ["Inter"], request, None)["scenes"][0]
    subject = beat["slots"][1]
    assert subject["easing"] == "step"
    assert subject["keyframes"][1][0] * 3 < beat["slots"][-1]["start"]
    assert len(subject["keyframes"]) <= 8
    assert subject["keyframes"][-1] == [100, .14, 0, 1, 0, 1, 1]


def test_thin_marks_remain_editable_at_the_minimum_native_layer_size():
    opening, storyboard, _, _ = zipper_records()
    scene = storyboard["scenes"][0]
    scene["shot"] = "wide"
    scene["elements"].append({"id": "guide", "kind": "shape", "name": "Mark", "shape": "circle",
                              "x": .2, "y": .4, "width": .012, "height": .008, "color": "#443322"})
    request = {**REQUEST, "profile": {"id": "doorless-before-after-ux-slider", "version": 1}}
    beat = compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), OUTPUT, [], ["Inter"], request, None)["scenes"][0]
    mark = beat["slots"][-2]
    assert min(mark["height"], mark["width"]) >= .005
    assert mark["width"] * OUTPUT["width"] == pytest.approx(mark["height"] * OUTPUT["height"])


def test_caption_and_label_weights_are_available_to_the_exporter():
    opening, storyboard, _, _ = zipper_records()
    faces = {(font["family"], font["weight"]) for font in font_manifest()}
    starter = {"display": "Shrikhand", "weight": 400}
    storyboard["scenes"][0]["elements"].append({
        "id": "note", "kind": "text", "name": "Detail", "x": .4, "y": .05, "width": .2, "height": .1,
        "text": "Slider", "font": "DM Mono", "color": "#772211",
    })
    beat = compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), OUTPUT, [], ["Inter", "DM Mono"],
                                    REQUEST, starter)["scenes"][0]
    text = [(item["font"], item["weight"]) for item in beat["slots"] if item["kind"] == "text"]
    assert text == [("DM Mono", 400), ("Shrikhand", 400)]
    assert all(face in faces for face in text)


def test_missing_subject_drawing_cannot_be_disguised_with_valid_intent_and_unrelated_art():
    opening, storyboard, _, _ = zipper_records()
    beat = storyboard["scenes"][0]
    beat.update(name="Air panas", before="Teko tegak", action="Teko menuang air", payoff="Cangkir penuh")
    for layer, name in zip(beat["elements"], ["Teko", "Cangkir kecil", "Aliran air"]):
        layer["name"] = name
    with pytest.raises(JobError, match="brief subject"):
        compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), OUTPUT, [], ["Inter"], REQUEST, None)


def test_a_shared_pan_of_the_entire_mechanism_requires_a_new_action(conn, monkeypatch):
    pan = zipper_records()
    scene = pan[1]["scenes"][0]
    for part in scene["elements"]:
        part["keyframes"] = [[0, 0, 0, 1, 0, 1, 1], [100, 0, -.16, 1, 0, 1, 1]]
    scene["elements"].append({"id": "canvas", "name": "Paper", "kind": "shape", "color": "#f9f9f9",
                              "x": 0, "y": 0, "width": 1, "height": 1})
    (document, state), error, prompts = run_brief(conn, monkeypatch, [pan, zipper_records()])
    assert error is None and state == "ready"
    assert len(prompts) == 2 and "same translation" in prompts[1]
    assert not any(item["name"] == "Paper" for item in document["layers"])
    assert {tuple(item["keyframes"][-1][1:3]) for item in document["layers"] if item.get("keyframes")} == {
        (.14, 0), (-.12, 0), (0, -.45)}


def test_a_grid_cannot_stand_in_for_a_physical_subject():
    opening, storyboard, _, _ = zipper_records()
    for part in storyboard["scenes"][0]["elements"]:
        part["shape"] = "grid"
    with pytest.raises(JobError, match="grid"):
        compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), OUTPUT, [], ["Inter"], REQUEST, None)


def test_keyframes_of_a_link_follow_targets_without_counting_their_translation_twice():
    opening, storyboard, _, _ = zipper_records()
    parts = storyboard["scenes"][0]["elements"]
    parts[0]["keyframes"] = deepcopy(parts[1]["keyframes"])
    parts.append({"id": "pointer", "name": "Pointer", "kind": "shape", "color": "#886655",
                  "x": 0, "y": 0, "width": 1, "height": 1,
                  "link": {"from": "left", "to": "right", "style": "measure"},
                  "keyframes": deepcopy(parts[0]["keyframes"])})
    beat = compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), OUTPUT, [], ["Inter"], REQUEST, None)["scenes"][0]
    link = next(layer for layer in beat["slots"] if layer.get("link"))
    assert all(key[1:3] == [0, 0] for key in link["keyframes"])
    assert beat["slots"].index(link) > max(i for i, layer in enumerate(beat["slots"]) if layer["name"].startswith("Gigi"))


def test_connectors_get_their_box_from_their_endpoints():
    opening, storyboard, _, _ = zipper_records()
    parts = storyboard["scenes"][0]["elements"]
    parts.append({"id": "pointer", "name": "Pointer", "kind": "shape", "color": "#886655",
                  "link": {"from": "left", "to": "pull", "style": "arrow"}, "height": 0})
    result = compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), OUTPUT, [], ["Inter"], REQUEST, None)
    link = next(item for item in result["scenes"][0]["slots"] if item.get("link"))
    assert (link["x"], link["y"], link["width"], link["height"]) == (0, 0, 1, 1)


@pytest.mark.parametrize("has_later_caption", [False, True])
def test_fully_authored_scene_needs_no_empty_caption_record(conn, monkeypatch, has_later_caption):
    opening, plan, caption, done = zipper_records()
    first = plan["scenes"][0]
    first["captions"] = False
    events = [opening, plan]
    if has_later_caption:
        plan["scenes"].append({**deepcopy(first), "id": "result", "captions": True})
        events.append({**caption, "id": "result"})
    events.append(done)
    (document, state), error, calls = run_brief(conn, monkeypatch, [events])
    assert error is None and state == "ready"
    assert len(calls) == 1
    assert sum(item["kind"] == "text" for item in document["layers"]) == int(has_later_caption)
    assert document["layers"][1]["name"] == "Gigi kiri"


def test_vector_shape_uses_validated_paths_instead_of_a_redundant_shape_name():
    opening, storyboard, _, _ = zipper_records()
    item = storyboard["scenes"][0]["elements"][0]
    item.update(shape="path", drawing=[{"commands": [["M", 0, 0], ["L", 1, 1]], "stroke": .05}])
    result = compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), OUTPUT, [], ["Inter"], REQUEST, None)
    assert result["scenes"][0]["slots"][1]["drawing"] == item["drawing"]
    del item["drawing"]
    with pytest.raises(JobError, match="rectangle"):
        compile_brief_storyboard(storyboard, brief_intent(opening, BRIEF), OUTPUT, [], ["Inter"], REQUEST, None)
