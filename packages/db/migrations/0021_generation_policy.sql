-- Keep policy, receipts and provider accounting private. Charged rows deliberately
-- outlive projects. A single short row lock serializes pool admission and settlement.
create table if not exists generation_policy (
  singleton boolean primary key default true check (singleton),
  version integer not null default 1,
  settings jsonb not null,
  updated_at timestamptz not null default now(),
  check ((settings->>'cap')::int > 0 and (settings->>'threshold')::int > 0 and
    (not (settings->>'alerts')::boolean or (settings->>'threshold')::int <= (settings->>'cap')::int)),
  check ((settings->>'resetDay')::int between 1 and 28 and (settings->>'warmup')::int between 0 and 10
    and (settings->>'concurrency')::int between 1 and 3),
  check (settings->'guest'->'durations' @> jsonb_build_array(settings->'guest'->'duration')
    and settings->'registered'->'durations' @> jsonb_build_array(settings->'registered'->'duration')),
  check ((settings->>'projectMiB')::int <= (settings->>'userMiB')::int
    and (settings->>'userMiB')::int <= (settings->>'sharedMiB')::int)
);
with defaults as (
  select '{"access":true,"generate":true,"edit":true,"manual":true,"preview":true,"export":true,
    "history":true,"download":true,"tokens":1000000,"durations":[10,15,30],"duration":15,
    "prompt":4000,"layerPrompt":4000,"images":5,"imageMiB":10}'::jsonb as tier
)
insert into generation_policy(settings)
select '{"generate":true,"edit":true,"alerts":true,"cap":200,"threshold":100,
  "zone":"Asia/Jakarta","resetDay":1,"warmup":2,"projectMiB":300,"userMiB":1024,"sharedMiB":2048,
  "burst":12,"networkBurst":60,"signupBurst":10,"vps":25000,"ai":100000,"proxy":40000,
  "included":100,"seconds":15}'::jsonb ||
  jsonb_build_object('guest',tier || '{"videos":3,"edits":1}'::jsonb,
    'registered',tier || '{"videos":5,"edits":null}'::jsonb,
    'concurrency',least(3,worker_job_limit('hyperframes_layers')))
from defaults on conflict do nothing;

create table if not exists generation_history (
  version integer primary key, actor uuid not null, changed_at timestamptz not null default now(),
  before_settings jsonb not null, after_settings jsonb not null
);
create table if not exists generation_periods (
  starts timestamptz primary key, ends timestamptz not null unique, zone text not null,
  proxy_bytes bigint not null default 0 check (proxy_bytes >= 0),
  check (ends > starts)
);
create table if not exists generation_alerts (
  id uuid primary key default gen_random_uuid(), period timestamptz not null,
  threshold integer not null, completed integer not null, cap integer not null,
  created_at timestamptz not null default now(), acknowledged_at timestamptz,
  unique(period,threshold)
);
create table if not exists generation_usage (
  run_id uuid primary key, owner_id uuid not null, origin uuid not null, period timestamptz not null,
  is_video boolean not null, exempt boolean not null default false,
  status text not null check (status in ('held','done','failed')),
  version integer not null, token_limit integer not null, created_at timestamptz not null default clock_timestamp()
);
create index if not exists generation_month on generation_usage(period,owner_id,status) where is_video and status <> 'failed';
create index if not exists generation_origin on generation_usage(origin,is_video,status);
create index if not exists generation_burst on generation_usage(owner_id,created_at);
create unique index if not exists generation_first on generation_usage(origin) where is_video and status <> 'failed';
create table if not exists generation_calls (
  id uuid primary key default gen_random_uuid(), run_id uuid not null references generation_usage,
  tokens integer not null check(tokens >= 0), estimated boolean not null default true,
  refused boolean not null default false, created_at timestamptz not null default clock_timestamp()
);
create index if not exists generation_call_run on generation_calls(run_id);
create table if not exists generation_bursts (
  bucket text primary key, expires timestamptz not null, hits integer not null
);
create index if not exists generation_bursts_expiry on generation_bursts(expires);

create or replace function generation_period() returns timestamptz language plpgsql as $$
declare
  p generation_periods;
  cfg jsonb;
  local_start timestamp;
  boundary timestamp;
