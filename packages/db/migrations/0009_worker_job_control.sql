alter table jobs
  add column worker_deadline_at timestamptz,
  add column worker_cleanup_until timestamptz,
  add column worker_resource_key text,
  add column worker_queue_ready_at timestamptz,
  add column worker_wait_ms integer not null default 0,
  add column queue_checkpoint smallint not null default 0 check (queue_checkpoint between 0 and 4),
  add column queue_timeout_logged_for timestamptz;

create index jobs_worker_feature_idx on jobs (type, worker_cleanup_until)
  where status = 'running' or worker_cleanup_until is not null;
create index jobs_worker_resource_idx on jobs (worker_resource_key)
  where worker_resource_key is not null and (status = 'running' or worker_cleanup_until is not null);

create table worker_capacity (
  worker_id text primary key,
  supported_types text[] not null,
  resource_key text,
  ready boolean not null,
  blocked_types text[] not null default '{}',
  reported_at timestamptz not null default clock_timestamp()
);
alter table worker_capacity enable row level security;
alter table worker_capacity force row level security;
revoke all on worker_capacity from public;

create function worker_deadline_seconds(feature text) returns integer
language sql immutable strict
as $$
  select case
    when feature in ('ingest','fetch_segments','prepare_thumbnails','render_previews') then 2700
    when feature = 'probe_asset' then 600
    when feature = 'transcribe' then 1800
    when feature = 'analyze' then 900
    when feature in ('hyperframes_generate','hyperframes_layers') then 1200
    when feature in ('hyperframes_validate','hyperframes_render','hyperframes_export') then 900
  end
$$;

create function worker_ready_at(job jobs) returns timestamptz
language sql immutable strict
as $$ select greatest(job.created_at, job.updated_at, job.run_after) $$;

create function report_worker_capacity(owner_id text, kinds text[], resource_id text, is_ready boolean,
  blocked text[] default '{}')
returns void language sql
as $$
  insert into worker_capacity (worker_id, supported_types, resource_key, ready, blocked_types)
  values (owner_id, kinds, resource_id, is_ready, blocked)
  on conflict (worker_id) do update set supported_types=excluded.supported_types,
    resource_key=excluded.resource_key, ready=excluded.ready, blocked_types=excluded.blocked_types,
    reported_at=clock_timestamp()
$$;

create function worker_availability(feature text)
returns table (available integer, state text, observed_at timestamptz, active_count integer)
language sql stable
as $$
  with feature_load as (
    select count(*)::int as occupied from jobs
    where type=feature and (status='running' or worker_cleanup_until > statement_timestamp())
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
      where (j.status='running' or j.worker_cleanup_until > statement_timestamp())
        and (j.locked_by=w.worker_id or j.worker_resource_key=w.resource_key)
    )
  ), snapshot as (
    select least(greatest(0, 3-occupied), seats) as seats, occupied from feature_load cross join free
  )
  select seats, case when seats > 0 then 'available'
    when occupied >= 3 or exists (select 1 from live) then 'busy'
    when exists (select 1 from lanes) then 'unavailable'
    else 'unknown' end, statement_timestamp(), occupied from snapshot
$$;

create function claim_worker_job(owner_id text, supported text[], resource_id text default null)
returns setof jobs language plpgsql
as $$
declare picked jobs;
declare feature text;
declare claimed_at timestamptz;
begin
  if resource_id is not null then
    if not pg_try_advisory_xact_lock(59202, hashtext(resource_id)) then return; end if;
    if exists (select 1 from jobs j where j.worker_resource_key=resource_id
      and (j.status='running' or j.worker_cleanup_until > clock_timestamp())) then return; end if;
  end if;

  for feature in
    select head.type
    from (
      select distinct on (j.type) j.type, j.priority, worker_ready_at(j) as ready_at, j.id
      from jobs j where j.status='queued' and j.type=any(supported)
        and worker_deadline_seconds(j.type) is not null and j.run_after <= clock_timestamp()
        and (j.worker_cleanup_until is null or j.worker_cleanup_until <= clock_timestamp())
      order by j.type, j.priority desc, worker_ready_at(j), j.id
    ) head order by head.priority desc, head.ready_at, head.id
  loop
    if not pg_try_advisory_xact_lock(59201, hashtext(feature)) then continue; end if;
    claimed_at := clock_timestamp();
    if (select count(*) from jobs j where j.type=feature
      and (j.status='running' or j.worker_cleanup_until > claimed_at)) >= 3 then continue; end if;

    update jobs j set status='running', locked_by=owner_id, locked_at=claimed_at, updated_at=claimed_at,
      attempts=j.attempts+1, worker_resource_key=resource_id, worker_cleanup_until=null,
      worker_deadline_at=claimed_at+make_interval(secs => worker_deadline_seconds(feature)),
      worker_queue_ready_at=worker_ready_at(j),
      worker_wait_ms=least(2147483647, greatest(0, extract(epoch from (claimed_at-worker_ready_at(j)))*1000))::int
    where j.id = (
      select candidate.id from jobs candidate
      where candidate.type=feature and candidate.status='queued' and candidate.run_after <= claimed_at
        and (candidate.worker_cleanup_until is null or candidate.worker_cleanup_until <= claimed_at)
      order by candidate.priority desc, worker_ready_at(candidate), candidate.id
      for update skip locked limit 1
    ) returning j.* into picked;
    if found then return next picked; return; end if;
  end loop;
