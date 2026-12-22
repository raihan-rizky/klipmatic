alter table clip_candidates
  add column base_score numeric(4,3) check (base_score between 0 and 1),
  add column analysis_evidence jsonb not null default '{}' check (jsonb_typeof(analysis_evidence) = 'object'),
  add column reframe_path jsonb check (jsonb_typeof(reframe_path) = 'object');

alter table clips add column initialize_reframe boolean not null default false;
