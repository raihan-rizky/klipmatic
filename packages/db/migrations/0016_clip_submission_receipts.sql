create table clip_submission_receipts (
  user_id uuid not null references profiles(user_id) on delete cascade,
  request_key uuid not null,
  payload_hash text not null,
  -- Keep the original result even if a project or job is later removed.
  project_id uuid,
  job_id uuid,
  created_at timestamptz not null default now(),
  constraint clip_submission_receipts_pkey primary key (user_id, request_key),
  constraint clip_submission_receipts_result_chk check ((project_id is null) = (job_id is null))
);

alter table clip_submission_receipts enable row level security;
