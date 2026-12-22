from __future__ import annotations

import json
import logging

from app.errors import JobError
from app.hyperframes.layer_stream import provider_records
from app.hyperframes.lease import assert_lease

log = logging.getLogger(__name__)


def log_threshold(event_id):
    log.warning(json.dumps({"event": "generation.threshold", "id": str(event_id)}))


def reserve_call(conn, job, prompt, personal=False, image_count=0, review=False):
    assert_lease(conn, job)
    row = conn.execute("""
        select u.origin,u.is_video,u.token_limit,u.exempt,
          (p.settings->>'providerIdleTimeoutMinutes')::int * 60,
          (p.settings->>'providerResponseTimeoutMinutes')::int * 60
        from generation_usage u
        join hyperframe_layer_runs r on r.id=u.run_id
        cross join generation_policy p
        where u.run_id=%s and u.owner_id=%s and u.status='held' and r.status='running'
        for update of u,r
    """, (job.payload["run_id"], job.user_id)).fetchone()
    if row is None:
        conn.rollback()
        raise JobError("WORKER_LOST", "Reservasi generasi tidak tersedia.", terminal=True)
    origin, is_video, limit, exempt, idle_seconds, response_seconds = row
    # Byte fallback upper bound for the assembled UTF-8 message plus chat framing.
    input_bound = len(prompt.encode("utf-8")) + 256 + 4096 * image_count
    output = 2048 if review else 16384
    if not is_video and not exempt:
        conn.execute("select pg_advisory_xact_lock(59203,hashtext(%s))", (str(origin),))
        spent, = conn.execute("""
            select coalesce(sum(tokens),0) from generation_usage join generation_calls using(run_id)
            where origin=%s and not is_video
        """, (origin,)).fetchone()
        output = min(output, limit - spent - input_bound)
        if output < 1024:
            conn.rollback()
            raise JobError("TOKEN_LIMIT", f"Sisa {max(0, limit - spent)} token belum cukup untuk konteks dan hasil edit.", terminal=True)
    if personal:
        if review:
            claimed = conn.execute("""update video_key_actions a set style_reviewed_at=now()
                from hyperframe_layer_runs r where a.run_id=r.id and r.id=%s and a.owner_id=%s
                and r.request->>'referenceArt'='1' and r.request->>'mode'='scene'
                and a.allow_style_review and a.dispatched_at is not null and a.style_reviewed_at is null
                returning a.id""", (job.payload["run_id"], job.user_id)).fetchone()
        else:
            claimed = conn.execute("""update video_key_actions set dispatched_at=now() where run_id=%s and owner_id=%s
                and dispatched_at is null returning id""", (job.payload["run_id"], job.user_id)).fetchone()
        if not claimed:
            conn.rollback()
            raise JobError("KEY_REQUIRED", "Confirm another request before retrying.", terminal=True)
    receipt, = conn.execute("""
        insert into generation_calls(run_id,tokens) values(%s,%s) returning id
    """, (job.payload["run_id"], input_bound + output)).fetchone()
    conn.commit()
    return receipt, output, idle_seconds, response_seconds


def metered_records(conn, job, provider, prompt, personal=False, review=False, **stream_options):
    usage = []
    refused = False
    from app.hyperframes.personal_stream import personal_records
    stream = personal_records if personal else provider_records
    options = {"image_count": len(stream_options["images"])} if stream_options.get("images") else {}
    if personal:
        options["personal"] = True
    if review:
        options["review"] = True
    receipt, output, idle_seconds, response_seconds = reserve_call(conn, job, prompt, **options)
    try:
        yield from stream(provider, prompt, output_limit=output, on_usage=usage.append,
                          idle_seconds=idle_seconds, response_seconds=response_seconds, **stream_options)
    except JobError as error:
        refused = error.code == "LAYER_PROVIDER_FAILED"
        raise
    finally:
        if usage or refused:
            # Checkpoints commit separately. Never commit partial scene changes
            # while closing a stream after a failed checkpoint or lease loss.
            conn.rollback()
            conn.execute("""
                update generation_calls set tokens=coalesce(%s,tokens),estimated=%s,refused=%s
                where id=%s and estimated
            """, (usage[-1] if usage else None, not usage, refused, receipt))
            conn.commit()
