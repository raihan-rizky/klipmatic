import pytest
from psycopg.types.json import Jsonb

from app.errors import JobError
from app.hyperframes import layer_generation
from app.hyperframes.storyboard import compile_storyboard_scene, contrast_ratio, plan_storyboard, reading_units
from app.queue import claim_job, fail_job


PHOTO = "37f9cb85-a85b-444e-bca6-a2ade44a2697"


def cat_plan():
    return {"type": "storyboard", "scenes": [
        {"id": "intro", "name": "Pembuka", "role": "opening", "layout": "statement", "readingUnits": 8, "hasBody": True},
        {"id": "space", "name": "Beri ruang", "role": "beat", "layout": "steps", "readingUnits": 9, "hasBody": True},
        {"id": "treat", "name": "Camilan", "role": "beat", "layout": "image", "imageId": PHOTO, "readingUnits": 8, "hasBody": True},
        {"id": "touch", "name": "Sentuhan", "role": "beat", "layout": "steps", "readingUnits": 8, "hasBody": True},
        {"id": "close", "name": "Penutup", "role": "closing", "layout": "statement", "readingUnits": 7, "hasBody": True},
    ]}


@pytest.mark.parametrize("width,height", [(1080, 1920), (1080, 1080), (1920, 1080)])
def test_cat_storyboard_has_safe_readable_scenes(width, height):
    output = {"width": width, "height": height, "duration": 15, "fps": 30}
    plan = plan_storyboard(cat_plan(), output, [PHOTO])
    scenes = plan["scenes"]
    assert scenes[0]["group"]["start"] == 0 and scenes[-1]["group"]["end"] == 450
    assert all(a["group"]["end"] == b["group"]["start"] for a, b in zip(scenes, scenes[1:]))
    assert [(cut["fromGroupId"], cut["toGroupId"], cut["durationFrames"]) for cut in plan["transitions"]] == [
        ("scene-intro", "scene-space", 9), ("scene-touch", "scene-close", 9),
    ]
    for scene in scenes:
        layers = compile_storyboard_scene(scene, {"id": scene["id"], "headline": "Jangan dikejar", "body": "Duduk dekat lantai."})
        bg, *other = layers
        assert bg["kind"] == "background"
        assert all(item["width"] >= .005 and item["height"] >= .005 for item in layers)
        assert [item["id"] for item in layers] == [item["id"] for item in scene["slots"]]
        headline = next(item for item in other if item["id"].endswith("-title"))
        body = next(item for item in other if item["id"].endswith("-body"))
        assert (body["y"] - headline["y"] - headline["height"]) * height >= 31.99
        for layer in (headline, body):
            assert contrast_ratio(layer["color"], bg["color"]) >= 4.5
            assert layer["textFit"]["minSize"] <= layer["size"]
            if height > width:
                assert layer["x"] * width >= 71.99 and (layer["x"] + layer["width"]) * width <= 960.01
                assert layer["y"] * height >= 359.99 and (layer["y"] + layer["height"]) * height <= 1420.01
        assert [item["assetId"] for item in other if item["kind"] == "image"] == ([PHOTO] if scene["id"] == "treat" else [])


def test_unowned_image_becomes_a_single_typographic_scene():
    output = {"width": 1080, "height": 1920, "duration": 10, "fps": 30}
    source = cat_plan()["scenes"][2]
    plan = plan_storyboard({"scenes": [source]}, output, [])
    assert plan["transitions"] == []
    assert plan["scenes"][0]["group"]["end"] == 300
    assert all(item["kind"] != "image" for item in plan["scenes"][0]["slots"])


def test_rejects_storyboard_scene_ids_that_would_collide():
    source = cat_plan()["scenes"][0]
    with pytest.raises(JobError, match="duplicate"):
        plan_storyboard({"scenes": [source, source]}, {"width": 1080, "height": 1920, "duration": 15, "fps": 30}, [])


