#!/bin/sh
set -eu

psql -v ON_ERROR_STOP=1 -c 'CREATE SCHEMA IF NOT EXISTS klipmatic_migrations; CREATE TABLE IF NOT EXISTS klipmatic_migrations.applied (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());'
for file in /migrations/*.sql /sql/010_supabase_profiles.sql /sql/900_rls.sql /sql/910_realtime.sql; do
  name=$(basename "$file")
  # Policies change when additive migrations introduce new tables or ownership rules.
  if [ "$name" = 900_rls.sql ] || [ "$(psql -At -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM klipmatic_migrations.applied WHERE name = '$name'")" = 0 ]; then
    {
      printf 'BEGIN;\n'
      cat "$file"
      printf "\nINSERT INTO klipmatic_migrations.applied (name) VALUES ('%s') ON CONFLICT (name) DO UPDATE SET applied_at = now();\nCOMMIT;\n" "$name"
    } | psql -v ON_ERROR_STOP=1
  fi
done
psql -v ON_ERROR_STOP=1 -c 'GRANT USAGE ON SCHEMA public TO authenticated; GRANT SELECT ON public.jobs TO authenticated;'
