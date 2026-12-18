alter table hyperframe_layer_run_attempts
  add column luna_estimate_at timestamptz,
  add column luna_lower_at timestamptz,
  add column luna_upper_at timestamptz,
  add constraint hyperframe_layer_luna_estimate_chk check (
    num_nonnulls(luna_estimate_at, luna_lower_at, luna_upper_at) = 0
    or (num_nonnulls(luna_estimate_at, luna_lower_at, luna_upper_at) = 3
      and luna_estimate_at < luna_lower_at and luna_lower_at <= luna_upper_at)
  );
