create table video_key_actions (
  id uuid primary key, owner_id uuid not null, provider text not null check (provider in ('openai_compat','gemini','anthropic_compat')),
  endpoint text not null, model text not null, saved_key uuid, saved_endpoint text, key_version text,
  expires_at timestamptz not null, run_id uuid unique, dispatched_at timestamptz
);
create index video_key_actions_expiry on video_key_actions(expires_at) where run_id is null;
alter table video_key_actions enable row level security;
revoke all on video_key_actions from public;
do $$ begin
  if exists(select 1 from pg_roles where rolname='anon') then revoke all on video_key_actions from anon; end if;
  if exists(select 1 from pg_roles where rolname='authenticated') then revoke all on video_key_actions from authenticated; end if;
end $$;
alter table generation_usage add column personal boolean not null default false;
alter table generation_usage alter column personal set default (nullif(current_setting('klipmatic.video_key',true),'') is not null);
update generation_policy set settings=settings || '{"oneTimeMinutes":30,"openai_compat":true,"gemini":true,"anthropic_compat":true}'::jsonb
  || jsonb_build_object('guest',settings->'guest' || '{"personalKeys":true}'::jsonb,'registered',settings->'registered' || '{"personalKeys":true}'::jsonb);

create or replace function generation_admit() returns trigger language plpgsql as $$
declare
  policy generation_policy;
  tier jsonb;
  rev hyperframe_revisions;
  creator uuid;
  guest boolean;
  operator_request boolean;
  grant_id uuid := nullif(current_setting('klipmatic.video_key',true),'')::uuid;
  selected video_key_actions;
  month_start timestamptz;
  root uuid;
  first_video boolean;
  prior text;
  total int;
  own int;
  complete int;
  edits int;
  used bigint;
  scene boolean := new.request->>'mode'='scene';
begin
  if new.status not in ('queued','running') then return new; end if;
  select r.* into strict rev from hyperframe_revisions r where id=new.revision_id and project_id=new.project_id;
  root := coalesce(rev.video_origin,rev.id);
  select p.user_id,coalesce((to_jsonb(u)->>'is_anonymous')::boolean,false)
    into strict creator,guest from projects p join auth.users u on u.id=p.user_id where p.id=new.project_id;
  select * into policy from generation_policy for update;
  tier := policy.settings->(case when guest then 'guest' else 'registered' end);
  month_start := generation_period();
  select status into prior from generation_usage where origin=root and is_video and status<>'failed';
  if prior='held' and (scene or not exists(
    select 1 from hyperframe_layer_runs l where l.revision_id=rev.id
      and l.status in ('queued','running') and l.request->>'mode'='scene'
  )) then raise exception 'VIDEO_PENDING'; end if;
  if scene and prior='done' then raise exception 'ALREADY_GENERATED'; end if;
  first_video := prior is null;
  operator_request := not guest and current_setting('klipmatic.operator',true)=creator::text;
  new.request := new.request - 'personalVideo';
  if grant_id is not null then
    update video_key_actions set run_id=new.id where id=grant_id and owner_id=creator and run_id is null and expires_at>now() returning * into selected;
    if not found then raise exception 'KEY_EXPIRED'; end if;
    new.request := new.request || jsonb_build_object('personalVideo',jsonb_build_object('provider',selected.provider,'model',selected.model));
    if not coalesce(operator_request,false) and (not (tier->>'personalKeys')::boolean or not (policy.settings->>selected.provider)::boolean) then raise exception 'ACTION_PAUSED'; end if;
  elsif not coalesce(operator_request,false) and not first_video and exists(select 1 from generation_usage where origin=root and is_video and personal and status='done') then
    raise exception 'KEY_REQUIRED';
  end if;
  if operator_request then
    insert into generation_usage(run_id,owner_id,origin,period,is_video,exempt,status,version,token_limit)
      values(new.id,creator,root,month_start,first_video,true,'held',policy.version,0);
    return new;
  end if;
  if not (tier->>'access')::boolean or
    (first_video and not ((policy.settings->>'generate')::boolean and (tier->>'generate')::boolean)) or
    (not first_video and not ((policy.settings->>'edit')::boolean and (tier->>'edit')::boolean))
    then raise exception 'ACTION_PAUSED'; end if;
  if length(new.request->>'prompt') > (tier->>(case when scene then 'prompt' else 'layerPrompt' end))::int
    or (first_video and rev.input#>'{output,duration}' is not null and
      not (tier->'durations' @> jsonb_build_array(rev.input#>'{output,duration}')))
    or (select count(*) from hyperframe_revision_inputs where revision_id=rev.id) > (tier->>'images')::int
    or exists(select 1 from hyperframe_revision_inputs i left join media_assets m on m.id=i.asset_id
      where i.revision_id=rev.id and coalesce(i.bytes,m.bytes) > (tier->>'imageMiB')::bigint*1048576)
    then raise exception 'INPUT_LIMIT'; end if;
  if first_video and grant_id is null then
    select count(*),count(*) filter(where owner_id=creator),count(*) filter(where status='done')
      into total,own,complete from generation_usage where period=month_start and is_video and not exempt and not personal and status<>'failed';
    if complete >= (policy.settings->>'cap')::int then raise exception 'POOL_FULL'; end if;
    if total >= (policy.settings->>'cap')::int then raise exception 'POOL_PENDING'; end if;
    if own >= (tier->>'videos')::int then raise exception 'PERSONAL_LIMIT'; end if;
  elsif not first_video then
    select count(*) into edits from generation_usage where origin=root and not is_video and status<>'failed';
    if edits >= (tier->>'edits')::int then raise exception 'EDIT_LIMIT'; end if;
    select coalesce(sum(c.tokens),0) into used from generation_calls c join generation_usage u using(run_id)
      where u.origin=root and not u.is_video;
    if used >= (tier->>'tokens')::int then raise exception 'TOKEN_LIMIT'; end if;
  end if;
  if (select count(*) from generation_usage where owner_id=creator and created_at>clock_timestamp()-interval '1 minute')
    >= (policy.settings->>'burst')::int then raise exception 'BURST_LIMIT'; end if;
  insert into generation_usage(run_id,owner_id,origin,period,is_video,status,version,token_limit)
    values(new.id,creator,root,month_start,first_video,'held',policy.version,(tier->>'tokens')::int);
  return new;
end $$;

create or replace function generation_alert(month_start timestamptz) returns uuid language plpgsql as $$
declare
  cfg jsonb;
  total int;
  event_id uuid;
begin
  select settings into cfg from generation_policy for update;
  if (cfg->>'alerts')::boolean then
    select count(*) into total from generation_usage where period=month_start and is_video and not exempt and not personal and status='done';
    if total >= (cfg->>'threshold')::int then
      insert into generation_alerts(period,threshold,completed,cap)
        values(month_start,(cfg->>'threshold')::int,total,(cfg->>'cap')::int)
        on conflict do nothing returning id into event_id;
    end if;
  end if;
  return event_id;
end $$;

create or replace function generation_settle() returns trigger language plpgsql as $$
declare
  settled generation_usage;
  event_id uuid;
  outcome text := 'failed';
begin
  if tg_op='UPDATE' then
    if new.status not in ('done','failed') then return new; end if;
    outcome := new.status;
  end if;
  perform 1 from generation_policy for update;
  update generation_usage set status=outcome where run_id=old.id and status='held' returning * into settled;
  if settled.is_video and not settled.exempt and not settled.personal and outcome='done' then
    event_id := generation_alert(settled.period);
    if event_id is not null then perform set_config('klipmatic.new_alert',event_id::text,true); end if;
  end if;
  return null;
end $$;
