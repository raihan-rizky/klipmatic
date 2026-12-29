create table transcription_checkpoint_runs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  source_id uuid not null references sources(id) on delete cascade,
  audio_digest text not null,
  duration_sec integer not null check (duration_sec > 0),
  profile_key text not null,
  artifact_id text not null,
  active_profile text not null default 'primary' check (active_profile in ('primary', 'fallback')),
  touched_at timestamptz not null default clock_timestamp(),
  unique (project_id, source_id, audio_digest, duration_sec, profile_key)
);

create index transcription_checkpoint_runs_expiry_idx on transcription_checkpoint_runs (touched_at, id);

create table transcription_checkpoint_windows (
  run_id uuid not null references transcription_checkpoint_runs(id) on delete cascade,
  profile text not null check (profile in ('primary', 'fallback')),
  ordinal integer not null check (ordinal >= 0),
  start_sample integer not null check (start_sample >= 0),
  end_sample integer not null check (end_sample > start_sample),
  result jsonb not null,
  primary key (run_id, profile, ordinal)
);

alter table transcription_checkpoint_runs enable row level security;
alter table transcription_checkpoint_runs force row level security;
alter table transcription_checkpoint_windows enable row level security;
alter table transcription_checkpoint_windows force row level security;
revoke all on transcription_checkpoint_runs, transcription_checkpoint_windows from public;

do $$
declare api_role text;
begin
  foreach api_role in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname=api_role) then
      execute format('revoke all on transcription_checkpoint_runs, transcription_checkpoint_windows from %I', api_role);
    end if;
  end loop;
end $$;
