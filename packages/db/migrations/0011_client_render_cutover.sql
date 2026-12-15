lock table jobs in share row exclusive mode;

do $$
begin
  if exists (select 1 from jobs where type in ('hyperframes_export', 'hyperframes_render', 'hyperframes_validate', 'hyperframes_generate') and status = 'running') then
    raise exception 'Browser export cutover requires the running legacy claims to settle';
  end if;
end $$;

update jobs set status = 'failed', error_code = 'BROWSER_EXPORT_REQUIRED',
  error_msg = 'Open the project to continue in the browser.', updated_at = now()
where type in ('hyperframes_export', 'hyperframes_render', 'hyperframes_validate', 'hyperframes_generate') and status = 'queued';

update hyperframe_exports set browser_layer_export = true, status = 'failed',
  error_message = 'Retry this saved snapshot to render it on this device.'
where kind = 'layers' and not browser_layer_export and status <> 'ready';

update hyperframe_projects p set active_revision_id = null, updated_at = now()
where exists (
  select 1 from jobs j where j.project_id = p.project_id and j.error_code = 'BROWSER_EXPORT_REQUIRED'
  and j.type in ('hyperframes_render', 'hyperframes_validate', 'hyperframes_generate')
  and j.payload->>'revision_id' = p.active_revision_id::text
);

alter table jobs add constraint jobs_no_server_final_render check (
  type not in ('hyperframes_export', 'hyperframes_render', 'hyperframes_validate', 'hyperframes_generate')
  or status not in ('queued', 'running')
);