end $$;

create function defer_worker_job(job_id uuid, owner_id text, claim_attempt integer) returns setof uuid
language sql
as $$
  update jobs j set status='queued', attempts=j.attempts-1, locked_by=null, locked_at=null,
    updated_at=j.worker_queue_ready_at, worker_deadline_at=null, worker_resource_key=null, worker_queue_ready_at=null
  where j.id=job_id and j.status='running' and j.locked_by=owner_id and j.attempts=claim_attempt
    and j.worker_queue_ready_at is not null and j.worker_deadline_at > clock_timestamp()
  returning j.id
$$;

create function worker_job_uuid(value text) returns uuid language sql immutable strict
as $$
  select case when value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then value::uuid end
$$;

create function settle_worker_item(job jobs) returns void language plpgsql
as $$
declare revision uuid := worker_job_uuid(job.payload->>'revision_id');
declare run uuid := worker_job_uuid(job.payload->>'run_id');
declare is_scene boolean;
declare scene hyperframe_layer_scenes;
declare item jsonb;
declare layer jsonb;
declare pending jsonb;
declare layers jsonb;
declare remaining jsonb := '[]';
declare known text[];
declare waiting text[];
declare position integer;
begin
  if job.type='hyperframes_export' then
    update hyperframe_exports set status=case when job.status='queued' then 'queued' else 'failed' end,
      error_message=case when job.status<>'queued' then job.error_msg end
    where id=worker_job_uuid(job.payload->>'export_id') and project_id=job.project_id and user_id=job.user_id
      and attempt::text=job.payload->>'attempt' and status in ('queued','rendering');
    return;
  end if;
  if job.status='queued' then return; end if;

  if job.type='probe_asset' then
    update media_assets set status='failed', updated_at=clock_timestamp()
    where id=worker_job_uuid(job.payload->>'asset_id') and project_id=job.project_id
      and user_id=job.user_id and source='upload' and status='uploading';
  elsif job.type='ingest' then
    update sources s set status='failed', error_code=job.error_code, updated_at=clock_timestamp()
    where s.id=worker_job_uuid(job.payload->>'source_id') and s.status<>'ready'
      and exists (select 1 from projects p where p.id=job.project_id and p.user_id=job.user_id and p.source_id=s.id);
  elsif job.type='hyperframes_layers' then
    perform 1 from hyperframe_projects where project_id=job.project_id for update;
    update hyperframe_layer_runs r set status='failed', error_message=job.error_msg
    where r.id=run and r.project_id=job.project_id and r.revision_id=revision and r.status in ('queued','running')
    returning (r.request->>'mode'='scene') into is_scene;
    if not found then return; end if;

    select * into scene from hyperframe_layer_scenes where revision_id=revision and project_id=job.project_id for update;
    select coalesce(jsonb_agg(case when value->>'runId'=run::text
      then jsonb_set(value, '{status}', '"failed"') else value end order by ordinality), '[]')
    into pending from jsonb_array_elements(scene.pending) with ordinality;
    layers := scene.document->'layers';
    select array(select value->>'id' from jsonb_array_elements(layers || scene.document->'groups')) into known;
    select array(select value->>'id' from jsonb_array_elements(pending)
      where value->>'kind'<>'effect' and value->>'status'='pending') into waiting;
    for item in select value from jsonb_array_elements(pending) loop
      layer := item->'prepared';
      if layer is null or layer='null' or (layer->>'targetId'=any(waiting) and not layer->>'targetId'=any(known)) then
        remaining := remaining || jsonb_build_array(item);
      elsif not scene.touched_layers ? (layer->>'id') and not layer->>'id'=any(known)
        and (coalesce(layer->>'groupId','')='' or layer->>'groupId'=any(known)) then
        select (ordinality-1)::int into position from jsonb_array_elements(layers) with ordinality
        where (item->'before') ? (value->>'id') order by ordinality limit 1;
        if position is null then layers := layers || jsonb_build_array(layer);
        else layers := jsonb_insert(layers, array[position::text], layer);
        end if;
        known := array_append(known, layer->>'id');
      end if;
    end loop;

    update hyperframe_layer_scenes set document=jsonb_set(scene.document, '{layers}', layers),
      pending=remaining, state=case when is_scene then 'failed' else state end,
      sequence=sequence+1, error_message=job.error_msg, updated_at=clock_timestamp()
    where revision_id=revision and project_id=job.project_id;
    if is_scene then
      update hyperframe_projects set active_revision_id=null where project_id=job.project_id and active_revision_id=revision;
    end if;
  elsif job.type in ('hyperframes_generate','hyperframes_validate','hyperframes_render') then
    update hyperframe_revisions set source_status=case when source_status='ready' then 'ready' else 'failed' end,
      render_status='failed', error_code=job.error_code, error_message=job.error_msg, updated_at=clock_timestamp()
    where id=revision and project_id=job.project_id and render_status<>'ready';
    if found then
      update hyperframe_projects set active_revision_id=null, updated_at=clock_timestamp()
      where project_id=job.project_id and active_revision_id=revision;
      update hyperframe_revision_inputs set hold_until=null where revision_id=revision;
    end if;
  end if;
