#!/bin/sh
set -eu
export PGHOST="${PGHOST:-postgres}" PGUSER="${PGUSER:-postgres}" PGDATABASE="${PGDATABASE:-klipmatic}"
apply_if_missing() {
  if [ "$(psql -tAc "$1")" != "1" ]; then
    psql -v ON_ERROR_STOP=1 -1 -f "/migrations/$2.sql"
  fi
}
apply_if_missing "select 1 where to_regclass('public.jobs') is not null" 0000_init
apply_if_missing "select 1 where to_regclass('public.media_assets') is not null" 0001_media_assets
apply_if_missing "select 1 from information_schema.columns where table_schema='public' and table_name='clip_candidates' and column_name='thumbnail_status'" 0002_candidate_previews
apply_if_missing "select 1 from information_schema.columns where table_schema='public' and table_name='clip_candidates' and column_name='preview_status'" 0003_candidate_preview_renders
apply_if_missing "select 1 from information_schema.columns where table_schema='public' and table_name='sources' and column_name='provider'" 0004_source_provenance
apply_if_missing "select 1 from information_schema.columns where table_schema='public' and table_name='media_segments' and column_name='is_fixture'" 0005_segment_provenance
apply_if_missing "select 1 where to_regclass('public.hyperframe_projects') is not null" 0006_hyperframes
apply_if_missing "select 1 where to_regclass('public.download_session_state') is not null" 0007_browser_retry
apply_if_missing "select 1 where to_regclass('public.hyperframe_layer_scenes') is not null" 0008_hyperframe_layers
apply_if_missing "select 1 where to_regclass('public.worker_capacity') is not null" 0009_worker_job_control
