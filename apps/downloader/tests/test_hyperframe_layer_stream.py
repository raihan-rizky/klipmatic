import json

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
    def response(request):
        body = json.loads(request.content)
        assert body["stream"] is True
        assert "response_format" not in body
        records = [
            {"choices": [{"delta": {"reasoning_content": "private"}}]},
            {"choices": [{"delta": {"content": '{"type":"done"}\n'}}]},
        ]
        sse = "".join(f"data: {json.dumps(item)}\n\n" for item in records) + "data: [DONE]\n\n"
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, text=sse)

    key = ApiKeyRecord("demo", "openai_compat", "https://example.test/v1", "cx/gpt-6-luna", "fixture")
    with httpx.Client(transport=httpx.MockTransport(response)) as client:
        assert list(provider_records(key, "Layer prompt", http=client)) == [{"type": "done"}]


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


def test_scoped_text_edit_publishes_a_patch_without_reading_unrelated_assets(conn, monkeypatch):
    user = conn.execute("insert into auth.users (email) values ('scoped@example.test') returning id").fetchone()[0]
    conn.execute("insert into profiles (user_id) values (%s)", (user,))
    project = conn.execute("insert into projects (user_id,kind,title) values (%s,'hyperframes','Scoped') returning id", (user,)).fetchone()[0]
    conn.execute("insert into hyperframe_projects (project_id) values (%s)", (project,))
    revision = conn.execute("insert into hyperframe_revisions (project_id,number,input) values (%s,1,'{}') returning id", (project,)).fetchone()[0]
    title = layer_generation.normalize_layer(
        {"id": "title", "text": "First", "hidden": True}, {"id": "title", "kind": "text", "start": 30, "end": 180},
        300, [], ["Inter"], set(),
    )
    other = {**title, "id": "unrelated", "text": "Unrelated long caption"}
    document = {"version": 1, "output": {"width": 1080, "height": 1080, "duration": 10, "fps": 30},
                "groups": [], "layers": [title, other]}
    conn.execute("insert into hyperframe_layer_scenes (revision_id,project_id,document) values (%s,%s,%s)", (revision, project, Jsonb(document)))
    request = {"mode": "change", "targetId": "title", "slots": [title], "expected": title, "prompt": "Update the wording"}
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
        yield {"type": "layer", "layer": {"id": "title", "patch": {"text": "Updated headline"}}}

    layer_generation.generate_layers(conn, job, None, call=stream)
    with new_conn() as observer:
        saved, suggestions = observer.execute("select document,suggestions from hyperframe_layer_scenes where revision_id=%s",
                                              (revision,)).fetchone()
        assert saved["layers"] == [{**title, "text": "Updated headline"}, other]
        assert suggestions[0]["applied"] is True
        assert observer.execute("select outcome,ready_count from hyperframe_layer_run_attempts where run_id=%s",
                                (run,)).fetchone() == ("completed", 1)
