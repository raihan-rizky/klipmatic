alter table projects add column kind text not null default 'clipper';
alter table projects alter column source_id drop not null;
alter table projects add constraint projects_kind_chk check (kind in ('clipper','hyperframes'));
alter table projects add constraint projects_source_chk check ((kind = 'hyperframes' and source_id is null) or (kind = 'clipper' and source_id is not null));
alter table projects add constraint projects_id_kind_uniq unique (id, kind);
alter table projects add constraint projects_id_user_uniq unique (id, user_id);

create table hyperframe_projects (
  project_id uuid primary key,
  kind text not null default 'hyperframes' check (kind = 'hyperframes'),
  draft jsonb not null default '{"prompt":"","starterId":null,"output":{"width":1080,"height":1920,"fps":30,"duration":15},"assetIds":[],"baseRevisionId":null}',
  draft_version integer not null default 0,
  active_revision_id uuid,
  selected_revision_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (project_id, kind) references projects (id, kind) on delete cascade
);

create table hyperframe_revisions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references hyperframe_projects(project_id) on delete cascade,
  number integer not null check (number > 0),
  parent_revision_id uuid,
  retry_of_revision_id uuid,
  input jsonb not null,
  starter jsonb,
  resolved_style jsonb,
  source_status text not null default 'pending' check (source_status in ('pending','generating','validating','ready','failed')),
  render_status text not null default 'pending' check (render_status in ('pending','rendering','ready','failed')),
  repair_attempt integer not null default 0 check (repair_attempt between 0 and 1),
  candidate_key text,
  candidate_hash text,
  source_key text,
  source_hash text,
  poster_key text,
  video_key text,
  probe jsonb,
  runtime_version text,
  provider text,
  model text,
  error_code text,
  error_message text,
  diagnostics text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint hyperframe_revisions_project_id_uniq unique (project_id, id),
  constraint hyperframe_revisions_number_uniq unique (project_id, number),
  foreign key (project_id, parent_revision_id) references hyperframe_revisions(project_id, id),
  foreign key (project_id, retry_of_revision_id) references hyperframe_revisions(project_id, id),
  check (source_status <> 'ready' or (source_key is not null and source_hash is not null and poster_key is not null)),
  check (render_status <> 'ready' or (source_status = 'ready' and video_key is not null and probe is not null))
);
alter table hyperframe_projects add foreign key (project_id, active_revision_id) references hyperframe_revisions(project_id, id) deferrable initially deferred;
alter table hyperframe_projects add foreign key (project_id, selected_revision_id) references hyperframe_revisions(project_id, id) deferrable initially deferred;

create table hyperframe_generation_runs (
  id uuid primary key default gen_random_uuid(),
  revision_id uuid not null references hyperframe_revisions(id) on delete cascade,
  attempt integer not null check (attempt between 0 and 1),
  status text not null default 'prepared' check (status in ('prepared','dispatched','responded','failed')),
  response_key text,
  response_hash text,
  prompt_version text,
  input_hash text,
  usage jsonb,
  provider text,
  model text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint hyperframe_generation_runs_attempt_uniq unique (revision_id, attempt)
);

alter table media_assets add constraint media_assets_project_id_uniq unique (project_id, id);
create table hyperframe_revision_inputs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  revision_id uuid not null,
  asset_id uuid,
  path text not null,
  mime_type text not null check (mime_type in ('image/png','image/jpeg','image/webp')),
  snapshot_key text,
  sha256 text,
  bytes bigint,
  hold_until timestamptz default now() + interval '2 hours',
  created_at timestamptz not null default now(),
  foreign key (project_id, revision_id) references hyperframe_revisions(project_id, id) on delete cascade,
  foreign key (project_id, asset_id) references media_assets(project_id, id) on delete set null (asset_id),
  constraint hyperframe_revision_inputs_path_uniq unique (revision_id, path),
  constraint hyperframe_revision_inputs_asset_uniq unique (revision_id, asset_id),
  check (snapshot_key is null or (sha256 is not null and bytes > 0))
);
create index hyperframe_inputs_hold_idx on hyperframe_revision_inputs(asset_id, hold_until) where snapshot_key is null;

create table hyperframe_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(user_id) on delete cascade,
  request_key uuid not null,
  action text not null,
  payload_hash text not null,
  project_id uuid references projects(id) on delete cascade,
  result jsonb,
  created_at timestamptz not null default now(),
  constraint hyperframe_requests_key_uniq unique (user_id, request_key)
);

