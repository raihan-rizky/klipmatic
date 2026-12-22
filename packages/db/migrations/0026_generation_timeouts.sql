update generation_policy set settings = settings || '{
  "generationTimeoutMinutes":30,"providerIdleTimeoutMinutes":10,"providerResponseTimeoutMinutes":20
}'::jsonb;

alter table generation_policy add constraint generation_timeout_limits check ((
  (settings->>'generationTimeoutMinutes')::int between 1 and 120
  and (settings->>'providerIdleTimeoutMinutes')::int >= 1
  and (settings->>'providerResponseTimeoutMinutes')::int between
    (settings->>'providerIdleTimeoutMinutes')::int and (settings->>'generationTimeoutMinutes')::int
) is true);

create or replace function worker_deadline_seconds(feature text) returns integer
language sql stable strict
as $$
  select case
    when feature in ('ingest','fetch_segments','prepare_thumbnails','render_previews','render_candidate_preview') then 2700
    when feature = 'probe_asset' then 600
    when feature = 'transcribe' then 1800
    when feature = 'analyze' then 900
    when feature in ('hyperframes_generate','hyperframes_layers') then coalesce((
      select (settings->>'generationTimeoutMinutes')::int * 60 from public.generation_policy where singleton
    ), 1800)
    when feature in ('hyperframes_validate','hyperframes_render','hyperframes_export') then 900
  end
$$;
