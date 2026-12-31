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
apply_if_missing "select 1 from information_schema.columns where table_schema='public' and table_name='hyperframe_exports' and column_name='browser_lease_id'" 0010_browser_layer_exports
apply_if_missing "select 1 from pg_constraint where conname='jobs_no_server_final_render' and conrelid='public.jobs'::regclass" 0011_client_render_cutover
apply_if_missing "select 1 where to_regclass('public.hyperframe_layer_run_attempts') is not null" 0012_hyperframe_generation_progress
apply_if_missing "select 1 from information_schema.columns where table_schema='public' and table_name='hyperframe_layer_run_attempts' and column_name='eta_lower_at'" 0013_hyperframe_generation_estimates
apply_if_missing "select 1 from information_schema.columns where table_schema='public' and table_name='hyperframe_layer_run_attempts' and column_name='first_text_at'" 0014_hyperframe_stream_milestones
apply_if_missing "select 1 from information_schema.columns where table_schema='public' and table_name='jobs' and column_name='luna_estimate'" 0015_luna_generation_estimate
apply_if_missing "select 1 where to_regclass('public.clip_submission_receipts') is not null" 0016_clip_submission_receipts
apply_if_missing "select 1 from information_schema.columns where table_schema='public' and table_name='clips' and column_name='edit_version'" 0017_clip_edit_version
apply_if_missing "select 1 where to_regclass('public.worker_job_limits') is not null" 0018_worker_job_limits
apply_if_missing "select 1 where to_regclass('public.jobs_candidate_preview_active_idx') is not null" 0019_candidate_preview_jobs
apply_if_missing "select 1 from information_schema.columns where table_schema='public' and table_name='hyperframe_artifact_gc' and column_name='multipart_upload_id'" 0020_resumable_export_uploads
apply_if_missing "select 1 where to_regclass('public.generation_policy') is not null" 0021_generation_policy
apply_if_missing "select 1 where to_regclass('public.video_key_actions') is not null" 0022_personal_video_keys
apply_if_missing "select 1 where to_regclass('public.clip_scene_sources') is not null" 0023_clip_scene_sources
apply_if_missing "select 1 from information_schema.columns where table_schema='public' and table_name='video_key_actions' and column_name='allow_style_review'" 0024_style_review_grant
apply_if_missing "select 1 from information_schema.columns where table_schema='public' and table_name='clips' and column_name='initialize_reframe'" 0025_candidate_analysis
apply_if_missing "select 1 from pg_constraint where conname='generation_timeout_limits' and conrelid='public.generation_policy'::regclass" 0026_generation_timeouts
apply_if_missing "select 1 where to_regprocedure('public.worker_transcribe_deadline_seconds(numeric)') is not null" 0027_transcription_deadline
apply_if_missing "select 1 from information_schema.columns where table_schema='public' and table_name='download_session_state' and column_name='caption_recovery_attempt'" 0028_caption_audio_recovery
apply_if_missing "select 1 where to_regclass('public.analysis_provider_runs') is not null" 0029_analysis_provider_recovery
apply_if_missing "select 1 from information_schema.columns where table_schema='public' and table_name='hyperframe_revisions' and column_name='imported_clip_id'" 0030_hyperframe_imported_clips
apply_if_missing "select 1 where to_regprocedure('public.worker_generation_quality_seconds(text)') is not null" 0031_editor_generation_quality
apply_if_missing "select 1 where to_regclass('public.transcription_checkpoint_runs') is not null" 0032_transcription_checkpoints
apply_if_missing "select 1 where to_regclass('public.hyperframe_exports_upload_cleanup_idx') is not null" 0033_timeline_upload_cleanup
psql -v ON_ERROR_STOP=1 -1 -f /migrations/0034_settle_failed_upload_probes.sql
