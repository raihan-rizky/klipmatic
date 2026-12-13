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


def test_layer_checkpoints_publish_live_and_keep_manual_edits_after_interruption(conn, monkeypatch):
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
        yield {"type": "layer", "layer": {"id": "title", "kind": "text", "text": "Draf"}}
        with new_conn() as observer:
            working, pending = observer.execute("select document,pending from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()
            assert [item["id"] for item in working["layers"]] == ["title", "effect"]
            assert {item["id"] for item in pending} == {"bg", "caption"}
            working["layers"][0]["text"] = "Edit manual"
            observer.execute("update hyperframe_layer_scenes set document=%s,edit_version=edit_version+1,sequence=sequence+1 where revision_id=%s",
                             (Jsonb(working), revision))
        yield {"type": "layer", "layer": {"id": "bg", "kind": "background"}}

    with pytest.raises(JobError, match="Beberapa lapisan belum selesai"):
        layer_generation.generate_layers(conn, job, None, call=stream)
    settle_hyperframe_job_failure(conn, job.type, payload, "LAYER_STREAM_INCOMPLETE", "Coba lagi")
    conn.commit()
    working, pending, state = conn.execute("select document,pending,state from hyperframe_layer_scenes where revision_id=%s", (revision,)).fetchone()
    assert [item["id"] for item in working["layers"]] == ["bg", "title", "effect"]
    assert working["layers"][1]["text"] == "Edit manual"
    assert [(item["id"], item["status"]) for item in pending] == [("caption", "failed")]
    assert state == "failed"
    assert conn.execute("select count(*) from jobs where type in ('hyperframes_export','hyperframes_render')").fetchone()[0] == 0
