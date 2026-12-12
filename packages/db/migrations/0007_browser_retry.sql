-- Immutable objects prevent a stale upload from overwriting a newer caption.
alter table clips add column precision_transcript_key text;
alter table clips add constraint clips_precision_transcript_key_chk check (
  precision_transcript_key is null or
  precision_transcript_key ~ ('^clip-transcripts/' || id::text || '/[a-f0-9]{64}[.]json$')
);

alter table jobs add column execution_meta jsonb not null default '{}';
alter table jobs add column continuation_of uuid references jobs(id);
alter table jobs add column retry_of uuid references jobs(id);
create unique index jobs_continuation_uniq on jobs(continuation_of, type) where continuation_of is not null;
create unique index jobs_retry_uniq on jobs(retry_of) where retry_of is not null;
alter table jobs add constraint jobs_execution_meta_chk check (
  jsonb_typeof(execution_meta) = 'object'
  and execution_meta - array['phase','reason','http_status','updated_at'] = '{}'
  and (not execution_meta ? 'phase' or execution_meta->>'phase' in
    ('preparing','resolving','captions','downloading','transcribing','analyzing','previews','retry_wait','failed','completed'))
  and (not execution_meta ? 'reason' or execution_meta->>'reason' ~ '^[A-Z][A-Z0-9_]{0,63}$')
  and (not execution_meta ? 'http_status' or (jsonb_typeof(execution_meta->'http_status') = 'number' and (execution_meta->>'http_status')::int between 100 and 599))
  and (not execution_meta ? 'updated_at' or execution_meta->>'updated_at' ~ '^[0-9T:.+Z -]{10,40}$')
);

-- Never publish this table: jobs uses REPLICA IDENTITY FULL and browser SELECT.
create table download_session_state (
  job_id uuid primary key references jobs(id) on delete cascade,
  worker_id text not null,
  fingerprints jsonb not null default '[]',
  updated_at timestamptz not null default clock_timestamp(),
  constraint download_session_fingerprints_chk check (
    jsonb_typeof(fingerprints) = 'array' and jsonb_array_length(fingerprints) <= 6
    and not jsonb_path_exists(fingerprints, '$[*] ? (@.type() != "string" || !(@ like_regex "^[a-f0-9]{64}$"))')
  )
);
create index download_session_worker_idx on download_session_state(worker_id, updated_at desc);
-- A job may move to another worker. Its mutable owner cannot represent the
-- previous worker's last lease, so retain one independent private snapshot.
create table download_worker_state (
  worker_id text primary key,
  fingerprint text not null check (fingerprint ~ '^[a-f0-9]{64}$'),
  updated_at timestamptz not null default clock_timestamp()
);
alter table download_worker_state enable row level security;
alter table download_worker_state force row level security;
revoke all on download_worker_state from public;
alter table download_session_state enable row level security;
alter table download_session_state force row level security;
revoke all on download_session_state from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname='authenticated') then
    revoke all on download_session_state from authenticated;
    revoke all on download_worker_state from authenticated;
  end if;
end $$;
