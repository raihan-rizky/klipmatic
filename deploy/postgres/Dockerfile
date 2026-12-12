FROM supabase/postgres:17.6.1.136
COPY roles.sql /docker-entrypoint-initdb.d/init-scripts/99-klipmatic-roles.sql
COPY realtime.sql /docker-entrypoint-initdb.d/migrations/99-klipmatic-realtime.sql