end $$;

create function settle_worker_job(job_id uuid, code text, owner_id text default null,
  claim_attempt integer default null, stopped boolean default false, stale_seconds integer default 300,
  observed_timeout boolean default false)
returns setof jobs language plpgsql
as $$
declare job jobs;
declare settled_at timestamptz;
declare exhausted boolean;
begin
  select j.* into job from jobs j where j.id=job_id and j.status='running' for update;
  if not found or (owner_id is not null and job.locked_by is distinct from owner_id)
    or (claim_attempt is not null and job.attempts is distinct from claim_attempt)
    or ((stopped or observed_timeout) and (owner_id is null or claim_attempt is null)) then return; end if;

  settled_at := clock_timestamp();
  if code='JOB_EXECUTION_TIMEOUT' then
    if not stopped and not observed_timeout and (job.worker_deadline_at is null or job.worker_deadline_at > settled_at)
    then return; end if;
  elsif code='WORKER_LOST' then
    if job.locked_at is null or job.locked_at >= settled_at-make_interval(secs => stale_seconds) then return; end if;
  else return;
  end if;

  exhausted := job.attempts >= least(3, job.max_attempts);
  if not stopped then
    update worker_capacity set ready=false where worker_id=job.locked_by;
  end if;
  update jobs j set status=case when not exhausted then 'queued'
      when j.type in ('hyperframes_validate','hyperframes_render','hyperframes_export') then 'failed' else 'dead' end,
    locked_by=null, locked_at=null, worker_cleanup_until=case
      when not stopped and (j.worker_deadline_at is not null or j.worker_resource_key is not null)
      then settled_at+interval '15 seconds' end,
    error_code=code, error_msg=case when code='WORKER_LOST' then 'Proses terputus sebelum selesai.' else 'Waktu pemrosesan habis.' end,
    run_after=case when exhausted then j.run_after when code='WORKER_LOST' then settled_at
      else settled_at+make_interval(secs => case when j.attempts<=1 then 60 else 300 end) end,
    execution_meta=jsonb_build_object('phase',case when exhausted then 'failed' else 'retry_wait' end,
      'reason',code,'updated_at',settled_at),
    queue_checkpoint=0, worker_queue_ready_at=null, updated_at=settled_at
  where j.id=job_id returning j.* into job;
  perform settle_worker_item(job);
  return next job;
end $$;

create function recover_worker_jobs(supported text[], stale_seconds integer default 300)
returns table (job_id uuid, project_id uuid, job_type text, worker_id text, attempt integer,
  code text, status text, retry_at timestamptz)
language plpgsql
as $$
declare candidate jobs;
declare outcome jobs;
declare reason text;
begin
  for candidate in select j.* from jobs j where j.status='running' and j.type=any(supported) and (
    j.worker_deadline_at <= clock_timestamp() or j.locked_at < clock_timestamp()-make_interval(secs => stale_seconds))
    order by least(j.worker_deadline_at, j.locked_at+make_interval(secs => stale_seconds)), j.id
    for update skip locked limit 24
  loop
    reason := case when candidate.worker_deadline_at <= clock_timestamp() then 'JOB_EXECUTION_TIMEOUT' else 'WORKER_LOST' end;
    select * into outcome from settle_worker_job(candidate.id, reason, candidate.locked_by, candidate.attempts, false, stale_seconds);
    if found then
      return query select outcome.id, outcome.project_id, outcome.type, candidate.locked_by, outcome.attempts,
        reason, outcome.status, case when outcome.status='queued' then outcome.run_after end;
    end if;
  end loop;
end $$;

create function worker_queue_checkpoint(supported text[])
returns table (job_id uuid, project_id uuid, job_type text, wait_minute integer)
language sql
as $$
  with due as (
    select j.id, floor(extract(epoch from (statement_timestamp()-worker_ready_at(j)))/60)::int as minute
    from jobs j where j.status='queued' and j.type=any(supported)
      and worker_ready_at(j) > statement_timestamp()-interval '5 minutes'
      and worker_ready_at(j) <= statement_timestamp()-make_interval(mins => j.queue_checkpoint+1)
    order by worker_ready_at(j), j.id for update skip locked limit 24
  )
  update jobs j set queue_checkpoint=due.minute from due where j.id=due.id
  returning j.id, j.project_id, j.type, due.minute
$$;

revoke all on function worker_availability(text), report_worker_capacity(text,text[],text,boolean,text[]),
  claim_worker_job(text,text[],text), defer_worker_job(uuid,text,integer), settle_worker_item(jobs),
  settle_worker_job(uuid,text,text,integer,boolean,integer,boolean), recover_worker_jobs(text[],integer),
  worker_queue_checkpoint(text[]) from public;
