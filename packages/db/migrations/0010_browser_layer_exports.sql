alter table hyperframe_exports
  add column browser_layer_export boolean not null default false,
  add column browser_lease_id uuid,
  add column browser_lease_expires_at timestamptz,
  add constraint hyperframe_browser_lease_chk check (
    (browser_lease_id is null) = (browser_lease_expires_at is null)
    and (browser_lease_id is null or (browser_layer_export and kind = 'layers'))
  );