def test_rejects_words_too_long_for_the_editor_before_saving():
    output = {"width": 1080, "height": 1920, "duration": 15, "fps": 30}
    beat = {**cat_plan()["scenes"][0], "hasBody": False}
    with pytest.raises(JobError, match="short ID and name"):
        plan_storyboard({"scenes": [{**beat, "name": "a" * 79 + "🐈"}]}, output, [])
    plan = plan_storyboard({"scenes": [beat]}, output, [])
    with pytest.raises(JobError, match="valid headline"):
        compile_storyboard_scene(plan["scenes"][0], {"headline": "🐈" * 601})


def test_directed_motion_targets_the_subject_and_leaves_a_readable_hold():
    output = {"width": 1080, "height": 1920, "duration": 15, "fps": 30}
    event = cat_plan()
    event["scenes"][0]["motion"] = "reveal"
    event["scenes"][1]["motion"] = "reveal"
    event["scenes"][2]["motion"] = "emphasize"
    opening, step, photo, *_ = plan_storyboard(event, output, [PHOTO])["scenes"]
    assert not any(layer.get("targetId") == "scene-intro-title" for layer in opening["slots"])
    motion = next(layer for layer in step["slots"] if layer["kind"] == "effect")
    assert motion["targetId"] == "scene-space-title"
    assert motion["end"] <= step["group"]["end"] - 30
    assert next(layer for layer in photo["slots"] if layer["kind"] == "effect")["targetId"] == "scene-treat-image"


def test_focus_layout_uses_the_accent_to_mark_a_change_in_hierarchy():
    output = {"width": 1080, "height": 1920, "duration": 15, "fps": 30}
    beat = {**cat_plan()["scenes"][1], "layout": "focus", "motion": "emphasize", "palette": {"background": "#f7efe4", "accent": "#9f3c22"}}
    plan = plan_storyboard({"scenes": [beat]}, output, [])
    result = compile_storyboard_scene(plan["scenes"][0], {"headline": "Jangan buru-buru", "body": "Beri ruang."})
    headline = next(layer for layer in result if layer["id"].endswith("-title"))
    assert headline["align"] == "center"
    assert headline["textFit"]["verticalAlign"] == "bottom"
    assert result[0]["color"] == "#9f3c22"
    assert contrast_ratio(headline["color"], result[0]["color"]) >= 4.5
    assert reading_units("Bangun percaya pelan-pelan.") == 3


def test_selected_film_grain_sits_behind_the_scene_copy():
    output = {"width": 1080, "height": 1920, "duration": 15, "fps": 30}
    plan = plan_storyboard({"scenes": cat_plan()["scenes"][:1]}, output, [], style_effect={"effect": "grain", "intensity": .28})
    slots = plan["scenes"][0]["slots"]
    assert [layer["kind"] for layer in slots[:2]] == ["background", "effect"]
    assert (slots[1]["effect"], slots[1]["targetId"], slots[1]["end"]) == ("grain", None, 450)
    assert plan["scenes"][0]["maxReadingUnits"] == 45


