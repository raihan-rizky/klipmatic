from __future__ import annotations

import hashlib
import json
import os
from collections.abc import Callable

import psycopg

from app.errors import JobError
from app.providers.llm import call_llm, GenerationSettings
from app.hyperframes.provider import hyperframe_provider
from app.queue import Job
from app.storage import Storage
from app.hyperframes.contract import validate_generation_response, bundle_hash
from app.hyperframes.inputs import prepare_inputs, tracked_write
from app.hyperframes.lease import assert_lease, LeaseHeartbeat
from app.hyperframes.prompt import build_prompt
from app.hyperframes.prompt import PROMPT_VERSION
from app.hyperframes.fonts import font_manifest


def queue_repair(conn: psycopg.Connection, job: Job, revision_id: str, attempt: int, diagnostics: str):
    if attempt >= 1:
        raise JobError("COMPOSITION_INVALID", "This revision could not be validated after one repair. Edit the prompt or retry generation.", terminal=True)
    assert_lease(conn, job)
    conn.execute("update hyperframe_revisions set repair_attempt = 1, source_status = 'generating', diagnostics = %s, updated_at = now() where id = %s and source_status <> 'ready'", (diagnostics[:1500], revision_id))
    conn.execute("insert into jobs (type, payload, user_id, project_id) values ('hyperframes_generate', %s::jsonb, %s, %s) on conflict do nothing", (json.dumps({"revision_id": revision_id, "stage_key": "generation-1", "attempt": 1}), job.user_id, job.project_id))
    conn.execute("update jobs set status = 'done', progress = 100, locked_at = null, locked_by = null, updated_at = now() where id = %s", (job.id,))
    conn.commit()


