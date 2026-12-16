create table hyperframe_layer_run_attempts (
  run_id uuid not null references hyperframe_layer_runs(id) on delete cascade,
  attempt integer not null check (attempt > 0),
  mode text not null check (mode in ('scene','new','change')),
  preset boolean not null,
  has_media boolean not null,
  queued_at timestamptz not null,
  claimed_at timestamptz,
  media_started_at timestamptz,
  media_prepared_at timestamptz,
  dispatched_at timestamptz,
  first_content_at timestamptz,
  first_ready_at timestamptz,
  prompt_bytes integer check (prompt_bytes >= 0),
  slots jsonb check (jsonb_typeof(slots) = 'array'),
  ready_count integer not null default 0 check (ready_count >= 0),
  updated_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  outcome text check (outcome in ('completed','failed','superseded')),
  primary key (run_id, attempt)
);

alter table hyperframe_layer_run_attempts enable row level security;
revoke all on hyperframe_layer_run_attempts from public;

create function track_layer_job_attempt() returns trigger language plpgsql as $$
declare attempt_number integer;
begin
  if new.type <> 'hyperframes_layers' or new.status not in ('queued','running') then return new; end if;
  if tg_op = 'UPDATE' and old.status = new.status then return new; end if;
  attempt_number := case when new.status='queued' then new.attempts+1 else new.attempts end;

  insert into hyperframe_layer_run_attempts (run_id, attempt, mode, preset, has_media, queued_at, slots)
  select r.id, attempt_number, r.request->>'mode', coalesce(rev.input->>'layerStyleId','') <> '',
    exists(select 1 from hyperframe_revision_inputs i where i.project_id=r.project_id and i.revision_id=r.revision_id
      and (r.request->>'mode'='scene' or r.request->'slots'->0->>'kind'='image'
        and (r.request->'slots'->0->>'assetId' is null or i.asset_id::text=r.request->'slots'->0->>'assetId'))),
    case when attempt_number=1 then new.created_at else coalesce(new.worker_queue_ready_at,new.updated_at) end,
    (select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id', slot->>'id', 'state', 'pending', 'dependencyId', slot->'prepared'->>'targetId'
    )) order by position)
      from jsonb_array_elements(s.pending) with ordinality as parts(slot, position)
      where slot->>'runId'=r.id::text)
  from hyperframe_layer_runs r
  join hyperframe_layer_scenes s on s.revision_id=r.revision_id
  join hyperframe_revisions rev on rev.id=r.revision_id
  join projects p on p.id=r.project_id
  where r.id=worker_job_uuid(new.payload->>'run_id') and r.revision_id=worker_job_uuid(new.payload->>'revision_id')
    and r.project_id=new.project_id and p.user_id=new.user_id and r.request->>'mode' in ('scene','new','change')
  on conflict do nothing;

  if new.status='running' then
    update hyperframe_layer_run_attempts set claimed_at=coalesce(claimed_at,new.locked_at),updated_at=clock_timestamp()
    where run_id=worker_job_uuid(new.payload->>'run_id') and attempt=attempt_number and finished_at is null;
  elsif tg_op='UPDATE' and new.attempts < old.attempts then
    update hyperframe_layer_run_attempts set claimed_at=null,updated_at=clock_timestamp()
    where run_id=worker_job_uuid(new.payload->>'run_id') and attempt=attempt_number and finished_at is null
      and media_started_at is null and dispatched_at is null;
  elsif tg_op='UPDATE' and old.status='running' then
    update hyperframe_layer_run_attempts set outcome='failed',finished_at=clock_timestamp(),updated_at=clock_timestamp()
    where run_id=worker_job_uuid(new.payload->>'run_id') and attempt=old.attempts and finished_at is null;
  end if;
  return new;
end $$;

create trigger hyperframe_layer_job_attempt after insert or update of status on jobs
  for each row when (new.type = 'hyperframes_layers') execute function track_layer_job_attempt();

