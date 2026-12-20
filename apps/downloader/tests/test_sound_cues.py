from psycopg.types.json import Jsonb

from app.hyperframes import layer_generation
from app.hyperframes.layer_generation import prompt_for
from app.hyperframes.sound_cues import apply_sound_cues, automatic_cues, plan_sound_cues, sound_catalog
from app.queue import claim_job
from tests.conftest import new_conn


OUTPUT = {"width": 1080, "height": 1920, "duration": 10, "fps": 30}
SCENE = {"id": "scene-intro", "start": 20, "end": 90}
STORYBOARD = {"scenes": [{"id": "intro", "group": SCENE}]}


def test_automatic_accent_follows_visible_art_instead_of_a_skipped_label():
    def reveal(kind, at):
        return {"kind": kind, "keyframes": [[0, 0, 0, 1, 0, 0, 0], [at, 0, 0, 1, 0, 1, 1]]}
    scene = {"id": "intro", "group": {**SCENE, "start": 0, "end": 300},
             "slots": [reveal("text", 18), reveal("shape", 40)]}
    cues = automatic_cues({"scenes": [scene]}, 30)
    assert cues[-1] == {"sceneId": "intro", "soundId": "builtin:sfx:bell", "at": 40}
    scene["slots"][1].update(start=150, end=180)
    plan = {"scenes": [scene]}
    layers = plan_sound_cues(automatic_cues(plan, 30), OUTPUT, plan)
    assert layers[-1]["layer"]["start"] == 162
    assert automatic_cues(None, 30) == [{"soundId": "builtin:sfx:pop", "at": 0}]


def test_sound_plan_validates_sources_and_keeps_subframe_cues():
    short = next(sound_id for sound_id, sound in sound_catalog().items() if sound["duration"] < 1 / 30)
    cue = {"soundId": short, "sceneId": "intro", "at": 99}
    plan = plan_sound_cues([
        {**cue, "soundId": "https://example.com/a.wav"}, {**cue, "at": True},
        {**cue, "at": 100}, {**cue, "sceneId": "missing"}, cue, cue,
    ], OUTPUT, STORYBOARD)
    assert len(sound_catalog()) == 197
    assert len(plan) == 1
    assert plan[0]["layer"]["start"] == 89
    assert plan[0]["layer"]["end"] == 90
    assert plan[0]["layer"]["soundId"] == short
    assert plan_sound_cues(None, OUTPUT, STORYBOARD) == []


def test_sound_cues_wait_for_visuals_and_preserve_edits_and_deletions():
    plan = plan_sound_cues([{"soundId": "builtin:sfx:whoosh", "sceneId": "intro", "at": 0}], OUTPUT, STORYBOARD)
    moved = {**SCENE, "start": 30, "end": 100}
    document = {"layers": [], "groups": [moved]}
    assert apply_sound_cues(document, [], [], plan, []) == []
    document["layers"].append({"id": "title", "kind": "text", "groupId": moved["id"]})
    published = apply_sound_cues(document, [], [], plan, [])
    cue = document["layers"][-1]
    assert cue["start"] == 30 and cue["end"] == 47
    cue["volume"] = .2
    assert apply_sound_cues(document, [], [cue["id"]], plan, published) == published
    assert document["layers"][-1]["volume"] == .2
    document["layers"].pop()
    assert apply_sound_cues(document, [], [], plan, published, finished=True) == published
    assert [layer["id"] for layer in document["layers"]] == ["title"]
    document["groups"].clear()
    apply_sound_cues(document, [], [], plan, [], finished=True)
    assert len(document["layers"]) == 1


def test_preset_cues_wait_until_visual_generation_finishes():
    plan = plan_sound_cues([{"soundId": "builtin:sfx:click", "at": 50}], OUTPUT, None)
    document = {"layers": [{"id": "shape", "kind": "shape"}], "groups": []}
    assert apply_sound_cues(document, [], [], plan, []) == []
    assert apply_sound_cues(document, [], [], plan, [], finished=True)
    assert document["layers"][-1]["start"] == 150


def test_fixed_preset_cues_follow_original_group_timing_and_respect_deletion():
    preset = {"id": "preset-style", "start": 0, "end": 144}
    plan = plan_sound_cues([{"soundId": "builtin:sfx:pop", "at": 80}], OUTPUT, None, preset_group=preset)
    assert plan[0]["layer"]["start"] == 115
    assert plan[0]["layer"]["groupId"] == "preset-style"
    moved = {**preset, "start": 10, "end": 154}
    document = {"layers": [{"id": "title", "kind": "text", "groupId": preset["id"]}], "groups": [moved]}
    assert apply_sound_cues(document, [], [], plan, []) == []
    assert apply_sound_cues(document, [], [], plan, [], finished=True)
    assert document["layers"][-1]["start"] == 125
    deleted = {"layers": [{"id": "other", "kind": "shape"}], "groups": []}
    assert apply_sound_cues(deleted, [], [], plan, [], finished=True) == []
    assert len(deleted["layers"]) == 1


