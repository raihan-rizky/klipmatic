#!/bin/sh
# Destructive test: requires an EMPTY disposable database and the normal /sql,
# /migrations and /migrate-production.sh mounts from the migration image.
set -eu
: "${PGDATABASE:?Set a disposable database}"
case "$PGDATABASE" in klipmatic_browser_upgrade_test) ;; *) echo 'Refusing non-test database' >&2; exit 2;; esac
test "$(psql -Atc "select count(*) from pg_tables where schemaname='public'")" = 0
psql -v ON_ERROR_STOP=1 -f /sql/000_auth_shim.sql
psql -v ON_ERROR_STOP=1 <<'SQL'
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
create schema klipmatic_migrations;
create table klipmatic_migrations.applied(name text primary key,applied_at timestamptz not null default now());
create publication supabase_realtime;
SQL
for file in /migrations/000[0-6]_*.sql; do
  psql -v ON_ERROR_STOP=1 -1 -f "$file"
  name=$(basename "$file")
  psql -v ON_ERROR_STOP=1 -c "insert into klipmatic_migrations.applied(name) values ('$name')"
done
psql -v ON_ERROR_STOP=1 <<'SQL'
insert into auth.users(id,email) values('00000000-0000-4000-8000-000000000001','upgrade@test.invalid');
insert into profiles(user_id,display_name) values('00000000-0000-4000-8000-000000000001','Preserved account');
insert into sources(id,kind,external_id,is_public,url_original,status)
values('00000000-0000-4000-8000-000000000002','youtube','upgrade0001',true,'https://youtu.be/upgrade0001','ready');
insert into projects(id,user_id,source_id,title) values('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','Preserved project');
insert into jobs(id,type,payload,project_id,user_id) values('00000000-0000-4000-8000-000000000004','ingest','{}','00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001');
SQL
sh /migrate-production.sh
sh /migrate-production.sh
psql -v ON_ERROR_STOP=1 <<'SQL'
do $$ begin
  assert (select count(*) from klipmatic_migrations.applied where name='0007_browser_retry.sql')=1;
  assert (select count(*) from profiles where display_name='Preserved account')=1;
  assert (select count(*) from projects where title='Preserved project' and kind='clipper')=1;
  assert (select count(*) from jobs)=1;
  assert to_regclass('public.hyperframe_projects') is not null;
  assert not has_table_privilege('authenticated','download_session_state','SELECT');
  assert not has_table_privilege('authenticated','download_worker_state','SELECT');
  assert not exists(select 1 from pg_publication_tables where tablename='download_session_state');
  assert not exists(select 1 from pg_publication_tables where tablename='download_worker_state');
  assert exists(select 1 from pg_publication_tables where tablename='jobs' and pubname='supabase_realtime');
end $$;
insert into download_session_state(job_id,worker_id,fingerprints) values('00000000-0000-4000-8000-000000000004','fixture',jsonb_build_array(repeat('a',64)));
grant select on download_session_state to authenticated;
set role authenticated;
do $$ begin assert (select count(*) from download_session_state)=0; end $$;
reset role;
revoke select on download_session_state from authenticated;
SQL
printf 'Upgrade 0000-0006 -> 0007, repeated production runner, preservation and private RLS: PASS\n'