create function record_layer_generation_stage(
  p_run_id uuid, p_attempt integer, p_milestone text, p_prompt_bytes integer default null
) returns void language sql as $$
  update hyperframe_layer_run_attempts a set
    media_started_at=case when p_milestone='media_started' then clock_timestamp() else a.media_started_at end,
    media_prepared_at=case when p_milestone='media_prepared' then clock_timestamp() else a.media_prepared_at end,
    dispatched_at=case when p_milestone='dispatched' then clock_timestamp() else a.dispatched_at end,
    first_content_at=case when p_milestone='first_content' then clock_timestamp() else a.first_content_at end,
    prompt_bytes=case when p_milestone='dispatched' then p_prompt_bytes else a.prompt_bytes end,
    updated_at=clock_timestamp()
  where a.run_id=p_run_id and a.attempt=p_attempt and a.finished_at is null
    and not exists (select 1 from hyperframe_layer_run_attempts later where later.run_id=a.run_id and later.attempt>a.attempt)
    and case p_milestone
      when 'media_started' then a.media_started_at is null and a.dispatched_at is null
      when 'media_prepared' then a.media_started_at is not null and a.media_prepared_at is null and a.dispatched_at is null
      when 'dispatched' then a.dispatched_at is null
      when 'first_content' then a.first_content_at is null and a.dispatched_at is not null
      else false
    end
$$;

create function record_layer_generation_slots(
  p_run_id uuid, p_attempt integer, p_plan jsonb, p_updates jsonb
) returns void language plpgsql as $$
declare
  active hyperframe_layer_run_attempts;
  accepted jsonb;
  next_slots jsonb := '[]';
  slot jsonb;
  slot_update jsonb;
  state text;
  observed_at timestamptz := clock_timestamp();
  ready integer := 0;
begin
  select a.* into active from hyperframe_layer_run_attempts a
  where a.run_id=p_run_id and a.attempt=p_attempt and a.finished_at is null
    and not exists (select 1 from hyperframe_layer_run_attempts later where later.run_id=a.run_id and later.attempt>a.attempt)
  for update;
  if not found or (active.slots is null and p_plan is null) then return; end if;

  accepted := active.slots;
  if accepted is null then
    select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id', value->>'id', 'state', 'pending', 'dependencyId', value->>'dependencyId'
    )) order by ordinality), '[]') into accepted
    from jsonb_array_elements(p_plan) with ordinality;
  end if;

  for slot in select value from jsonb_array_elements(accepted) loop
    if slot->>'state'='pending' then
      select value into slot_update from jsonb_array_elements(p_updates) where value->>'id'=slot->>'id' limit 1;
      state := slot_update->>'state';
      if state in ('ready','failed','skipped') then
        slot := (slot - 'dependencyId') || jsonb_strip_nulls(jsonb_build_object(
          'state', state, 'settledAt', observed_at, 'reason', slot_update->>'reason'
        ));
      elsif slot_update ? 'dependencyId' then
        slot := (slot - 'dependencyId') || jsonb_strip_nulls(jsonb_build_object('dependencyId',slot_update->>'dependencyId'));
      end if;
    end if;
    if slot->>'state'='ready' then ready := ready+1; end if;
    next_slots := next_slots || jsonb_build_array(slot);
  end loop;

  if active.slots is not distinct from next_slots then return; end if;
  update hyperframe_layer_run_attempts set slots=next_slots,ready_count=ready,updated_at=observed_at,
    first_ready_at=coalesce(first_ready_at,case when ready > 0 then observed_at end)
  where run_id=p_run_id and attempt=p_attempt;
end $$;

-- Both a worker failure and a database timeout settle the scene before this observes it.
create function settle_layer_run_attempt() returns trigger language plpgsql as $$
declare
  active hyperframe_layer_run_attempts;
  changes jsonb;
