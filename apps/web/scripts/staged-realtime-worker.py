"""Feed one deterministic layer to the real worker in isolated staging."""

import os
import sys
from uuid import UUID

import psycopg

from app.hyperframes import layer_generation
from app.hyperframes.layer_stream import records
from app.queue import claim_job
from app.worker import run_claimed

WORKER = "staged-realtime"
TYPE = "hyperframes_layers"


def main():
    job_id = str(UUID(sys.argv[1]))
    with psycopg.connect(os.environ["DATABASE_URL"], prepare_threshold=None) as conn:
        queued = conn.execute(
            """update jobs set run_after = clock_timestamp() where id = %s and type = %s
               and status = 'queued' and run_after = 'infinity' returning id""",
            (job_id, TYPE),
        ).fetchone()
        if queued is None:
            raise RuntimeError("The reserved Realtime fixture job is missing.")
        # The reserved job becomes visible to other claimers only after claim_job commits.
        job = claim_job(conn, WORKER, (TYPE,))
        if job is None or job.id != job_id:
            raise RuntimeError("The worker did not claim the reserved Realtime fixture.")

        def handle(database, claimed):
            layer_generation.hyperframe_provider = lambda: None
            response = records([
                '{"type":"plan","slots":[{"id":"realtime-fixture","name":"Realtime fixture","kind":"shape","start":0,"end":150}]}\n',
                '{"type":"layer","layer":{"id":"realtime-fixture","kind":"shape","shape":"rectangle",'
                '"x":0.2,"y":0.2,"width":0.5,"height":0.5,"color":"#4d8f99"}}\n',
                '{"type":"done"}\n',
            ])
            layer_generation.generate_layers(database, claimed, None, call=lambda *_: response)

        run_claimed(conn, job, {TYPE: handle})


if __name__ == "__main__":
    main()
