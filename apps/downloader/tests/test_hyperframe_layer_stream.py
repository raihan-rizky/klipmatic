import asyncio
import json
from dataclasses import replace

import httpx
import pytest
from psycopg.types.json import Jsonb

from app.crypto import ApiKeyRecord
from app.errors import JobError
from app.hyperframes import layer_generation
from app.hyperframes.layer_stream import provider_records, records
from app.queue import claim_job, settle_hyperframe_job_failure
from tests.conftest import new_conn


def test_releases_a_complete_layer_before_asking_for_the_next_chunk():
    def chunks():
        yield '{"type":"layer",'
        yield '"layer":{"id":"title"}}\n'
        reached_second.append(True)
        yield '{"type":"layer","layer":{"id":"later"}}\n'

    reached_second = []
    stream = records(chunks())
    assert next(stream)["layer"]["id"] == "title"
    assert reached_second == []
    assert next(stream)["layer"]["id"] == "later"


def test_openai_compat_stream_publishes_content_instead_of_reasoning():
    seen = []

    def response(request):
        body = json.loads(request.content)
        assert body["stream"] is True
        assert body["reasoning_effort"] == "medium"
        assert body["stream_options"]["include_usage"]
        assert body["max_tokens"] == 2048
        assert "response_format" not in body
        assert request.extensions["timeout"]["read"] == 600
        assert request.extensions["timeout"]["connect"] == 12
        records = [
            {"choices": [{"delta": {"reasoning_content": "private"}}]},
            {"choices": [{"delta": {"content": '{"type":"done"}\n'}}]},
            {"choices": [], "usage": {"prompt_tokens": 20, "completion_tokens": 30, "total_tokens": 50}},
        ]
        sse = "".join(f"data: {json.dumps(item)}\n\n" for item in records) + "data: [DONE]\n\n"
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, text=sse)

    key = ApiKeyRecord("demo", "openai_compat", "https://example.test/v1", "cx/gpt-6-luna", "fixture")
    usage = []
    stream = provider_records(key, "Layer prompt", effort="medium", on_text=lambda: seen.append("text"),
                              output_limit=2048, on_usage=usage.append, transport=httpx.MockTransport(response))
    assert next(stream) == {"type": "done"}
    stream.close()
    assert usage == [50]
    assert seen == ["text"]


def test_response_deadline_interrupts_a_stalled_read_after_publishing_a_record():
    closed = []

    class StalledStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            first = {"choices": [{"delta": {"content": '{"type":"plan"}\n'}}]}
            yield f"data: {json.dumps(first)}\n\n".encode()
            await asyncio.sleep(2)
            yield b'data: [DONE]\n\n'

        async def aclose(self):
            closed.append(True)

    def response(request):
        assert request.extensions["timeout"]["read"] == 90
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, stream=StalledStream())

    key = ApiKeyRecord("demo", "openai_compat", "https://example.test/v1", "cx/gpt-6-luna", "fixture")
    stream = provider_records(key, "Layer prompt", idle_seconds=90, response_seconds=0.5,
                              transport=httpx.MockTransport(response))
    assert next(stream) == {"type": "plan"}
    with pytest.raises(JobError, match="Waktu respons model habis") as error:
        next(stream)
    assert error.value.code == "LAYER_STREAM_INCOMPLETE"
    assert closed == [True]


def test_records_recovers_at_an_ndjson_boundary():
    events = list(records(['{"type":"plan"}\nbroken\n{"type":"layer","layer":{"id":"later"}}']))
    assert events[1]["type"] == "invalid_record"
    assert events[2]["layer"]["id"] == "later"


def enqueue_stream_scene(conn, monkeypatch):
    user = conn.execute("insert into auth.users (email) values ('stream@example.test') returning id").fetchone()[0]
    conn.execute("insert into profiles (user_id) values (%s)", (user,))
    project = conn.execute("insert into projects (user_id,kind,title) values (%s,'hyperframes','Stream') returning id", (user,)).fetchone()[0]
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


