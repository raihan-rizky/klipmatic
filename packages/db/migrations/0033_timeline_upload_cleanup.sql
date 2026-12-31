create index hyperframe_exports_upload_cleanup_idx on hyperframe_exports (created_at, id)
  where kind='timeline' and status='uploading';
