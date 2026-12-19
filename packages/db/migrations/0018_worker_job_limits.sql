create table worker_job_limits (
  job_type text primary key,
  max_active integer not null check (max_active > 0)
);
alter table worker_job_limits enable row level security;
alter table worker_job_limits force row level security;
revoke all on worker_job_limits from public;

create function worker_job_limit(feature text) returns integer
language sql stable strict
as $$
  select coalesce((select max_active from worker_job_limits where job_type = feature), 3)
$$;
revoke all on function worker_job_limit(text) from public;

create or replace function worker_availability(feature text)
returns table (available integer, state text, observed_at timestamptz, active_count integer)
language sql stable
as $$
  with feature_load as (
    select count(*)::int as occupied, worker_job_limit(feature) as cap from jobs
    where type = feature and (status = 'running' or worker_cleanup_until > statement_timestamp())
  ), lanes as (
    select w.* from worker_capacity w where feature = any(w.supported_types)
  ), live as (
    select * from lanes where ready and reported_at > statement_timestamp() - interval '30 seconds'
      and not (feature = any(blocked_types))
  ), free as (
    select count(distinct case when resource_key is null then 'worker:' || worker_id else 'resource:' || resource_key end)::int as seats
    from live w
    where not exists (
      select 1 from jobs j
      where (j.status = 'running' or j.worker_cleanup_until > statement_timestamp())
        and (j.locked_by = w.worker_id or j.worker_resource_key = w.resource_key)
    )
  ), snapshot as (
    select least(greatest(0, cap - occupied), seats) as seats, occupied, cap
    from feature_load cross join free
  )
  select seats, case when seats > 0 then 'available'
    when occupied >= cap or exists (select 1 from live) then 'busy'
    when exists (select 1 from lanes) then 'unavailable'
    else 'unknown' end, statement_timestamp(), occupied from snapshot
$$;

create or replace function claim_worker_job(owner_id text, supported text[], resource_id text default null)
returns setof jobs language plpgsql
as $$
declare picked jobs;
declare feature text;
declare claimed_at timestamptz;
begin
  if resource_id is not null then
    if not pg_try_advisory_xact_lock(59202, hashtext(resource_id)) then return; end if;
    if exists (select 1 from jobs j where j.worker_resource_key = resource_id
      and (j.status = 'running' or j.worker_cleanup_until > clock_timestamp())) then return; end if;
  end if;

  for feature in
    select head.type
    from (
      select distinct on (j.type) j.type, j.priority, worker_ready_at(j) as ready_at, j.id
      from jobs j where j.status = 'queued' and j.type = any(supported)
        and worker_deadline_seconds(j.type) is not null and j.run_after <= clock_timestamp()
        and (j.worker_cleanup_until is null or j.worker_cleanup_until <= clock_timestamp())
      order by j.type, j.priority desc, worker_ready_at(j), j.id
    ) head order by head.priority desc, head.ready_at, head.id
  loop
    if not pg_try_advisory_xact_lock(59201, hashtext(feature)) then continue; end if;
    claimed_at := clock_timestamp();
    if (select count(*) from jobs j where j.type = feature
      and (j.status = 'running' or j.worker_cleanup_until > claimed_at)) >= worker_job_limit(feature) then
      continue;
    end if;

    update jobs j set status = 'running', locked_by = owner_id, locked_at = claimed_at, updated_at = claimed_at,
      attempts = j.attempts + 1, worker_resource_key = resource_id, worker_cleanup_until = null,
      worker_deadline_at = claimed_at + make_interval(secs => worker_deadline_seconds(feature)),
      worker_queue_ready_at = worker_ready_at(j),
      worker_wait_ms = least(2147483647, greatest(0, extract(epoch from (claimed_at - worker_ready_at(j))) * 1000))::int
    where j.id = (
      select candidate.id from jobs candidate
      where candidate.type = feature and candidate.status = 'queued' and candidate.run_after <= claimed_at
        and (candidate.worker_cleanup_until is null or candidate.worker_cleanup_until <= claimed_at)
      order by candidate.priority desc, worker_ready_at(candidate), candidate.id
      for update skip locked limit 1
    ) returning j.* into picked;
    if found then return next picked; return; end if;
  end loop;
end $$;
