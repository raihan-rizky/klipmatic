create table if not exists clip_scene_sources (
  id uuid primary key default gen_random_uuid(),
  clip_id uuid not null references clips(id) on delete cascade,
  request_key uuid not null,
  origin_kind text not null check (origin_kind in ('revision','export')),
  origin_id uuid not null,
  group_id text,
  document jsonb not null,
  images jsonb not null default '{}',
  ready boolean not null default false,
  unique (clip_id, request_key)
);
alter table clip_scene_sources enable row level security;

create or replace function release_clip_scene_images() returns trigger language plpgsql as $$
begin
  update hyperframe_artifact_gc set delete_after = now()
  where object_key in (select value->>'key' from jsonb_each(old.images));
  return old;
end $$;
drop trigger if exists clip_scene_source_deleted on clip_scene_sources;
create trigger clip_scene_source_deleted after delete on clip_scene_sources
  for each row execute function release_clip_scene_images();
