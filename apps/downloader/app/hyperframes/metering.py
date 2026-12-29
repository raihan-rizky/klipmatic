from __future__ import annotations

import json
import logging
from datetime import datetime, timezone

from app.errors import JobError
from app.hyperframes.layer_response import provider_records
from app.hyperframes.lease import assert_lease

log = logging.getLogger(__name__)


def log_threshold(event_id):
    log.warning(json.dumps({"event": "generation.threshold", "id": str(event_id)}))


def reserve_call(conn, job, prompt, personal=False, image_count=0):
    assert_lease(conn, job)
    row = conn.execute("""
        select u.origin,u.is_video,u.token_limit,u.exempt,
          (p.settings->>'providerIdleTimeoutMinutes')::int * 60,
          case when %s and p.settings->>'providerResponseTimeoutMinutes'='20' and not exists (
            select 1 from generation_history where before_settings->>'providerResponseTimeoutMinutes'
              is distinct from after_settings->>'providerResponseTimeoutMinutes'
          ) then 4500 else (p.settings->>'providerResponseTimeoutMinutes')::int * 60 end
        from generation_usage u
        join hyperframe_layer_runs r on r.id=u.run_id
        cross join generation_policy p
        where u.run_id=%s and u.owner_id=%s and u.status='held' and r.status='running'
        for update of u,r
    """, (job.payload.get("generation_quality") == "max", job.payload["run_id"], job.user_id)).fetchone()
    if row is None:
        conn.rollback()
        raise JobError("WORKER_LOST", "Reservasi generasi tidak tersedia.", terminal=True)
    origin, is_video, limit, exempt, idle_seconds, response_seconds = row
    # Byte fallback upper bound for the assembled UTF-8 message plus chat framing.
    input_bound = len(prompt.encode("utf-8")) + 256 + 4096 * image_count
    output = 16384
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


def metered_records(conn, job, provider, prompt, *, personal=False, effort="max", images=()):
    usage = []
    refused = False
    receipt, output, idle_seconds, response_seconds = reserve_call(
        conn, job, prompt, personal=personal, image_count=len(images),
    )
    try:
        if job.payload.get("generation_quality") and getattr(job, "deadline_at", None):
            remaining = (job.deadline_at - datetime.now(timezone.utc)).total_seconds()
            if remaining <= 0:
                raise JobError("DRAFT_PROVIDER_TIMEOUT", "The generation time limit has passed.", terminal=True)
            response_seconds = min(response_seconds, remaining)
            idle_seconds = min(idle_seconds, response_seconds)
        return provider_records(provider, prompt, personal=personal, effort=effort, images=images,
                                output_limit=output, on_usage=usage.append,
                                idle_seconds=idle_seconds, response_seconds=response_seconds)
    except JobError as error:
        refused = error.code == "LAYER_PROVIDER_FAILED"
        raise
    finally:
        if usage or refused:
            conn.execute("""
                update generation_calls set tokens=coalesce(%s,tokens),estimated=%s,refused=%s
                where id=%s and estimated
            """, (usage[-1] if usage else None, not usage, refused, receipt))
            conn.commit()
