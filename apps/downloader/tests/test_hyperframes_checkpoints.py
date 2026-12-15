import hashlib
import json
import uuid

import pytest

from app.errors import JobError
from app.hyperframes.generation import generate_revision
from app.providers.llm import _request
from app.queue import claim_job

OUTPUT = {"width": 1080, "height": 1920, "fps": 30, "duration": 15}
VALID = json.dumps({"version": 1, "files": {"index.html": "<html>saved</html>"}, "output": OUTPUT})


@pytest.fixture
def conn(legacy_conn):
    return legacy_conn


class MemoryStorage:
    def __init__(self):
        self.objects = {}

    def put_bytes(self, key, data, _mime):
        self.objects[key] = data

    def get_bytes(self, key):
        return self.objects[key]

    def exists(self, key):
        return key in self.objects


def setup_job(conn, monkeypatch):
    monkeypatch.setenv("HYPERFRAMES_9ROUTER_API_KEY", "fixture-router")
    monkeypatch.setenv("HYPERFRAMES_9ROUTER_BASE_URL", "http://router.test/v1")
    user = str(uuid.uuid4())
    conn.execute("insert into profiles (user_id) values (%s)", (user,))
    project = str(conn.execute("insert into projects (user_id, kind, title) values (%s, 'hyperframes', 'Test') returning id", (user,)).fetchone()[0])
    conn.execute("insert into hyperframe_projects (project_id) values (%s)", (project,))
    revision = str(conn.execute("insert into hyperframe_revisions (project_id, number, input) values (%s, 1, %s::jsonb) returning id", (project, json.dumps({"prompt": "A moving title", "starterId": None, "output": OUTPUT, "assetIds": [], "baseRevisionId": None}))).fetchone()[0])
    conn.execute("update hyperframe_projects set active_revision_id = %s where project_id = %s", (revision, project))
    conn.execute("insert into jobs (type, payload, user_id, project_id) values ('hyperframes_generate', %s::jsonb, %s, %s)", (json.dumps({"revision_id": revision, "stage_key": "generation-0", "attempt": 0}), user, project))
    conn.commit()
    return claim_job(conn, "generator", ("hyperframes_generate",)), revision


def test_shared_router_rejection_is_recorded_once(conn, monkeypatch):
    job, revision = setup_job(conn, monkeypatch)
    calls = []
    def reject(key, *_args, **_kwargs):
        calls.append(key.id)
        raise JobError("BYOK_INVALID", "rejected", terminal=True)
    with pytest.raises(JobError) as result:
        generate_revision(conn, job, MemoryStorage(), reject)
    assert result.value.code == "HYPERFRAMES_PROVIDER_UNAVAILABLE"
    assert calls == ["env:9router"]
    assert conn.execute("select status from hyperframe_generation_runs where revision_id=%s", (revision,)).fetchone()[0] == "failed"


def test_model_response_is_checkpointed_before_render_handoff(conn, monkeypatch):
    job, revision = setup_job(conn, monkeypatch)
    storage = MemoryStorage()
    calls = []
    generate_revision(conn, job, storage, lambda *_args, **_kwargs: calls.append(1) or VALID)
    assert calls == [1]
    version, digest = conn.execute("select prompt_version, input_hash from hyperframe_generation_runs where revision_id = %s", (revision,)).fetchone()
    assert version == "hyperframes-v1"
    assert len(digest) == 64
    assert conn.execute("select status from hyperframe_generation_runs where revision_id = %s", (revision,)).fetchone()[0] == "responded"
    assert conn.execute("select source_status from hyperframe_revisions where id = %s", (revision,)).fetchone()[0] == "validating"
    assert conn.execute("select count(*) from jobs where type = 'hyperframes_validate'").fetchone()[0] == 1
    assert conn.execute("select count(*) from jobs where type = 'hyperframes_render'").fetchone()[0] == 0
    assert any(key.endswith('.txt') for key in storage.objects)


@pytest.mark.parametrize("recovered", [False, True])
def test_a_dispatched_attempt_is_never_silently_billed_again(conn, monkeypatch, recovered):
    job, revision = setup_job(conn, monkeypatch)
    storage = MemoryStorage()
    key = f"hyperframes/{job.user_id}/{job.project_id}/{revision}/responses/0.txt"
    conn.execute("insert into hyperframe_generation_runs (revision_id, attempt, status, response_key) values (%s, 0, 'dispatched', %s)", (revision, key))
    conn.commit()
    calls = []
    if recovered:
        storage.objects[key] = VALID.encode()
        generate_revision(conn, job, storage, lambda *_a, **_k: calls.append(1))
        assert conn.execute("select source_status from hyperframe_revisions where id = %s", (revision,)).fetchone()[0] == "validating"
    else:
        with pytest.raises(JobError) as failure:
            generate_revision(conn, job, storage, lambda *_a, **_k: calls.append(1))
        assert failure.value.code == "GENERATION_UNCERTAIN"
    assert calls == []


def test_only_one_automatic_repair_is_queued(conn, monkeypatch):
    job, revision = setup_job(conn, monkeypatch)
    storage = MemoryStorage()
    requests = []

    def incomplete(key, prompt, *, settings):
        _, _, body = _request(key, prompt, settings)
        requests.append((body["model"], body.get("reasoning_effort")))
        return '{"broken":'

    generate_revision(conn, job, storage, incomplete)
    repair = claim_job(conn, "repair-worker", ("hyperframes_generate",))
    assert repair.payload["attempt"] == 1
    with pytest.raises(JobError) as failure:
        generate_revision(conn, repair, storage, incomplete)
    assert failure.value.code == "COMPOSITION_INVALID"
    assert requests == [("cx/gpt-6-luna", "max"), ("cx/gpt-6-luna", "max")]
    assert conn.execute("select count(*) from hyperframe_generation_runs where revision_id = %s", (revision,)).fetchone()[0] == 2
    assert conn.execute("select count(*) from jobs where type = 'hyperframes_generate'").fetchone()[0] == 2


def test_a_replaced_claim_cannot_write_or_call_the_provider(conn, monkeypatch):
    job, _ = setup_job(conn, monkeypatch)
    conn.execute("update jobs set locked_by = 'replacement', attempts = attempts + 1 where id = %s", (job.id,))
    conn.commit()
    storage = MemoryStorage()
    calls = []
    with pytest.raises(JobError) as failure:
        generate_revision(conn, job, storage, lambda *_a, **_k: calls.append(1))
    assert failure.value.code == "WORKER_LOST"
    assert calls == []
    assert storage.objects == {}
