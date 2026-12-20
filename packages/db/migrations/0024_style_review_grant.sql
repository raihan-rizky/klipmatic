-- A confirmed styled creation can make one additional call to compare rendered frames.
-- Existing grants authorize the original single dispatch.
alter table video_key_actions
  add column allow_style_review boolean not null default false,
  add column style_reviewed_at timestamptz,
  add constraint style_review_after_generation check
    (style_reviewed_at is null or (allow_style_review and dispatched_at is not null));
