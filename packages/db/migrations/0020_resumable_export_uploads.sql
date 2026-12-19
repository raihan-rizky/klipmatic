alter table hyperframe_artifact_gc
  add column multipart_upload_id text,
  add column multipart_part_bytes integer,
  add constraint hyperframe_artifact_gc_multipart_check check (
    (multipart_upload_id is null and multipart_part_bytes is null)
    or (multipart_upload_id is not null and multipart_part_bytes is not null
      and multipart_part_bytes >= 5242880 and delete_after is not null)
  );
