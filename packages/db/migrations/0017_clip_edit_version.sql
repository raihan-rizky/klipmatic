alter table clips
  add column if not exists edit_version integer not null default 0
    constraint clips_edit_version_check check (edit_version >= 0);
