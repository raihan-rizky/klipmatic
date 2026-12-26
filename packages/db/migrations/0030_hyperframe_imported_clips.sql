alter table hyperframe_revisions add column imported_clip_id uuid;

alter table hyperframe_revisions add constraint hyperframe_revisions_imported_clip_fk
  foreign key (imported_clip_id) references clips(id) on delete cascade;

create unique index hyperframe_revisions_imported_clip_uniq
  on hyperframe_revisions(imported_clip_id)
  where imported_clip_id is not null;

alter table hyperframe_revisions add constraint hyperframe_revisions_imported_clip_chk check (
  imported_clip_id is null or (
    source_status = 'pending' and render_status = 'pending'
    and candidate_key is null and candidate_hash is null
    and source_key is null and source_hash is null
    and poster_key is null and video_key is null and probe is null
  )
);
