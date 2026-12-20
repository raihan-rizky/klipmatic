alter table profiles         enable row level security;
alter table api_keys         enable row level security;
alter table sources          enable row level security;
alter table transcripts      enable row level security;
alter table llm_runs         enable row level security;
alter table projects         enable row level security;
alter table clip_candidates  enable row level security;
alter table media_segments   enable row level security;
alter table clips            enable row level security;
alter table media_assets     enable row level security;
alter table jobs             enable row level security;

-- Predikat tunggal untuk keterbacaan sumber. Semua tabel turunan memakainya,
-- sehingga aturan privasi hanya ditulis di satu tempat.
create or replace function public.can_read_source(sid uuid) returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from sources s
    where s.id = sid
      and (s.is_public or s.owner_user_id = auth.uid())
  );
$$;

drop policy if exists profiles_self on profiles;
create policy profiles_self on profiles
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Anonymous Auth sessions also use the authenticated PostgREST role.
-- Consult the account row so a stale claim cannot grant privileges.
create or replace function public.permanent_account() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists(select 1 from auth.users u where id=auth.uid()
    and not coalesce((to_jsonb(u)->>'is_anonymous')::boolean,false));
$$;

drop policy if exists api_keys_self on api_keys;
create policy api_keys_self on api_keys
  using (user_id = auth.uid() and public.permanent_account())
  with check (user_id = auth.uid() and public.permanent_account());

drop policy if exists sources_read on sources;
create policy sources_read on sources for select
  using (is_public or owner_user_id = auth.uid());
drop policy if exists sources_write on sources;
create policy sources_write on sources for insert
  with check (is_public = false and owner_user_id = auth.uid() and public.permanent_account());
drop policy if exists sources_update on sources;
create policy sources_update on sources for update
  using (owner_user_id = auth.uid()) with check (owner_user_id = auth.uid());

drop policy if exists transcripts_read on transcripts;
create policy transcripts_read on transcripts for select
  using (public.can_read_source(source_id));
drop policy if exists llm_runs_read on llm_runs;
create policy llm_runs_read on llm_runs for select
  using (public.can_read_source(source_id));
drop policy if exists media_segments_read on media_segments;
create policy media_segments_read on media_segments for select
  using (public.can_read_source(source_id));

drop policy if exists projects_self on projects;
create policy projects_self on projects
  using (user_id = auth.uid() and public.permanent_account())
  with check (user_id = auth.uid() and public.permanent_account());
drop policy if exists projects_guest_read on projects;
create policy projects_guest_read on projects for select using (user_id=auth.uid() and kind='hyperframes');

drop policy if exists clip_candidates_self on clip_candidates;
create policy clip_candidates_self on clip_candidates
  using (exists (select 1 from projects p
                 where p.id = project_id and p.user_id = auth.uid()))
  with check (exists (select 1 from projects p
                      where p.id = project_id and p.user_id = auth.uid()));

drop policy if exists clips_self on clips;
create policy clips_self on clips
  using (exists (select 1 from projects p
                 where p.id = project_id and p.user_id = auth.uid()))
  with check (exists (select 1 from projects p
                      where p.id = project_id and p.user_id = auth.uid()));

drop policy if exists media_assets_self on media_assets;
create policy media_assets_self on media_assets
  using (user_id = auth.uid() and source <> 'hyperframes' and public.permanent_account())
  with check (user_id = auth.uid() and source <> 'hyperframes' and public.permanent_account());
drop policy if exists media_assets_guest_read on media_assets;
create policy media_assets_guest_read on media_assets for select using (
  user_id=auth.uid() and source='upload' and exists (
    select 1 from projects p where p.id=project_id and p.user_id=auth.uid() and p.kind='hyperframes'
  )
);
drop policy if exists media_assets_generated_read on media_assets;
create policy media_assets_generated_read on media_assets for select
  using (source = 'hyperframes' and user_id = auth.uid() and exists (select 1 from projects p where p.id = project_id and p.user_id = auth.uid()));

drop policy if exists jobs_self on jobs;
create policy jobs_self on jobs for select
  using (user_id = auth.uid());

alter table hyperframe_projects enable row level security;
alter table hyperframe_revisions enable row level security;
alter table hyperframe_generation_runs enable row level security;
alter table hyperframe_revision_inputs enable row level security;
alter table hyperframe_requests enable row level security;
alter table hyperframe_artifact_gc enable row level security;

drop policy if exists hyperframe_projects_read on hyperframe_projects;
create policy hyperframe_projects_read on hyperframe_projects for select using (
  exists (select 1 from projects p where p.id = project_id and p.user_id = auth.uid())
);
drop policy if exists hyperframe_revisions_read on hyperframe_revisions;
create policy hyperframe_revisions_read on hyperframe_revisions for select using (
  exists (select 1 from projects p where p.id = project_id and p.user_id = auth.uid())
);
drop policy if exists hyperframe_inputs_read on hyperframe_revision_inputs;
create policy hyperframe_inputs_read on hyperframe_revision_inputs for select using (
  exists (select 1 from projects p where p.id = project_id and p.user_id = auth.uid())
);
drop policy if exists hyperframe_runs_read on hyperframe_generation_runs;
create policy hyperframe_runs_read on hyperframe_generation_runs for select using (
  exists (select 1 from hyperframe_revisions r join projects p on p.id = r.project_id where r.id = revision_id and p.user_id = auth.uid())
);
drop policy if exists hyperframe_requests_read on hyperframe_requests;
create policy hyperframe_requests_read on hyperframe_requests for select using (user_id = auth.uid());

do $$ begin
  if to_regclass('public.clip_scene_sources') is not null then
    alter table clip_scene_sources enable row level security;
    drop policy if exists clip_scene_sources_read on clip_scene_sources;
    create policy clip_scene_sources_read on clip_scene_sources for select using (
      exists (select 1 from clips c join projects p on p.id=c.project_id where c.id=clip_id and p.user_id=auth.uid())
    );
  end if;
end $$;