begin
  select * into active from hyperframe_layer_run_attempts where run_id=new.id order by attempt desc limit 1 for update;
  if not found or active.finished_at is not null then return new; end if;

  select coalesce(jsonb_agg(jsonb_build_object('id',slot->>'id', 'state', case
    when active.mode='change' and exists (select 1 from jsonb_array_elements(s.suggestions) result
        where result->>'id'=new.id::text and result->>'targetId'=slot->>'id') then 'ready'
    when active.mode<>'change' and exists (select 1 from jsonb_array_elements(s.document->'layers') layer
        where layer->>'id'=slot->>'id'
          and (layer->>'targetId' is null or exists (
            select 1 from jsonb_array_elements((s.document->'layers') || (s.document->'groups')) target
            where target->>'id'=layer->>'targetId'))
          and (layer->>'groupId' is null or exists (
            select 1 from jsonb_array_elements(s.document->'groups') parent
            where parent->>'id'=layer->>'groupId')))
      and not exists (select 1 from jsonb_array_elements(s.pending) waiting
        where waiting->>'runId'=new.id::text and waiting->>'id'=slot->>'id') then 'ready'
    else 'failed' end)), '[]') into changes
  from hyperframe_layer_scenes s, jsonb_array_elements(active.slots) slot
  where s.revision_id=new.revision_id and slot->>'state'='pending';
  perform record_layer_generation_slots(new.id, active.attempt, null, changes);
  update hyperframe_layer_run_attempts set outcome=case when new.status='done' then 'completed' else 'failed' end,
    finished_at=clock_timestamp(),updated_at=clock_timestamp() where run_id=new.id and attempt=active.attempt;
  return new;
end $$;

create constraint trigger hyperframe_layer_run_terminal after update of status on hyperframe_layer_runs
  deferrable initially deferred for each row
  when (old.status is distinct from new.status and new.status in ('done','failed'))
  execute function settle_layer_run_attempt();

-- A worker exception and a database timeout retain the same unfinished layer slots.
create function settle_hyperframe_layer_failure(run uuid, revision uuid, project uuid, message text)
returns void language plpgsql as $$
declare
  is_scene boolean;
  scene hyperframe_layer_scenes;
  item jsonb;
  layer jsonb;
  layers jsonb;
  remaining jsonb := '[]';
  known text[];
  position integer;
begin
  perform 1 from hyperframe_projects where project_id=project for update;
  update hyperframe_layer_runs r set status='failed', error_message=left(message,1500)
  where r.id=run and r.project_id=project and r.revision_id=revision and r.status in ('queued','running')
  returning (r.request->>'mode'='scene') into is_scene;
  if not found then return; end if;

  select * into scene from hyperframe_layer_scenes where revision_id=revision and project_id=project for update;
  layers := scene.document->'layers';
  select array(select value->>'id' from jsonb_array_elements(layers || (scene.document->'groups'))) into known;
  for item in select value from jsonb_array_elements(scene.pending) loop
    if item->>'runId' is distinct from run::text then
      remaining := remaining || jsonb_build_array(item);
      continue;
    end if;
    layer := item->'prepared';
    if layer is null or layer='null'
      or (layer->>'targetId' is not null and not layer->>'targetId'=any(known)) then
      remaining := remaining || jsonb_build_array(jsonb_set(item, '{status}', '"failed"'));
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
    sequence=sequence+1, error_message=left(message,1500), updated_at=clock_timestamp()
  where revision_id=revision and project_id=project;
  if is_scene then
    update hyperframe_projects set active_revision_id=null where project_id=project and active_revision_id=revision;
  end if;
end $$;

create or replace function settle_worker_item(job jobs) returns void language plpgsql as $$
declare revision uuid := worker_job_uuid(job.payload->>'revision_id');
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
    perform settle_hyperframe_layer_failure(worker_job_uuid(job.payload->>'run_id'),revision,job.project_id,job.error_msg);
  elsif job.type in ('hyperframes_generate','hyperframes_validate','hyperframes_render') then
    update hyperframe_revisions set source_status=case when source_status='ready' then 'ready' else 'failed' end,
      render_status='failed', error_code=job.error_code, error_message=job.error_msg, updated_at=clock_timestamp()
    where id=revision and project_id=job.project_id and render_status<>'ready';
    if found then
      update hyperframe_projects set active_revision_id=null, updated_at=clock_timestamp() where project_id=job.project_id and active_revision_id=revision;
      update hyperframe_revision_inputs set hold_until=null where revision_id=revision;
    end if;
  end if;
end $$;

revoke execute on function track_layer_job_attempt(), settle_layer_run_attempt(),
  settle_hyperframe_layer_failure(uuid, uuid, uuid, text),
  record_layer_generation_stage(uuid, integer, text, integer), record_layer_generation_slots(uuid, integer, jsonb, jsonb) from public;
