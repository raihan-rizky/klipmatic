-- Apply the generation slider's budgets only to jobs that carry a selected mode.
-- Keep a site-specific generation time limit when the operator has configured one.
create function worker_generation_quality_seconds(quality text) returns integer
language sql stable strict
as $$
  select least(mode.seconds, case
    when worker_deadline_seconds('hyperframes_layers') <> 1800 or exists (
      select 1 from public.generation_history
      where before_settings->>'generationTimeoutMinutes' is distinct from after_settings->>'generationTimeoutMinutes'
    ) then worker_deadline_seconds('hyperframes_layers')
    else 4500 end)
  from (values ('low',300), ('medium',900), ('high',1800), ('max',4500)) mode(quality,seconds)
  where mode.quality = $1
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
      worker_deadline_at = claimed_at + make_interval(secs => case
        when feature = 'transcribe' then worker_transcribe_deadline_seconds((
          select s.duration_sec from projects p join sources s on s.id = p.source_id
          where p.id = j.project_id and p.user_id = j.user_id and p.kind = 'clipper'
            and (s.is_public or s.owner_user_id = p.user_id)
        ))
        when feature = 'hyperframes_layers' then coalesce(
          worker_generation_quality_seconds(j.payload->>'generation_quality'), worker_deadline_seconds(feature)
        )
        else worker_deadline_seconds(feature)
      end),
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
