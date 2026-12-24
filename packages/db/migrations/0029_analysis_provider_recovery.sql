create table analysis_provider_runs (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references sources(id) on delete cascade,
  scope_key text not null,
  created_at timestamptz not null default clock_timestamp(),
  first_failure_at timestamptz,
  cutoff_at timestamptz,
  calls integer not null default 0,
  ineligible_routes text[] not null default '{}',
  lease_job_id uuid,
  lease_worker_id text,
  lease_attempt integer,
  lease_until timestamptz
);

create index analysis_provider_runs_scope_idx on analysis_provider_runs (scope_key, created_at desc);

alter table jobs add column analysis_provider_run_id uuid references analysis_provider_runs(id) on delete set null;

create table analysis_provider_cooldowns (
  route_key text primary key,
  retry_at timestamptz not null
);

alter table analysis_provider_runs enable row level security;
alter table analysis_provider_cooldowns enable row level security;
revoke all on analysis_provider_runs, analysis_provider_cooldowns from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname='anon') then
    revoke all on analysis_provider_runs, analysis_provider_cooldowns from anon;
  end if;
  if exists (select 1 from pg_roles where rolname='authenticated') then
    revoke all on analysis_provider_runs, analysis_provider_cooldowns from authenticated;
  end if;
end $$;
