"""Publish the deterministic layer stream in the isolated editor smoke test."""
from __future__ import annotations

import argparse
import json
import os
import sys
from uuid import UUID, uuid4

import psycopg
from psycopg.types.json import Jsonb

from app.errors import JobError
from app.hyperframes import layer_generation
from app.hyperframes.layer_stream import records
from app.queue import Job, complete_job, fail_job

WORKER = "staged-editor-recovery"
MISSING = "beat-24"


def fixture_job(conn, project, revision, retry):
    if retry:
        selected = conn.execute("""select j.id,j.user_id,j.payload,r.request from jobs j
            join hyperframe_layer_runs r on r.id=(j.payload->>'run_id')::uuid
            where j.project_id=%s and r.revision_id=%s and j.type='hyperframes_layers' and j.status='queued'
            order by j.created_at desc limit 1 for update of j""", (project, revision)).fetchone()
        if not selected or [layer["id"] for layer in selected[3]["slots"]] != [MISSING]:
            raise RuntimeError("Retry did not select only the failed slot.")
        job_id, owner, payload, _ = selected
    else:
        owner, sequence = conn.execute("""select p.user_id,s.sequence from projects p
            join hyperframe_layer_scenes s on s.project_id=p.id where s.revision_id=%s and p.id=%s""",
            (revision, project)).fetchone()
        job_id, run = uuid4(), uuid4()
        payload = {"revision_id": str(revision), "run_id": str(run)}
        conn.execute("""insert into hyperframe_layer_runs (id,revision_id,project_id,ordinal,request)
            values (%s,%s,%s,%s,%s)""", (run, revision, project, sequence + 1,
            Jsonb({"mode": "scene", "prompt": "Why Ice Floats", "slots": []})))
        conn.execute("""insert into jobs (id,type,project_id,user_id,payload,max_attempts,run_after)
            values (%s,'hyperframes_layers',%s,%s,%s,1,'infinity')""", (job_id, project, owner, Jsonb(payload)))
    conn.execute("""update jobs set status='running', locked_by=%s, locked_at=clock_timestamp(), attempts=1,
        worker_deadline_at=clock_timestamp()+interval '2 minutes' where id=%s""", (WORKER, job_id))
    conn.commit()
    return Job(str(job_id), "hyperframes_layers", payload, 1, 1, str(project), str(owner), WORKER)


def fixture_records(retry):
    titles = {
        0: "Why Ice Floats", 12: "Liquid water", 24: "Hydrogen bonds hold ice in an open pattern", 36: "Same water. Lower density.",
    }
    slots = []
    for index in range(48):
        start = (index // 12) * 225
        name = "Headline" if index == 0 else f"Science layer {index}"
        kind = "text" if index in titles else "shape"
        slots.append({"id": f"beat-{index:02}", "name": name, "kind": kind, "start": start, "end": start + 225})

    def line(item):
        return json.dumps(item, ensure_ascii=True) + "\n"

    def chunks():
        if not retry:
            yield line({"type": "plan", "slots": slots})
        for index, slot in enumerate(slots):
            if retry and slot["id"] != MISSING:
                continue
            body = {"id": slot["id"], "kind": slot["kind"]}
            if index in titles:
                body.update(text=titles[index], x=.10, y=.17, width=.80, height=.23, size=.07, color="#eff8ff")
            else:
                body.update(shape="ellipse", width=.065, height=.037, opacity=.75, x=.13 + (index % 6) * .125,
                            y=.45 + (index % 3) * .12, color=("#76d3ff", "#d2ecf5", "#e4a967")[index % 3])
            if not retry and index == 24:
                yield "invalid JSON\n"
                body["x"] = 216
            yield line({"type": "layer", "layer": body})
            if not retry and index == 0:
                print("first-ready", flush=True)
                if sys.stdin.readline().strip() != "continue":
                    raise RuntimeError("The browser did not acknowledge the first editable layer.")
        yield line({"type": "done"})

    return records(chunks())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=UUID)
    parser.add_argument("revision", type=UUID)
    parser.add_argument("phase", choices=("first", "retry"))
    args = parser.parse_args()
    retry = args.phase == "retry"
    # The staging gate supplies the deterministic stream in place of the provider call.
    layer_generation.hyperframe_provider = lambda: None
    with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
        job = fixture_job(conn, args.project, args.revision, retry)
        try:
            layer_generation.generate_layers(conn, job, None, call=lambda *_: fixture_records(retry))
        except JobError as error:
            conn.rollback()
            fail_job(conn, job.id, error.code, str(error), True, worker_id=WORKER, attempt=job.attempts)
            if retry or error.code != "LAYER_STREAM_INCOMPLETE":
                raise
        else:
            if not retry or not complete_job(conn, job.id, worker_id=WORKER, attempt=job.attempts):
                raise RuntimeError("The staged fixture did not settle as expected.")


if __name__ == "__main__":
    main()