def test_named_sound_shortlist():
    import json
    def catalog(brief):
        prompt = layer_generation.sound_prompt({"mode": "scene", "soundEffects": True, "prompt": brief})
        return json.loads(prompt.split("Sound data: ")[1])["soundCatalog"]

    broad = catalog("Musik dan efek yang sesuai untuk adegan ini")
    shortlist = catalog("Gunakan transisi halus dan bunyi pop lembut.")
    assert "builtin:sfx:pop" in [row[0] for row in shortlist]
    assert len(shortlist) <= 12 and len(broad) == len(sound_catalog())
    assert len(json.dumps(shortlist)) < len(json.dumps(broad)) / 4
    several = [row[0] for row in catalog("Soft pop, bright bell chime, builtin:sfx:gear-mesh and whoosh")]
    assert {"builtin:sfx:pop", "builtin:sfx:bell", "builtin:sfx:gear-mesh", "builtin:sfx:whoosh"} <= set(several)
    assert shortlist == catalog("Bunyi pop lembut")
    assert layer_generation.sound_prompt({"mode": "scene", "soundEffects": True, "resumeSceneIds": ["rest"]}) == ""


def test_catalog_appears_only_in_enabled_full_revision_prompts():
    document = {"output": OUTPUT, "layers": []}
    for guided in (False, True):
        run = {"mode": "scene", "guided": guided, "soundEffects": True, "prompt": "An opening title"}
        assert '"type":"sounds"' in prompt_for(run, document, {}, None, None, {}, [], [])
        assert "builtin:sfx:kenney-" in prompt_for(run, document, {}, None, None, {}, [], [])
        for disabled in ({"soundEffects": False}, {"mode": "new"}, {"soundPlan": []}):
            prompt = prompt_for({**run, **disabled}, document, {}, None, None, {}, [], [])
            assert '"type":"sounds"' not in prompt


def test_storyboard_publishes_ready_sound_in_the_same_worker_stream(conn, monkeypatch):
    user = conn.execute("insert into auth.users(email) values ('sound-cues@example.test') returning id").fetchone()[0]
    conn.execute("insert into profiles(user_id) values (%s)", (user,))
    project = conn.execute("insert into projects(user_id,kind,title) values (%s,'hyperframes','Sound') returning id", (user,)).fetchone()[0]
    conn.execute("insert into hyperframe_projects(project_id) values (%s)", (project,))
    revision = conn.execute("insert into hyperframe_revisions(project_id,number,input) values (%s,1,'{}') returning id", (project,)).fetchone()[0]
    document = {"version": 1, "output": OUTPUT, "layers": [], "groups": []}
    conn.execute("""insert into hyperframe_layer_scenes(revision_id,project_id,document,state)
        values (%s,%s,%s,'pending')""", (revision, project, Jsonb(document)))
    request = {"mode": "scene", "guided": True, "soundEffects": True, "slots": [], "prompt": "Two title cards"}
    run = conn.execute("""insert into hyperframe_layer_runs(id,revision_id,project_id,ordinal,request)
        values (gen_random_uuid(),%s,%s,1,%s) returning id""", (revision, project, Jsonb(request))).fetchone()[0]
    payload = {"revision_id": str(revision), "run_id": str(run)}
    conn.execute("insert into jobs(type,user_id,project_id,payload) values ('hyperframes_layers',%s,%s,%s)", (user, project, Jsonb(payload)))
    conn.commit()
    job = claim_job(conn, "sound-fixture", ("hyperframes_layers",))
    assert job is not None
    monkeypatch.setattr(layer_generation, "hyperframe_provider", lambda: object())
    calls = []

    def stream(_key, prompt):
        calls.append(prompt)
        yield {"type": "storyboard", "scenes": [
            {"id": "intro", "name": "Intro", "role": "opening", "layout": "statement", "readingUnits": 4, "hasBody": False, "motion": "reveal"},
            {"id": "end", "name": "End", "role": "closing", "layout": "statement", "readingUnits": 4, "hasBody": False, "motion": "hold"},
        ]}
        yield {"type": "sounds", "cues": [{"soundId": "builtin:sfx:pop", "sceneId": "intro", "at": 25}]}
        yield {"type": "scene", "id": "intro", "headline": "Introductions"}
        with new_conn() as observer:
            live, pending = observer.execute("select document,pending from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()
            cue = next(layer for layer in live["layers"] if layer["kind"] == "sound")
            scene = next(group for group in live["groups"] if group["id"] == cue["groupId"])
            assert cue["start"] == scene["start"] + (scene["end"] - scene["start"]) // 4
            assert pending
        yield {"type": "scene", "id": "end", "headline": "The end"}

    layer_generation.generate_layers(conn, job, None, call=stream)
    assert len(calls) == 1 and '"type":"sounds"' in calls[0]
    final, state = conn.execute("select document,state from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()
    assert state == "ready"
    assert [layer["groupId"] for layer in final["layers"] if layer["kind"] == "sound"] == ["scene-intro"]
