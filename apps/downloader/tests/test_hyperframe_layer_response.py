import asyncio
import json

import httpx
import pytest
from psycopg.types.json import Jsonb

from app.crypto import ApiKeyRecord
from app.errors import JobError
from app.hyperframes import layer_generation
from app.hyperframes.layer_response import provider_records
from app.queue import claim_job, settle_hyperframe_job_failure
from tests.conftest import new_conn


def test_provider_returns_one_complete_json_draft():
    expected = [{"type": "layer", "layer": {"id": "title"}}]
    usage = []
    requests = []

    def response(request):
        body = json.loads(request.content)
        requests.append(body)
        assert not body.get("stream")
        assert body["reasoning_effort"] == "medium"
        assert body["max_tokens"] == 2048
        assert request.extensions["timeout"]["read"] == 600
        return httpx.Response(200, json={
            "choices": [{"finish_reason": "stop", "message": {
                "content": json.dumps({"records": expected}), "reasoning_content": "internal",
            }}],
            "usage": {"prompt_tokens": 20, "completion_tokens": 30},
        })

    key = ApiKeyRecord("demo", "openai_compat", "https://example.test/v1", "cx/gpt-6-luna", "fixture")
    assert list(provider_records(key, "Layer prompt", effort="medium", output_limit=2048,
                                 on_usage=usage.append, transport=httpx.MockTransport(response))) == expected
    assert usage == [50]
    assert len(requests) == 1


def test_provider_rejects_truncated_json_even_if_a_record_is_complete():
    key = ApiKeyRecord("demo", "openai_compat", "https://example.test/v1", "cx/gpt-6-luna", "fixture")
    transport = httpx.MockTransport(lambda _: httpx.Response(200, json={
        "choices": [{"finish_reason": "length", "message": {"content": '{"records":[{"type":"plan"}'}}],
    }))
    with pytest.raises(JobError) as error:
        list(provider_records(key, "Layer prompt", transport=transport))
    assert error.value.code == "DRAFT_RESPONSE_INVALID"


def test_response_deadline_cancels_the_whole_request():
    async def response(_request):
        await asyncio.sleep(2)
        raise AssertionError("The response deadline was ignored")

    key = ApiKeyRecord("demo", "openai_compat", "https://example.test/v1", "cx/gpt-6-luna", "fixture")
    with pytest.raises(JobError) as error:
        list(provider_records(key, "Layer prompt", response_seconds=0.05, transport=httpx.MockTransport(response)))
    assert error.value.code == "DRAFT_PROVIDER_TIMEOUT"


def enqueue_scene(conn, monkeypatch):
    user = conn.execute("insert into auth.users (email) values ('draft@example.test') returning id").fetchone()[0]
    conn.execute("insert into profiles (user_id) values (%s)", (user,))
    project = conn.execute("insert into projects (user_id,kind,title) values (%s,'hyperframes','Draft') returning id", (user,)).fetchone()[0]
    conn.execute("insert into hyperframe_projects (project_id) values (%s)", (project,))
    revision = conn.execute("insert into hyperframe_revisions (project_id,number,input) values (%s,1,'{}') returning id", (project,)).fetchone()[0]
    document = {"version": 1, "output": {"width": 1080, "height": 1080, "duration": 10, "fps": 30}, "layers": [], "groups": []}
    conn.execute("insert into hyperframe_layer_scenes (revision_id,project_id,document,state) values (%s,%s,%s,'pending')",
                 (revision, project, Jsonb(document)))
    run = conn.execute("""insert into hyperframe_layer_runs (id,revision_id,project_id,ordinal,request)
        values (gen_random_uuid(),%s,%s,1,%s) returning id""",
                       (revision, project, Jsonb({"mode": "scene", "slots": []}))).fetchone()[0]
    payload = {"revision_id": str(revision), "run_id": str(run)}
    conn.execute("insert into jobs (type,user_id,project_id,payload) values ('hyperframes_layers',%s,%s,%s)",
                 (user, project, Jsonb(payload)))
    conn.commit()
    job = claim_job(conn, "fixture", ("hyperframes_layers",))
    assert job is not None
    monkeypatch.setattr(layer_generation, "hyperframe_provider", lambda: object())
    return job, revision, run