begin
  select * into p from generation_periods order by starts desc limit 1;
  if p.ends > clock_timestamp() then return p.starts; end if;
  select settings into cfg from generation_policy for update;
  select * into p from generation_periods order by starts desc limit 1;
  if p.ends is null then
    p.ends := date_trunc('month',clock_timestamp() at time zone 'Asia/Jakarta') at time zone 'Asia/Jakarta';
  end if;
  while p.ends <= clock_timestamp() loop
    p.starts := p.ends;
    p.zone := cfg->>'zone';
    local_start := p.starts at time zone p.zone;
    boundary := date_trunc('month',local_start) + make_interval(days => (cfg->>'resetDay')::int - 1);
    if boundary <= local_start then boundary := boundary + interval '1 month'; end if;
    p.ends := boundary at time zone p.zone;
    insert into generation_periods(starts,ends,zone) values (p.starts,p.ends,p.zone);
  end loop;
  return p.starts;
end $$;

create or replace function generation_alert(month_start timestamptz) returns uuid language plpgsql as $$
declare
  cfg jsonb;
  total int;
  event_id uuid;
begin
  select settings into cfg from generation_policy for update;
  if (cfg->>'alerts')::boolean then
    select count(*) into total from generation_usage where period=month_start and is_video and not exempt and status='done';
    if total >= (cfg->>'threshold')::int then
      insert into generation_alerts(period,threshold,completed,cap)
        values(month_start,(cfg->>'threshold')::int,total,(cfg->>'cap')::int)
        on conflict do nothing returning id into event_id;
    end if;
  end if;
  return event_id;
end $$;

-- A manual copy inherits the source. Main-prompt versions and editable
-- copies start a new origin, even if they refer to an earlier revision.
alter table hyperframe_revisions add column if not exists video_origin uuid;
with recursive links as (
  select r.id, case
    when receipt.action='layers-fork' then r.parent_revision_id
    when receipt.action='retry-generation' then r.retry_of_revision_id
    when receipt.action is null and r.parent_revision_id is not null and r.retry_of_revision_id is null
      and exists(select 1 from hyperframe_layer_scenes where revision_id=r.id)
      and not exists(select 1 from hyperframe_layer_runs where revision_id=r.id and request->>'mode'='scene')
      then r.parent_revision_id end as parent
  from hyperframe_revisions r left join lateral (
    select action from hyperframe_requests q where q.project_id=r.project_id
      and q.result->>'revisionId'=r.id::text and action in ('layers-fork','retry-generation','legacy-editable-copy','generate')
    order by created_at limit 1
  ) receipt on true
), roots as (
  select id,id as origin from links where parent is null
  union all select l.id, roots.origin from links l join roots on l.parent=roots.id
)
update hyperframe_revisions r set video_origin=roots.origin from roots where r.id=roots.id and r.video_origin is null;

create or replace function generation_origin_for_scene() returns trigger language plpgsql as $$
begin
  update hyperframe_revisions r set video_origin=coalesce((
    select coalesce(src.video_origin,src.id) from hyperframe_revisions src where src.project_id=r.project_id
    and src.id=case when new.state='ready' then r.parent_revision_id
      when current_setting('klipmatic.retry',true)=r.retry_of_revision_id::text then r.retry_of_revision_id end
  ),r.id) where r.id=new.revision_id;
  return new;
end $$;
drop trigger if exists generation_link on hyperframe_layer_scenes;
create trigger generation_link before insert on hyperframe_layer_scenes for each row execute function generation_origin_for_scene();

-- Backfill only first successes (and drainable in-flight work) on initial
-- installation. Historical editing usage cannot be inferred from scene size.
select generation_period();
with candidates as (
  select coalesce(l.id,r.id) as run_id, p.user_id, coalesce(r.video_origin,r.id) as origin,
    coalesce(l.created_at,r.created_at) as started,
    case when l.status in ('queued','running') then 'held' else 'done' end as status
  from hyperframe_revisions r join projects p on p.id=r.project_id
  left join hyperframe_layer_runs l on l.revision_id=r.id and l.status<>'failed'
  where (l.id is not null or (r.source_status='ready' and not exists(
    select 1 from hyperframe_layer_scenes where revision_id=r.id)))
    and not exists(select 1 from hyperframe_requests q where q.project_id=r.project_id and action='release-smoke')
), original as (
  select distinct on (origin) * from candidates order by origin,status,started
)
insert into generation_usage(run_id,owner_id,origin,period,is_video,status,version,token_limit,created_at)
select run_id,user_id,origin,date_trunc('month',started at time zone 'Asia/Jakarta') at time zone 'Asia/Jakarta',
  true,status,1,1000000,started from original on conflict do nothing;
select generation_alert(generation_period());

