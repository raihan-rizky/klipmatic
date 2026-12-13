create table hyperframe_layer_scenes (
  revision_id uuid primary key,
  project_id uuid not null,
  document jsonb not null,
  pending jsonb not null default '[]',
  suggestions jsonb not null default '[]',
  touched_layers jsonb not null default '[]',
  layer_edit_sequences jsonb not null default '{}',
  edit_version integer not null default 0 check (edit_version >= 0),
  sequence bigint not null default 0 check (sequence >= 0),
  state text not null default 'ready' check (state in ('pending','generating','ready','failed')),
  error_message text,
  updated_at timestamptz not null default now(),
  foreign key (project_id, revision_id) references hyperframe_revisions(project_id, id) on delete cascade,
  check (jsonb_typeof(document) = 'object' and jsonb_typeof(pending) = 'array' and
         jsonb_typeof(suggestions) = 'array' and jsonb_typeof(touched_layers) = 'array'
         and jsonb_typeof(layer_edit_sequences) = 'object')
);

create table hyperframe_layer_runs (
  id uuid primary key,
  project_id uuid not null,
  revision_id uuid not null references hyperframe_layer_scenes(revision_id) on delete cascade,
  ordinal bigint not null,
  target_id text,
  request jsonb not null,
  status text not null default 'queued' check (status in ('queued','running','done','failed')),
  error_message text,
  created_at timestamptz not null default now(),
  foreign key (project_id, revision_id) references hyperframe_revisions(project_id, id) on delete cascade,
  unique (revision_id, ordinal)
);
create index hyperframe_layer_runs_target_idx on hyperframe_layer_runs(revision_id, target_id, ordinal desc);

create table hyperframe_exports (
  id uuid primary key,
  project_id uuid not null,
  user_id uuid not null,
  revision_id uuid not null,
  clip_id uuid,
  kind text not null check (kind in ('layers','timeline')),
  label text not null,
  snapshot jsonb not null,
  content_hash text not null check (content_hash ~ '^[a-f0-9]{64}$'),
  status text not null check (status in ('queued','rendering','uploading','ready','failed')),
  attempt integer not null default 1 check (attempt > 0),
  staging_key text,
  video_key text,
  bytes bigint,
  sha256 text,
  probe jsonb,
  error_message text,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  foreign key (project_id, user_id) references projects(id, user_id) on delete cascade,
  foreign key (project_id, revision_id) references hyperframe_revisions(project_id, id) on delete cascade,
  foreign key (clip_id) references clips(id) on delete set null,
  unique (project_id, id),
  check (status <> 'ready' or (video_key is not null and bytes > 0 and sha256 ~ '^[a-f0-9]{64}$' and probe is not null and completed_at is not null))
);
create index hyperframe_exports_shelf_idx on hyperframe_exports(user_id, completed_at desc) where status = 'ready';
create unique index hyperframe_exports_layer_snapshot_idx on hyperframe_exports(revision_id, content_hash) where kind = 'layers';

alter table media_assets add column export_id uuid;
alter table media_assets drop constraint media_assets_hyperframes_chk;
alter table media_assets add constraint media_assets_hyperframes_chk check (
  (source <> 'hyperframes' and revision_id is null and export_id is null) or
  (source = 'hyperframes' and (revision_id is null) <> (export_id is null)
    and project_id is not null and user_id is not null and media_type = 'video'
    and storage_key is not null and expires_at is null and candidate_clip_id is null)
);
alter table media_assets add foreign key (project_id, export_id) references hyperframe_exports(project_id, id) on delete cascade;
create unique index media_assets_export_uniq on media_assets(export_id) where export_id is not null;

alter table clips add column origin_export_id uuid;
alter table clips drop constraint clips_hyperframe_origin_chk;
alter table clips add constraint clips_hyperframe_origin_chk check (
  (origin_revision_id is null or origin_export_id is null) and
  (candidate_id is null or (origin_revision_id is null and origin_export_id is null))
);
alter table clips add foreign key (project_id, origin_export_id) references hyperframe_exports(project_id, id) on delete cascade;
create unique index clips_origin_export_uniq on clips(origin_export_id) where origin_export_id is not null;

alter table hyperframe_layer_scenes enable row level security;
alter table hyperframe_layer_runs enable row level security;
alter table hyperframe_exports enable row level security;
revoke all on hyperframe_layer_scenes, hyperframe_layer_runs, hyperframe_exports from public;

alter table jobs drop constraint jobs_type_chk;
alter table jobs add constraint jobs_type_chk check (type in (
  'ingest','transcribe','analyze','prepare_thumbnails','fetch_segments','probe_asset','render_previews',
  'hyperframes_generate','hyperframes_render','hyperframes_validate','hyperframes_layers','hyperframes_export'
));
alter table jobs add constraint jobs_layered_payload_chk check (
  (type <> 'hyperframes_validate' or (payload->>'revision_id' is not null and payload->>'stage_key' is not null)) and
  (type <> 'hyperframes_layers' or (payload->>'revision_id' is not null and payload->>'run_id' is not null)) and
  (type <> 'hyperframes_export' or (payload->>'export_id' is not null and payload->>'attempt' is not null))
);
create unique index jobs_hyperframe_validate_uniq on jobs ((payload->>'revision_id'), (payload->>'stage_key')) where type = 'hyperframes_validate';
create unique index jobs_hyperframe_layers_uniq on jobs ((payload->>'run_id')) where type = 'hyperframes_layers';
create unique index jobs_hyperframe_exports_uniq on jobs ((payload->>'export_id'), (payload->>'attempt')) where type = 'hyperframes_export';

-- Older generation workers can still finish a candidate while services roll.
create function route_hyperframe_validation() returns trigger language plpgsql as $$
begin
  if new.type = 'hyperframes_render' and new.payload->>'render_only' is distinct from 'true' then
    new.type := 'hyperframes_validate';
  end if;
  return new;
end $$;
create trigger hyperframe_validation_only before insert on jobs for each row execute function route_hyperframe_validation();

update jobs set type = 'hyperframes_validate', status = 'queued', locked_at = null, locked_by = null,
  attempts = 0, run_after = now(), updated_at = now()
where type = 'hyperframes_render' and status in ('queued','running') and payload->>'render_only' is distinct from 'true';

update jobs set max_attempts=greatest(attempts,1)
where type='hyperframes_render' and status in ('queued','running') and payload->>'render_only'='true';

update hyperframe_revisions r set render_status = 'pending', updated_at = now()
where r.render_status = 'rendering' and exists (
  select 1 from jobs j where j.type = 'hyperframes_validate' and j.status = 'queued'
    and j.project_id = r.project_id and j.payload->>'revision_id' = r.id::text
);

create function protect_hyperframe_export() returns trigger language plpgsql as $$
begin
  if row(new.project_id, new.user_id, new.revision_id, new.kind, new.snapshot, new.content_hash, new.label)
     is distinct from row(old.project_id, old.user_id, old.revision_id, old.kind, old.snapshot, old.content_hash, old.label)
     or (old.status = 'ready' and row(new.status, new.video_key, new.bytes, new.sha256, new.probe, new.completed_at)
       is distinct from row(old.status, old.video_key, old.bytes, old.sha256, old.probe, old.completed_at)) then
    raise exception 'Export snapshots and published files are immutable';
  end if;
  return new;
end $$;
create trigger hyperframe_export_immutable before update on hyperframe_exports for each row execute function protect_hyperframe_export();