def test_estimate_is_visible_before_layers_and_keeps_the_first_valid_range(conn, monkeypatch):
    job, revision, run = enqueue_stream_scene(conn, monkeypatch)
    conn.execute("update jobs set worker_deadline_at=clock_timestamp()+interval '45 seconds' where id=%s", (job.id,))
    conn.commit()

    def stream(_key, prompt):
        assert prompt.startswith('Begin the NDJSON response with {"type":"estimate"')
        for lower, upper in [(True, 8), (4.5, 8), (8, 4), (2, 120), (3, 8), (4, 9)]:
            yield {"type": "estimate", "lowerSeconds": lower, "upperSeconds": upper}
        with new_conn() as observer:
            interval = observer.execute("""select extract(epoch from luna_lower_at-luna_estimate_at),
                extract(epoch from luna_upper_at-luna_estimate_at), slots
                from hyperframe_layer_run_attempts where run_id=%s and attempt=%s""", (run, job.attempts)).fetchone()
            assert interval == (3, 8, None)
        yield {"type": "plan", "slots": [{"id": "card", "name": "Card", "kind": "shape", "start": 0, "end": 90}]}
        yield {"type": "layer", "layer": {"id": "card", "kind": "shape"}}

    layer_generation.generate_layers(conn, job, None, call=stream)
    state, document = conn.execute("select state,document from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()
    assert state == "ready"
    assert [layer["id"] for layer in document["layers"]] == ["card"]


def test_a_worker_that_lost_its_claim_cannot_publish_an_estimate(conn, monkeypatch):
    job, _, run = enqueue_stream_scene(conn, monkeypatch)
    with pytest.raises(JobError) as failure:
        layer_generation.record_luna_estimate(conn, replace(job, attempts=job.attempts + 1), {
            "lowerSeconds": 3, "upperSeconds": 8,
        })
    assert failure.value.code == "WORKER_LOST"
    assert conn.execute("select luna_estimate_at from hyperframe_layer_run_attempts where run_id=%s",
                        (run,)).fetchone()[0] is None


def test_layer_checkpoints_publish_live_and_keep_manual_edits_after_interruption(conn, monkeypatch):
    job, revision, run = enqueue_stream_scene(conn, monkeypatch)
    plan = [
        {"id": "bg", "kind": "background", "name": "Latar"},
        {"id": "title", "kind": "text", "name": "Judul"},
        {"id": "effect", "kind": "effect", "name": "Efek judul"},
        {"id": "caption", "kind": "text", "name": "Keterangan"},
    ]

    def stream(_key, _prompt):
        yield {"type": "plan", "version": 1, "slots": plan}
        yield {"type": "layer", "layer": {"id": "effect", "kind": "effect", "effect": "rise", "targetId": "title"}}
        with new_conn() as observer:
            working, pending = observer.execute("select document,pending from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()
            assert working["layers"] == []
            assert next(item for item in pending if item["id"] == "effect")["status"] == "pending"
            slots, count = observer.execute("select slots,ready_count from hyperframe_layer_run_attempts where run_id=%s",
                                            (run,)).fetchone()
            assert count == 0
            assert next(item for item in slots if item["id"] == "effect")["dependencyId"] == "title"
        yield {"type": "layer", "layer": {"id": "title", "kind": "text", "text": "Draf"}}
        with new_conn() as observer:
            working, pending = observer.execute("select document,pending from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()
            assert [item["id"] for item in working["layers"]] == ["title", "effect"]
            assert {item["id"] for item in pending} == {"bg", "caption"}
            slots, count, first_ready = observer.execute("""select slots,ready_count,first_ready_at
                from hyperframe_layer_run_attempts where run_id=%s""", (run,)).fetchone()
            assert [(item["id"], item["state"]) for item in slots] == [
                ("bg", "pending"), ("title", "ready"), ("effect", "ready"), ("caption", "pending"),
            ]
            assert count == 2 and first_ready is not None
            working["layers"][0]["text"] = "Edit manual"
            observer.execute("update hyperframe_layer_scenes set document=%s,edit_version=edit_version+1,sequence=sequence+1 where revision_id=%s",
                             (Jsonb(working), revision))
        yield {"type": "layer", "layer": {"id": "bg", "kind": "background"}}

    with pytest.raises(JobError, match="Beberapa lapisan belum selesai"):
        layer_generation.generate_layers(conn, job, None, call=stream)
    settle_hyperframe_job_failure(conn, job.type, job.payload, "LAYER_STREAM_INCOMPLETE", "Coba lagi")
    conn.commit()
    working, pending, state = conn.execute("select document,pending,state from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()
    assert [item["id"] for item in working["layers"]] == ["bg", "title", "effect"]
    assert working["layers"][1]["text"] == "Edit manual"
    assert [(item["id"], item["status"]) for item in pending] == [("caption", "failed")]
    assert state == "failed"
    outcome, slots = conn.execute("select outcome,slots from hyperframe_layer_run_attempts where run_id=%s", (run,)).fetchone()
    assert outcome == "failed"
    assert next(item for item in slots if item["id"] == "caption")["state"] == "failed"
    assert conn.execute("select count(*) from jobs where type in ('hyperframes_export','hyperframes_render')").fetchone()[0] == 0


def test_resumed_brief_keeps_edited_instance_and_title(conn, monkeypatch):
    from tests.test_brief_planner import REQUEST, run_brief
    from tests.test_recurring_art import shoe_records

    brief, intent, board = shoe_records()
    board["scenes"] = board["scenes"][:2]
    board["scenes"][0]["titleQuote"] = "Sepatu baru"
    request = {**REQUEST, "prompt": brief + ' Judul “Sepatu baru”.'}
    (doc, state), error, calls = run_brief(conn, monkeypatch, [[intent, board, {"type": "scene", "id": "pair",
                                                                               "headline": "First draft"}]], request)
    assert error.code == "LAYER_STREAM_INCOMPLETE" and state == "failed" and len(calls) == 1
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
    job, revision, run = enqueue_stream_scene(conn, monkeypatch)

    def interrupted(_key, _prompt):
        yield {"type": "plan", "slots": [{"id": "title", "kind": "text"}, {"id": "effect", "kind": "effect"}]}
        yield {"type": "layer", "layer": {"id": "effect", "kind": "effect", "effect": "bounce", "targetId": "title"}}

    with pytest.raises(JobError, match="Beberapa lapisan belum selesai"):
        layer_generation.generate_layers(conn, job, None, call=interrupted)
    settle_hyperframe_job_failure(conn, job.type, job.payload, "LAYER_STREAM_INCOMPLETE", "Interrupted")
    conn.commit()
    document, pending = conn.execute("select document,pending from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()
    assert document["layers"] == []
    assert {item["id"]: item["status"] for item in pending} == {"title": "failed", "effect": "failed"}
    assert next(item for item in pending if item["id"] == "effect")["prepared"]["targetId"] == "title"
    slots, ready_count = conn.execute("select slots,ready_count from hyperframe_layer_run_attempts where run_id=%s", (run,)).fetchone()
    assert ready_count == 0
    assert [(item["id"], item["state"]) for item in slots] == [("title", "failed"), ("effect", "failed")]


def test_invalid_middle_layer_keeps_its_slot_and_publishes_later_layers(conn, monkeypatch):
    job, revision, run = enqueue_stream_scene(conn, monkeypatch)
    def stream(_key, _prompt):
        yield {"type": "plan", "slots": [{"id": key, "kind": "text"} for key in ("first", "bad", "last")]}
        yield {"type": "layer", "layer": {"id": "first", "text": "First"}}
        yield {"type": "invalid_record"}
        yield {"type": "layer", "layer": {"id": "bad", "x": 200}}
        yield {"type": "layer", "layer": {"id": "last", "text": "Last"}}
        yield {"type": "done"}

    with pytest.raises(JobError) as failure:
        layer_generation.generate_layers(conn, job, None, call=stream)
    assert failure.value.code == "LAYER_STREAM_INCOMPLETE"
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
    job, revision, run = enqueue_stream_scene(conn, monkeypatch)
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

    def stream(_key, prompt):
        assert 'After the estimate, return one NDJSON record: {"type":"group"' in prompt
        assert "Background layer." in prompt and "Text layer." in prompt and "Image layer." not in prompt
        if newer:
            with new_conn() as writer:
                writer.execute("""insert into hyperframe_layer_runs (id,revision_id,project_id,ordinal,target_id,request)
                    values (gen_random_uuid(),%s,%s,2,'title','{"mode":"change"}')""", (revision, job.project_id))
        yield {"type": "estimate", "lowerSeconds": 4, "upperSeconds": 12}
        yield {"type": "group", "patches": [
            {"id": "base", "patch": {"color": "#000099"}}, {"id": "title", "patch": {"text": "Ice floats"}},
        ]}

    layer_generation.generate_layers(conn, job, None, call=stream)
    saved, suggestions, version = conn.execute("select document,suggestions,edit_version from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()
    assert conn.execute("select luna_estimate_at is not null from hyperframe_layer_run_attempts where run_id=%s",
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


def test_module_plan_instantiates_authored_layout_then_streams_content(conn, monkeypatch):
    job, revision, run = enqueue_stream_scene(conn, monkeypatch)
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

    def stream(_key, prompt):
        assert "kinetic-title" in prompt
        yield {"type": "estimate", "lowerSeconds": 5, "upperSeconds": 14}
        yield {"type": "plan", "modules": [{"id": "opener", "module": "kinetic-title", "start": 30, "end": 150}]}
        with new_conn() as observer:
            before, pending = observer.execute("select document,pending from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()
            assert [item["id"] for item in before["layers"]] == ["m-opener-line"]
            assert [item["id"] for item in pending] == ["m-opener-title"]
        yield {"type": "layer", "layer": {"id": "m-opener-title", "text": "Why Ice Floats"}}

    layer_generation.generate_layers(conn, job, None, call=stream)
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

    def stream(_key, prompt):
        assert "Unrelated long caption" not in prompt
        assert "Text layer." not in prompt
        assert "Apply the instruction directly" in prompt
        data = json.loads(prompt.split("REQUEST_DATA:\n", 1)[1])
        assert data["selectedStyle"]["id"] == draft["styleProfileId"]
        yield {"type": "estimate", "lowerSeconds": 2, "upperSeconds": 6}
        yield {"type": "layer", "layer": {"id": "title", "patch": {"text": "Updated headline"}}}

    layer_generation.generate_layers(conn, job, None, call=stream)
    with new_conn() as observer:
        saved, suggestions = observer.execute("select document,suggestions from hyperframe_layer_scenes where revision_id=%s",
                                              (revision,)).fetchone()
        assert saved["layers"] == [{**title, "text": "Updated headline"}, other]
        assert suggestions[0]["applied"] is True
        assert observer.execute("""select outcome,ready_count,luna_estimate_at is not null
            from hyperframe_layer_run_attempts where run_id=%s""", (run,)).fetchone() == ("completed", 1, True)