def test_expired_job_cannot_publish_a_draft(conn, monkeypatch):
    job, revision, _ = enqueue_scene(conn, monkeypatch)

    def response(_key, _prompt):
        with new_conn() as observer:
            observer.execute("update jobs set worker_deadline_at=clock_timestamp()-interval '1 second' where id=%s", (job.id,))
        return [{"type": "plan", "slots": [{"id": "title", "kind": "text", "name": "Title"}]},
                {"type": "layer", "layer": {"id": "title", "kind": "text", "text": "Draft"}}]

    with pytest.raises(JobError) as error:
        layer_generation.generate_layers(conn, job, None, call=response)
    assert error.value.code == "WORKER_LOST"
    assert conn.execute("select document->'layers' from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone() == ([],)


def test_worker_waits_for_complete_response_before_applying_layers(conn, monkeypatch):
    job, revision, run = enqueue_scene(conn, monkeypatch)
    plan = [
        {"id": "title", "kind": "text", "name": "Title"},
        {"id": "effect", "kind": "effect", "name": "Title motion"},
        {"id": "caption", "kind": "text", "name": "Caption"},
    ]
    manual = {"id": "manual", "kind": "text", "name": "Manual edit", "text": "Kept"}

    def response(_key, _prompt):
        yield {"type": "plan", "slots": plan}
        yield {"type": "layer", "layer": {"id": "effect", "kind": "effect", "effect": "rise", "targetId": "title"}}
        with new_conn() as observer:
            doc, pending = observer.execute("select document,pending from hyperframe_layer_scenes where revision_id=%s",
                                            (revision,)).fetchone()
            assert doc["layers"] == [] and pending == []
            doc["layers"].append(manual)
            observer.execute("update hyperframe_layer_scenes set document=%s,edit_version=edit_version+1 where revision_id=%s",
                             (Jsonb(doc), revision))
        yield {"type": "layer", "layer": {"id": "title", "kind": "text", "text": "Draft"}}

    with pytest.raises(JobError) as error:
        layer_generation.generate_layers(conn, job, None, call=response)
    assert error.value.code == "DRAFT_VALIDATION_FAILED"
    settle_hyperframe_job_failure(conn, job.type, job.payload, error.value.code, str(error.value))
    conn.commit()
    working, pending, state = conn.execute("select document,pending,state from hyperframe_layer_scenes where revision_id=%s",
                                          (revision,)).fetchone()
    assert working["layers"][0] == manual
    assert [item["id"] for item in working["layers"]] == ["manual", "title", "effect"]
    assert [(item["id"], item["status"]) for item in pending] == [("caption", "failed")]
    assert state == "failed"
    outcome, slots = conn.execute("select outcome,slots from hyperframe_layer_run_attempts where run_id=%s", (run,)).fetchone()
    assert outcome == "failed"
    assert next(item for item in slots if item["id"] == "caption")["state"] == "failed"


def test_resumed_brief_keeps_edited_instance_and_title(conn, monkeypatch):
    from tests.test_brief_planner import REQUEST, run_brief
    from tests.test_recurring_art import shoe_records

    brief, intent, board = shoe_records()
    board["scenes"] = board["scenes"][:2]
    board["scenes"][0]["titleQuote"] = "Sepatu baru"
    request = {**REQUEST, "prompt": brief + ' Judul “Sepatu baru”.'}
    def start_legacy_run(conn, job, storage, *, call):
        run, _, document, _, starter, _, ordinal = layer_generation.load_run(conn, job)
        received = layer_generation.generate_storyboard(conn, job, run, document, starter, ordinal, [],
                                                        call(None, ""), ["Inter"])
        layer_generation.finish_generation(conn, job, run, received)

    with monkeypatch.context() as legacy:
        legacy.setattr(layer_generation, "generate_layers", start_legacy_run)
        (doc, state), error, calls = run_brief(conn, legacy, [[intent, board, {"type": "scene", "id": "pair",
                                                                           "headline": "First draft"}]], request)
    assert error.code == "DRAFT_VALIDATION_FAILED" and state == "failed" and len(calls) == 1
    frozen, revision, project = conn.execute("select request, revision_id, project_id from hyperframe_layer_runs").fetchone()
    pending, = conn.execute("select pending from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()
    assert [slot["id"] for slot in pending] == ["scene-lift-title"]
    layers = {layer["id"]: layer for layer in doc["layers"]}
    assert layers["scene-pair-title"]["text"] == "Sepatu baru"
    layers["scene-pair-title"]["text"] = "Manual title"
    layers["scene-pair-right"]["color"] = "#101088"
    resume = {**frozen, "slots": [slot["draft"] for slot in pending], "resumeSceneIds": ["lift"]}
    run, = conn.execute("""insert into hyperframe_layer_runs(id,revision_id,project_id,ordinal,request)
        values (gen_random_uuid(),%s,%s,2,%s) returning id""", (revision, project, Jsonb(resume))).fetchone()
    pending = [{**slot, "status": "pending", "runId": str(run)} for slot in pending]
    conn.execute("""update hyperframe_layer_scenes set document=%s,pending=%s,touched_layers=%s,
        edit_version=edit_version+1 where revision_id=%s""",
        (Jsonb(doc), Jsonb(pending), Jsonb(["scene-pair-title", "scene-pair-right"]), revision))
    conn.execute("""insert into jobs(type,project_id,user_id,payload) select 'hyperframes_layers',id,user_id,%s
        from projects where id=%s""", (Jsonb({"revision_id": str(revision), "run_id": str(run)}), project))
    conn.commit()
    job = claim_job(conn, "brief-resume", ("hyperframes_layers",))
    monkeypatch.setattr(layer_generation, "hyperframe_provider", lambda: object())

    def remaining(_key, prompt):
        assert '"remainingScenes": [{"id": "lift"' in prompt
        yield {"type": "scene", "id": "lift", "headline": "Take off"}

    layer_generation.generate_layers(conn, job, None, call=remaining)
    done, state, pending = conn.execute("select document,state,pending from hyperframe_layer_scenes").fetchone()
    assert state == "ready" and not pending
    result = {item["id"]: item for item in done["layers"]}
    assert len(result) == len(done["layers"])
    assert result["scene-pair-title"]["text"] == "Manual title"
    assert result["scene-lift-title"]["text"] == "Take off"
    assert result["scene-pair-right"]["color"] == "#101088"
    assert result["scene-lift-right"]["color"] == "#cc4422"


def test_prepared_effect_stays_unpublished_if_its_target_fails(conn, monkeypatch):
    job, revision, run = enqueue_scene(conn, monkeypatch)

    def interrupted(_key, _prompt):
        yield {"type": "plan", "slots": [{"id": "title", "kind": "text"}, {"id": "effect", "kind": "effect"}]}
        yield {"type": "layer", "layer": {"id": "effect", "kind": "effect", "effect": "bounce", "targetId": "title"}}

    with pytest.raises(JobError, match="Beberapa lapisan belum selesai"):
        layer_generation.generate_layers(conn, job, None, call=interrupted)
    settle_hyperframe_job_failure(conn, job.type, job.payload, "DRAFT_VALIDATION_FAILED", "Interrupted")
    conn.commit()
    document, pending = conn.execute("select document,pending from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()
    assert document["layers"] == []
    assert {item["id"]: item["status"] for item in pending} == {"title": "failed", "effect": "failed"}
    assert next(item for item in pending if item["id"] == "effect")["prepared"]["targetId"] == "title"
    slots, ready_count = conn.execute("select slots,ready_count from hyperframe_layer_run_attempts where run_id=%s", (run,)).fetchone()
    assert ready_count == 0
    assert [(item["id"], item["state"]) for item in slots] == [("title", "failed"), ("effect", "failed")]


def test_invalid_middle_layer_keeps_its_slot_and_publishes_later_layers(conn, monkeypatch):
    job, revision, run = enqueue_scene(conn, monkeypatch)
    def response(_key, _prompt):
        yield {"type": "plan", "slots": [{"id": key, "kind": "text"} for key in ("first", "bad", "last")]}
        yield {"type": "layer", "layer": {"id": "first", "text": "First"}}
        yield {"type": "invalid_record"}
        yield {"type": "layer", "layer": {"id": "bad", "x": 200}}
        yield {"type": "layer", "layer": {"id": "last", "text": "Last"}}
        yield {"type": "done"}

    with pytest.raises(JobError) as failure:
        layer_generation.generate_layers(conn, job, None, call=response)
    assert failure.value.code == "DRAFT_VALIDATION_FAILED"
    conn.rollback()
    settle_hyperframe_job_failure(conn, job.type, job.payload, failure.value.code, "Interrupted")
    conn.commit()
    document, pending = conn.execute(
        "select document,pending from hyperframe_layer_scenes where revision_id=%s", (revision,)
    ).fetchone()
    assert [layer["id"] for layer in document["layers"]] == ["first", "last"]
    assert [(slot["id"], slot["status"]) for slot in pending] == [("bad", "failed")]
    telemetry = conn.execute("""select first_plan_at,first_layer_at,rejected_records
        from hyperframe_layer_run_attempts where run_id=%s""", (run,)).fetchone()
    assert telemetry[0] <= telemetry[1] and telemetry[2] == 2


@pytest.mark.parametrize("newer", [False, True])
def test_group_prompt_publishes_one_scoped_result_and_respects_a_newer_member_prompt(conn, monkeypatch, newer):
    job, revision, run = enqueue_scene(conn, monkeypatch)
    group = {"id": "starter", "name": "Starter", "styleId": "takeaway", "presentation": "grouped",
             "start": 0, "end": 300, "x": 0, "y": 0, "scale": 1, "opacity": 1, "hidden": False}
    layers = [layer_generation.normalize_layer(
        {"id": key, "kind": kind}, {"id": key, "kind": kind, "groupId": parent}, 300, [], ["Inter"], set())
        for key, kind, parent in (("base", "background", "starter"), ("title", "text", "starter"), ("other", "text", None))]
    document = {"version": 1, "output": {"width": 1080, "height": 1080, "duration": 10, "fps": 30},
                "groups": [group], "layers": layers}
    conn.execute("update hyperframe_layer_scenes set document=%s where revision_id=%s", (Jsonb(document), revision))
    conn.execute("""update hyperframe_layer_runs set request=%s,target_id='starter' where id=%s""",
                 (Jsonb({"mode": "change", "targetId": "starter", "groupId": "starter", "slots": layers[:2]}), run))
    # This fixture replaces the pending scene with an edit of an existing video.
    conn.execute("update generation_usage set is_video=false where run_id=%s", (run,))
    conn.execute("""insert into generation_usage(run_id,owner_id,origin,period,is_video,status,version,token_limit)
        select gen_random_uuid(),owner_id,origin,period,true,'done',version,token_limit
        from generation_usage where run_id=%s""", (run,))
    conn.commit()

    def response(_key, prompt):
        assert 'Return one group record: {"type":"group"' in prompt
        assert "Background layer." in prompt and "Text layer." in prompt and "Image layer." not in prompt
        if newer:
            with new_conn() as writer:
                writer.execute("""insert into hyperframe_layer_runs (id,revision_id,project_id,ordinal,target_id,request)
                    values (gen_random_uuid(),%s,%s,2,'title','{"mode":"change"}')""", (revision, job.project_id))
        yield {"type": "group", "patches": [
            {"id": "base", "patch": {"color": "#000099"}}, {"id": "title", "patch": {"text": "Ice floats"}},
        ]}

    layer_generation.generate_layers(conn, job, None, call=response)
    saved, suggestions, version = conn.execute("select document,suggestions,edit_version from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()
    assert conn.execute("select first_text_at is not null and luna_estimate_at is null from hyperframe_layer_run_attempts where run_id=%s",
                        (run,)).fetchone() == (True,)
    assert len(suggestions) == 1
    assert saved["layers"][2] == layers[2]
    if newer:
        assert version == 0
        assert saved["layers"] == layers
        assert [change["layer"]["id"] for change in suggestions[0]["changes"]] == ["base"]
    else:
        assert version == 1
        assert saved["layers"][0]["color"] == "#000099"
        assert saved["layers"][1]["text"] == "Ice floats"
        assert suggestions[0]["applied"] is True


def test_module_plan_instantiates_authored_layout_and_content(conn, monkeypatch):
    job, revision, run = enqueue_scene(conn, monkeypatch)
    group = {"id": "template-style", "name": "Kinetic Title", "styleId": "kinetic-title", "presentation": "grouped",
             "start": 0, "end": 120, "x": 0, "y": 0, "scale": 1, "opacity": 1, "hidden": False}
    title = layer_generation.normalize_layer({"id": "template-title", "kind": "text", "text": "Sample"},
        {"id": "template-title", "kind": "text", "start": 0, "end": 120, "groupId": group["id"]}, 300, [], ["Inter"], set())
    accent = layer_generation.normalize_layer({"id": "template-line", "kind": "shape"},
        {"id": "template-line", "kind": "shape", "start": 0, "end": 120, "groupId": group["id"]}, 300, [], ["Inter"], set())
    catalog = {"version": 1, "entries": [{"id": "kinetic-title", "description": "Title", "group": group,
                "layers": [accent, title]}]}
    request = {"mode": "scene", "prompt": "Explain why ice floats", "slots": [], "moduleCatalog": catalog}
    conn.execute("update hyperframe_layer_runs set request=%s where id=%s", (Jsonb(request), run))
    conn.commit()

    def response(_key, prompt):
        assert "kinetic-title" in prompt
        yield {"type": "plan", "modules": [{"id": "opener", "module": "kinetic-title", "start": 30, "end": 150}]}
        with new_conn() as observer:
            before, pending = observer.execute("select document,pending from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()
            assert before["layers"] == [] and pending == []
        yield {"type": "layer", "layer": {"id": "m-opener-title", "text": "Why Ice Floats"}}

    layer_generation.generate_layers(conn, job, None, call=response)
    document = conn.execute("select document from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()[0]
    assert document["groups"][0]["id"] == "m-opener-style"
    assert document["layers"][1]["id"] == "m-opener-title"
    assert document["layers"][1]["text"] == "Why Ice Floats"
    assert document["layers"][1]["start"] == 30 and document["layers"][1]["end"] == 150


def test_scoped_text_edit_publishes_a_patch_without_reading_unrelated_assets(conn, monkeypatch):
    user = conn.execute("insert into auth.users (email) values ('scoped@example.test') returning id").fetchone()[0]
    conn.execute("insert into profiles (user_id) values (%s)", (user,))
    project = conn.execute("insert into projects (user_id,kind,title) values (%s,'hyperframes','Scoped') returning id", (user,)).fetchone()[0]
    conn.execute("insert into hyperframe_projects (project_id) values (%s)", (project,))
    draft = {"styleProfileId": "doorless-swiss-kinetic"}
    revision = conn.execute("insert into hyperframe_revisions (project_id,number,input) values (%s,1,%s) returning id",
                            (project, Jsonb(draft))).fetchone()[0]
    title = layer_generation.normalize_layer(
        {"id": "title", "text": "First", "hidden": True}, {"id": "title", "kind": "text", "start": 30, "end": 180},
        300, [], ["Inter"], set(),
    )
    other = {**title, "id": "unrelated", "text": "Unrelated long caption"}
    document = {"version": 1, "output": {"width": 1080, "height": 1080, "duration": 10, "fps": 30},
                "groups": [], "layers": [title, other]}
    conn.execute("insert into hyperframe_layer_scenes (revision_id,project_id,document) values (%s,%s,%s)", (revision, project, Jsonb(document)))
    request = {"mode": "change", "targetId": "title", "slots": [title], "expected": title, "prompt": "Update the wording",
               "refinePrompts": False}
    run = conn.execute("""insert into hyperframe_layer_runs (id,revision_id,project_id,ordinal,target_id,request)
        values (gen_random_uuid(),%s,%s,1,'title',%s) returning id""", (revision, project, Jsonb(request))).fetchone()[0]
    conn.execute("update hyperframe_layer_scenes set pending=%s where revision_id=%s",
                 (Jsonb([{"id": "title", "kind": "text", "status": "pending", "runId": str(run)}]), revision))
    payload = {"revision_id": str(revision), "run_id": str(run)}
    conn.execute("insert into jobs (type,user_id,project_id,payload) values ('hyperframes_layers',%s,%s,%s)", (user, project, Jsonb(payload)))
    conn.commit()
    job = claim_job(conn, "fixture", ("hyperframes_layers",))
    assert job
    monkeypatch.setattr(layer_generation, "hyperframe_provider", lambda: object())

    def forbid_asset_reads(*_args, asset_ids=None):
        assert asset_ids == set()
        return []

    monkeypatch.setattr(layer_generation, "prepare_inputs", forbid_asset_reads)

    def response(_key, prompt):
        assert "Unrelated long caption" not in prompt
        assert "Text layer." not in prompt
        assert "Apply the instruction directly" in prompt
        data = json.loads(prompt.split("REQUEST_DATA:\n", 1)[1])
        assert data["selectedStyle"]["id"] == draft["styleProfileId"]
        yield {"type": "layer", "layer": {"id": "title", "patch": {"text": "Updated headline"}}}

    layer_generation.generate_layers(conn, job, None, call=response)
    with new_conn() as observer:
        saved, suggestions = observer.execute("select document,suggestions from hyperframe_layer_scenes where revision_id=%s",
                                              (revision,)).fetchone()
        assert saved["layers"] == [{**title, "text": "Updated headline"}, other]
        assert suggestions[0]["applied"] is True
        assert observer.execute("""select outcome,ready_count,first_text_at is not null and luna_estimate_at is null
            from hyperframe_layer_run_attempts where run_id=%s""", (run,)).fetchone() == ("completed", 1, True)