create or replace function generation_admit() returns trigger language plpgsql as $$
declare
  policy generation_policy;
  tier jsonb;
  rev hyperframe_revisions;
  creator uuid;
  guest boolean;
  operator_request boolean;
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
  if first_video then
    select count(*),count(*) filter(where owner_id=creator),count(*) filter(where status='done')
      into total,own,complete from generation_usage where period=month_start and is_video and not exempt and status<>'failed';
    if complete >= (policy.settings->>'cap')::int then raise exception 'POOL_FULL'; end if;
    if total >= (policy.settings->>'cap')::int then raise exception 'POOL_PENDING'; end if;
    if own >= (tier->>'videos')::int then raise exception 'PERSONAL_LIMIT'; end if;
  else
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
drop trigger if exists generation_reserve on hyperframe_layer_runs;
create trigger generation_reserve before insert on hyperframe_layer_runs for each row execute function generation_admit();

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
  if settled.is_video and not settled.exempt and outcome='done' then
    event_id := generation_alert(settled.period);
    if event_id is not null then perform set_config('klipmatic.new_alert',event_id::text,true); end if;
  end if;
  return null;
end $$;
drop trigger if exists generation_finish on hyperframe_layer_runs;
create trigger generation_finish after update of status or delete on hyperframe_layer_runs
  for each row execute function generation_settle();

-- Uploading rows reserve bytes. The existing storage HEAD checks verify
-- actual object size before publishing. Count generated MP4s only once.
create index if not exists generation_upload_bytes on media_assets(project_id,user_id) include(bytes)
  where source='upload' and status in ('uploading','ready');
create index if not exists generation_export_bytes on hyperframe_exports(project_id,user_id) include(bytes)
  where status in ('uploading','ready');
create or replace function generation_storage() returns trigger language plpgsql as $$
declare
  cfg jsonb;
  project_bytes bigint;
  user_bytes bigint;
  shared_bytes bigint;
  added bigint := new.bytes;
  tier jsonb;
  guest boolean;
begin
  if new.bytes is null or new.status not in ('uploading','ready') then return new; end if;
  if current_setting('klipmatic.operator',true)=new.user_id::text then return new; end if;
  if tg_table_name='media_assets' then
    if new.source<>'upload' then return new; end if;
  end if;
  if tg_op='UPDATE' and old.status in ('uploading','ready') then
    added := added - coalesce(old.bytes,0);
  end if;
  if added<=0 then return new; end if;
  select settings into cfg from generation_policy for update;
  if tg_table_name='media_assets' then
    select coalesce((to_jsonb(u)->>'is_anonymous')::boolean,false) into guest from auth.users u where id=new.user_id;
    tier := cfg->(case when guest then 'guest' else 'registered' end);
    if not (tier->>'access')::boolean or (guest and new.media_type<>'image') or
      (new.media_type='image' and new.bytes>(tier->>'imageMiB')::bigint*1048576
        and exists(select 1 from hyperframe_projects where project_id=new.project_id))
      then raise exception 'INPUT_LIMIT'; end if;
  end if;
  select coalesce(sum(bytes) filter(where project_id=new.project_id),0),
    coalesce(sum(bytes) filter(where user_id=new.user_id),0),coalesce(sum(bytes),0)
    into project_bytes,user_bytes,shared_bytes from (
      select project_id,user_id,bytes from media_assets where source='upload' and status in ('uploading','ready')
      union all
      select project_id,user_id,bytes from hyperframe_exports where status in ('uploading','ready')
    ) files;
  if project_bytes+added>(cfg->>'projectMiB')::bigint*1048576 or
    user_bytes+added>(cfg->>'userMiB')::bigint*1048576 or
    shared_bytes+added>(cfg->>'sharedMiB')::bigint*1048576 then raise exception 'STORAGE_LIMIT'; end if;
  return new;
end $$;
drop trigger if exists generation_upload on media_assets;
create trigger generation_upload before insert or update of bytes,status on media_assets
  for each row execute function generation_storage();
drop trigger if exists generation_export on hyperframe_exports;
create trigger generation_export before insert or update of bytes,status on hyperframe_exports
  for each row execute function generation_storage();

do $$
declare
  obj text;
  client text;
begin
  foreach obj in array array['generation_policy','generation_periods','generation_usage','generation_calls',
      'generation_history','generation_alerts','generation_bursts'] loop
    execute format('alter table %I enable row level security',obj);
    execute format('revoke all on %I from public',obj);
    for client in select rolname from pg_roles where rolname in ('anon','authenticated') loop
      execute format('revoke all on %I from %I',obj,client);
    end loop;
  end loop;
  foreach obj in array array['generation_period()','generation_alert(timestamptz)','generation_admit()',
      'generation_settle()','generation_storage()','generation_origin_for_scene()'] loop
    execute format('revoke all on function %s from public',obj);
    for client in select rolname from pg_roles where rolname in ('anon','authenticated') loop
      execute format('revoke all on function %s from %I',obj,client);
    end loop;
  end loop;
end $$;
