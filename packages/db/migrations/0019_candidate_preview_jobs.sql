alter table clip_candidates drop constraint clip_candidates_preview_status_chk;
alter table clip_candidates add constraint clip_candidates_preview_status_chk
  check (preview_status in ('deferred','pending','rendering','ready','failed'));

alter table jobs drop constraint jobs_type_chk;
alter table jobs add constraint jobs_type_chk check (type in (
  'ingest','transcribe','analyze','prepare_thumbnails','fetch_segments','probe_asset','render_previews',
  'render_candidate_preview','hyperframes_generate','hyperframes_render','hyperframes_validate',
  'hyperframes_layers','hyperframes_export'
));
alter table jobs add constraint jobs_candidate_preview_payload_chk
  check (type <> 'render_candidate_preview' or worker_job_uuid(payload->>'candidate_id') is not null);

create unique index jobs_candidate_preview_active_idx on jobs ((payload->>'candidate_id'))
  where type = 'render_candidate_preview' and status in ('queued','running');
create index jobs_candidate_preview_latest_idx on jobs (project_id, (payload->>'candidate_id'), created_at desc, id desc)
  where type = 'render_candidate_preview';

create or replace function worker_deadline_seconds(feature text) returns integer
language sql immutable strict
as $$
  select case
    when feature in ('ingest','fetch_segments','prepare_thumbnails','render_previews','render_candidate_preview') then 2700
    when feature = 'probe_asset' then 600
    when feature = 'transcribe' then 1800
    when feature = 'analyze' then 900
    when feature in ('hyperframes_generate','hyperframes_layers') then 1200
    when feature in ('hyperframes_validate','hyperframes_render','hyperframes_export') then 900
  end
$$;