create table hyperframe_artifact_gc (
  object_key text primary key,
  project_id uuid not null,
  delete_after timestamptz,
  created_at timestamptz not null default now()
);
create index hyperframe_artifact_gc_due_idx on hyperframe_artifact_gc(delete_after) where delete_after is not null;

alter table media_assets add column revision_id uuid;
alter table media_assets add column sha256 text;
alter table media_assets add constraint media_assets_sha256_chk check (sha256 is null or sha256 ~ '^[a-f0-9]{64}$');
alter table media_assets add foreign key (project_id, user_id) references projects(id, user_id) on delete cascade;
alter table media_assets drop constraint media_assets_source_chk;
alter table media_assets add constraint media_assets_source_chk check (source in ('candidate','upload','hyperframes'));
alter table media_assets add constraint media_assets_hyperframes_chk check (
  (source <> 'hyperframes' and revision_id is null) or
  (source = 'hyperframes' and revision_id is not null and project_id is not null and user_id is not null and media_type = 'video' and storage_key is not null and expires_at is null and candidate_clip_id is null)
);
alter table media_assets add foreign key (project_id, revision_id) references hyperframe_revisions(project_id, id) on delete cascade;
create unique index media_assets_revision_uniq on media_assets(revision_id) where revision_id is not null;

alter table clips add column origin_revision_id uuid;
alter table clips add constraint clips_hyperframe_origin_chk check (origin_revision_id is null or candidate_id is null);
alter table clips add foreign key (project_id, origin_revision_id) references hyperframe_revisions(project_id, id) on delete cascade;
create unique index clips_origin_revision_uniq on clips(origin_revision_id) where origin_revision_id is not null;

alter table jobs drop constraint jobs_type_chk;
alter table jobs add constraint jobs_type_chk check (type in ('ingest','transcribe','analyze','prepare_thumbnails','fetch_segments','probe_asset','render_previews','hyperframes_generate','hyperframes_render'));
alter table jobs add constraint jobs_hyperframe_payload_chk check (type not in ('hyperframes_generate','hyperframes_render') or (payload->>'revision_id' is not null and payload->>'stage_key' is not null));
create unique index jobs_hyperframe_stage_uniq on jobs (type, (payload->>'revision_id'), (payload->>'stage_key')) where type in ('hyperframes_generate','hyperframes_render');

create function protect_hyperframe_revision() returns trigger language plpgsql as $$
begin
  if row(new.project_id, new.number, new.input, new.starter, new.parent_revision_id, new.retry_of_revision_id)
     is distinct from row(old.project_id, old.number, old.input, old.starter, old.parent_revision_id, old.retry_of_revision_id) then
    raise exception 'Revision inputs are immutable';
  end if;
  if old.source_status = 'ready' and row(new.source_status, new.source_key, new.source_hash, new.poster_key, new.runtime_version, new.resolved_style)
     is distinct from row(old.source_status, old.source_key, old.source_hash, old.poster_key, old.runtime_version, old.resolved_style) then
    raise exception 'Published source is immutable';
  end if;
  if old.render_status = 'ready' and row(new.render_status, new.video_key, new.probe)
     is distinct from row(old.render_status, old.video_key, old.probe) then
    raise exception 'Published video is immutable';
  end if;
  return new;
end $$;
create trigger hyperframe_revision_immutable before update on hyperframe_revisions for each row execute function protect_hyperframe_revision();

create function queue_hyperframe_project_cleanup() returns trigger language plpgsql as $$
begin
  if old.kind = 'hyperframes' then
    update hyperframe_artifact_gc set delete_after = now() + interval '24 hours' where project_id = old.id;
    insert into hyperframe_artifact_gc (object_key, project_id, delete_after)
      select storage_key, old.id, now() + interval '24 hours' from media_assets where project_id = old.id and source = 'upload' and storage_key is not null
      on conflict (object_key) do update set delete_after = now() + interval '24 hours';
    delete from media_assets where project_id = old.id and source = 'hyperframes';
    update media_assets set status = 'expired', expires_at = now() where project_id = old.id and source = 'upload';
  end if;
  return old;
end $$;
create trigger hyperframe_project_cleanup before delete on projects for each row execute function queue_hyperframe_project_cleanup();
