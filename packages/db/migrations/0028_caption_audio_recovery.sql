alter table download_session_state
  add column caption_recovery_attempt integer,
  add constraint download_session_caption_recovery_attempt_chk check (caption_recovery_attempt > 1);