def generate_revision(conn: psycopg.Connection, job: Job, storage: Storage, call: Callable = call_llm):
    revision_id = job.payload["revision_id"]
    attempt = int(job.payload.get("attempt", 0))
    if attempt not in (0, 1):
        raise JobError("COMPOSITION_INVALID", "The generation attempt is invalid.", terminal=True)
    assert_lease(conn, job)
    row = conn.execute("""select r.input, r.starter, r.source_status, r.diagnostics, r.parent_revision_id, r.candidate_key
        from hyperframe_revisions r join projects p on p.id = r.project_id
        where r.id = %s and r.project_id = %s and p.user_id = %s""", (revision_id, job.project_id, job.user_id)).fetchone()
    if row is None:
        raise JobError("REVISION_MISSING", "The requested revision no longer exists.", terminal=True)
    draft, starter, status, diagnostics, parent_id, candidate_key = row
    if status in ("ready", "validating"):
        conn.commit()
        return
    conn.execute("update hyperframe_revisions set source_status = 'generating', updated_at = now() where id = %s", (revision_id,))
    conn.commit()
    assets = prepare_inputs(conn, job, storage, revision_id)
    base = None
    if attempt == 1 and candidate_key and storage.exists(candidate_key):
        base = json.loads(storage.get_bytes(candidate_key))
    elif parent_id:
        parent = conn.execute("select source_key from hyperframe_revisions where id = %s and project_id = %s and source_status = 'ready'", (parent_id, job.project_id)).fetchone()
        conn.commit()
        if not parent:
            raise JobError("BASE_NOT_READY", "The base revision is no longer available.", terminal=True)
        base = json.loads(storage.get_bytes(parent[0]))

    response_key = f"hyperframes/{job.user_id}/{job.project_id}/{revision_id}/responses/{attempt}.txt"
    assert_lease(conn, job)
    conn.execute("insert into hyperframe_generation_runs (revision_id, attempt, response_key) values (%s, %s, %s) on conflict (revision_id, attempt) do nothing", (revision_id, attempt, response_key))
    run = conn.execute("select status, response_hash from hyperframe_generation_runs where revision_id = %s and attempt = %s for update", (revision_id, attempt)).fetchone()
    conn.commit()
    raw = None
    if run[0] in ("dispatched", "responded"):
        if not storage.exists(response_key):
            raise JobError("GENERATION_UNCERTAIN", "The provider request was sent, but its response was not recovered. Retry generation explicitly to create a new revision.", terminal=True)
        body = storage.get_bytes(response_key)
        if run[1] and hashlib.sha256(body).hexdigest() != run[1]:
            raise JobError("STORAGE_FAILED", "The saved model response failed its checksum check.", terminal=True)
        raw = body.decode("utf-8")
    elif run[0] == "failed":
        raise JobError("GENERATION_UNCERTAIN", "This model attempt already ended. Retry generation to create a new revision.", terminal=True)
    else:
        key = hyperframe_provider()
        settings = GenerationSettings(
            max_output_tokens=int(os.environ.get("HYPERFRAMES_MAX_OUTPUT_TOKENS", "16384")),
            reasoning_effort="max",
        )
        prompt = build_prompt(draft, starter, assets, base, diagnostics, font_manifest())
        preparation_key = f"hyperframes/{job.user_id}/{job.project_id}/{revision_id}/requests/{attempt}.json"
        preparation = {"promptVersion": PROMPT_VERSION, "input": draft, "starter": starter, "fonts": font_manifest(), "images": [{"path": asset["path"], "sha256": asset["sha256"]} for asset in assets]}
        tracked_write(conn, job, storage, preparation_key, json.dumps(preparation, ensure_ascii=False).encode("utf-8"), "application/json", retained=True)
        assert_lease(conn, job)
        conn.execute("update hyperframe_generation_runs set status = 'dispatched', provider = %s, model = %s, prompt_version = %s, input_hash = %s, updated_at = now() where revision_id = %s and attempt = %s", (key.provider, key.model, PROMPT_VERSION, hashlib.sha256(prompt.encode('utf-8')).hexdigest(), revision_id, attempt))
        conn.execute("update hyperframe_revisions set provider = %s, model = %s where id = %s", (key.provider, key.model, revision_id))
        conn.execute("insert into hyperframe_artifact_gc (object_key, project_id, delete_after) values (%s, %s, null) on conflict (object_key) do nothing", (response_key, job.project_id))
        conn.commit()
        try:
            raw = call(key, prompt, settings=settings)
            usage = getattr(raw, "usage", None)
            if usage:
                assert_lease(conn, job)
                conn.execute("update hyperframe_generation_runs set usage = %s::jsonb where revision_id = %s and attempt = %s", (json.dumps(usage), revision_id, attempt))
                conn.commit()
        except JobError as error:
            assert_lease(conn, job)
            conn.execute("update hyperframe_generation_runs set status = 'failed', updated_at = now() where revision_id = %s and attempt = %s", (revision_id, attempt))
            conn.commit()
            if error.code == "BYOK_INVALID":
                raise JobError("HYPERFRAMES_PROVIDER_UNAVAILABLE", "Layanan generasi Hyperframes sedang tidak tersedia. Coba lagi nanti.", terminal=True) from None
            if error.code == "LLM_TRUNCATED":
                queue_repair(conn, job, revision_id, attempt, "Return a shorter complete JSON composition. The previous output was truncated.")
                return
            raise JobError(error.code, str(error), terminal=True) from None
        except Exception:
            raise JobError("GENERATION_UNCERTAIN", "The provider request was sent, but its completion is unknown. Retry generation explicitly to create a new revision.", terminal=True) from None
        if len(raw.encode("utf-8")) > 512 * 1024:
            queue_repair(conn, job, revision_id, attempt, "The response exceeded 512 KiB. Return a shorter complete composition.")
            return
        tracked_write(conn, job, storage, response_key, raw.encode("utf-8"), "text/plain", retained=True)

    assert_lease(conn, job)
    conn.execute("update hyperframe_generation_runs set status = 'responded', response_hash = %s, updated_at = now() where revision_id = %s and attempt = %s", (hashlib.sha256(raw.encode("utf-8")).hexdigest(), revision_id, attempt))
    conn.commit()
    try:
        bundle = validate_generation_response(raw, draft["output"])
    except JobError as error:
        queue_repair(conn, job, revision_id, attempt, str(error))
        return
    bundle["assets"] = assets
    digest = bundle_hash(bundle)
    key = f"hyperframes/{job.user_id}/{job.project_id}/{revision_id}/source/{digest}.json"
    tracked_write(conn, job, storage, key, json.dumps(bundle, ensure_ascii=False, separators=(",", ":")).encode("utf-8"), "application/json")
    assert_lease(conn, job)
    conn.execute("update hyperframe_revisions set source_status = 'validating', candidate_key = %s, candidate_hash = %s, updated_at = now() where id = %s and source_status <> 'ready'", (key, digest, revision_id))
    conn.execute("insert into jobs (type, payload, user_id, project_id) values ('hyperframes_validate', %s::jsonb, %s, %s) on conflict do nothing", (json.dumps({"revision_id": revision_id, "stage_key": f"candidate-{digest}", "candidate_hash": digest, "bundle_key": key, "render_only": False}), job.user_id, job.project_id))
    conn.execute("update jobs set status = 'done', progress = 100, locked_at = null, locked_by = null, updated_at = now() where id = %s", (job.id,))
    conn.commit()


def handle_generation(conn: psycopg.Connection, job: Job, storage: Storage, call: Callable = call_llm):
    with LeaseHeartbeat(conn, job):
        generate_revision(conn, job, storage, call)
