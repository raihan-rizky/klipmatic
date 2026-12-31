do $$
declare
  candidates uuid[];
begin
  candidates := array(
    select a.id from media_assets a
    where a.source = 'upload' and a.status = 'uploading' and exists (
      select 1 from jobs j
      where j.type = 'probe_asset' and j.status in ('failed', 'dead')
        and j.project_id = a.project_id and j.user_id = a.user_id
        and worker_job_uuid(j.payload->>'asset_id') = a.id
    )
    order by a.id for update of a
  );

  update media_assets a set status = 'failed', updated_at = clock_timestamp()
  where a.id = any(candidates) and not exists (
    select 1 from jobs j
    where j.type = 'probe_asset' and j.status in ('queued', 'running', 'done')
      and j.project_id = a.project_id and j.user_id = a.user_id
      and worker_job_uuid(j.payload->>'asset_id') = a.id
  );
end $$;