def test_storyboard_resume_preserves_ready_text_and_cuts(conn, monkeypatch):
    output = {"width": 1080, "height": 1920, "duration": 15, "fps": 30}
    user = conn.execute("insert into auth.users (email) values ('story@example.test') returning id").fetchone()[0]
    conn.execute("insert into profiles (user_id) values (%s)", (user,))
    project = conn.execute("insert into projects (user_id,kind,title) values (%s,'hyperframes','Storyboard') returning id", (user,)).fetchone()[0]
    conn.execute("insert into hyperframe_projects (project_id) values (%s)", (project,))
    revision = conn.execute("insert into hyperframe_revisions (project_id,number,input) values (%s,1,'{}') returning id", (project,)).fetchone()[0]
    doc = {"version": 1, "output": output, "layers": [], "groups": []}
    conn.execute("insert into hyperframe_layer_scenes (revision_id,project_id,document,state) values (%s,%s,%s,'pending')", (revision, project, Jsonb(doc)))

    def enqueue(request):
        run = conn.execute("""insert into hyperframe_layer_runs (id,revision_id,project_id,ordinal,request)
            values (gen_random_uuid(),%s,%s,%s,%s) returning id""", (revision, project, 2 if request.get("storyboardPlan") else 1, Jsonb(request))).fetchone()[0]
        payload = {"revision_id": str(revision), "run_id": str(run)}
        conn.execute("insert into jobs (type,user_id,project_id,payload,max_attempts) values ('hyperframes_layers',%s,%s,%s,1)", (user, project, Jsonb(payload)))
        conn.commit()
        return run, claim_job(conn, 'story-worker', ('hyperframes_layers',))

    monkeypatch.setattr(layer_generation, "hyperframe_provider", lambda: object())
    request = {"mode": "scene", "guided": True, "prompt": "Dekati kucing", "slots": []}
    run, job = enqueue(request)
    edit = [{"fromGroupId": "scene-intro", "toGroupId": "scene-space", "style": "wipe", "durationFrames": 12}]

    def response(_key, prompt):
        assert '"type":"storyboard"' in prompt
        yield {**cat_plan(), "scenes": cat_plan()["scenes"][:2]}
        yield {"type": "scene", "id": "intro", "headline": "Si Oren", "body": "Biarkan dia memilih."}

    with pytest.raises(JobError, match="Beberapa lapisan belum selesai"):
        layer_generation.generate_layers(conn, job, None, call=response)
    fail_job(conn, job.id, "DRAFT_VALIDATION_FAILED", "Coba lagi", terminal=True)
    observed = conn.execute("select document from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()[0]
    assert observed["layers"] and {item["groupId"] for item in observed["layers"]} == {"scene-intro"}
    observed["sceneTransitions"] = edit
    next(layer for layer in observed["layers"] if layer["id"] == "scene-intro-title")["text"] = "Edit manual"
    conn.execute("update hyperframe_layer_scenes set document=%s,edit_version=edit_version+1 where revision_id=%s", (Jsonb(observed), revision))
    frozen = conn.execute("select request from hyperframe_layer_runs where id=%s", (run,)).fetchone()[0]
    pending = conn.execute("select pending from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()[0]
    next_run, next_job = enqueue({**frozen, "resumeSceneIds": ["space"], "slots": [item["draft"] for item in pending]})
    pending = [{**item, "status": "pending", "runId": str(next_run)} for item in pending]
    conn.execute("update hyperframe_layer_scenes set pending=%s where revision_id=%s", (Jsonb(pending), revision))
    conn.commit()

    def resume(_key, prompt):
        assert '"remainingScenes": [{"id": "space"' in prompt
        yield {"type": "scene", "id": "space", "headline": "Beri ruang", "body": "Duduk dekat lantai."}
        yield {"type": "done"}

    layer_generation.generate_layers(conn, next_job, None, call=resume)
    result, state, pending = conn.execute("select document,state,pending from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()
    assert state == "ready" and not pending
    assert next(layer for layer in result["layers"] if layer["id"] == "scene-intro-title")["text"] == "Edit manual"
    assert result["sceneTransitions"] == edit
    assert conn.execute("""select first_text_at is not null and luna_estimate_at is null
        from hyperframe_layer_run_attempts where run_id=%s and attempt=1""", (next_run,)).fetchone() == (True,)


def test_max_adds_looping_particles_without_changing_carried_groups():
    from app.hyperframes.generation_motion import apply_generation_motion

    layers = [
        {"id": f"{group}-title", "kind": "text", "start": 0, "end": 150, "groupId": group}
        for group in ("new", "carried")
    ]
    document = {"layers": layers, "groups": [{"id": group, "hidden": False} for group in ("new", "carried")]}
    assert apply_generation_motion(document, "max", {"carried"}, [], [], 3)
    assert [(layer["groupId"], layer["effect"], layer["end"]) for layer in layers[2:]] == [
        ("new", "particles", 150),
    ]
    assert not apply_generation_motion(document, "max", {"carried"}, [], [], 3)
