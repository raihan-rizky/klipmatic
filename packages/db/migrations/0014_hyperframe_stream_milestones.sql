alter table hyperframe_layer_run_attempts
  add column first_text_at timestamptz,
  add column first_plan_at timestamptz,
  add column first_layer_at timestamptz,
  add column rejected_records integer not null default 0 check (rejected_records >= 0),
  add column reasoning_effort text not null default 'max',
  add column generation_path text not null default 'layers';

create or replace function refresh_layer_generation_estimate(p_run_id uuid, p_attempt integer)
returns void language plpgsql as $$
declare
  active hyperframe_layer_run_attempts;
  milestone timestamptz;
  phase text;
  remaining integer;
  samples integer;
  lower_seconds double precision;
  upper_seconds double precision;
begin
  select * into active from hyperframe_layer_run_attempts where run_id=p_run_id and attempt=p_attempt;
  if not found then return; end if;

  if active.first_content_at is not null or active.first_ready_at is not null then
    phase := 'layers';
    select coalesce(max((slot->>'settledAt')::timestamptz),active.first_content_at,active.first_ready_at),
      count(*) filter (where slot->>'state'='pending')
    into milestone,remaining from jsonb_array_elements(active.slots) slot;
  elsif active.first_text_at is not null then
    phase := 'receiving'; milestone := active.first_text_at;
  elsif active.dispatched_at is not null then
    phase := 'response'; milestone := active.dispatched_at;
  elsif active.media_started_at is not null then
    phase := 'media'; milestone := active.media_started_at;
  elsif active.claimed_at is not null then
    phase := 'claim'; milestone := active.claimed_at;
  else
    phase := 'queue'; milestone := active.queued_at;
  end if;

  if active.finished_at is null and (phase <> 'layers' or remaining > 0) then
    with comparable as (
      select a.finished_at, case phase
        when 'queue' then a.queued_at
        when 'claim' then a.claimed_at
        when 'media' then a.media_started_at
        when 'response' then a.dispatched_at
        when 'receiving' then a.first_text_at
        when 'layers' then case
          when a.slots is not null and jsonb_array_length(a.slots) >= remaining
            and not exists (select 1 from jsonb_array_elements(a.slots) slot where slot->>'state'<>'ready')
          then case when jsonb_array_length(a.slots)=remaining then a.first_content_at else (
            select (slot->>'settledAt')::timestamptz from jsonb_array_elements(a.slots) slot
            order by (slot->>'settledAt')::timestamptz
            offset greatest(jsonb_array_length(a.slots)-remaining-1,0) limit 1
          ) end
        end
      end as observed_at
      from hyperframe_layer_run_attempts a
      where a.mode=active.mode and a.preset=active.preset and a.has_media=active.has_media and a.outcome='completed'
        and a.reasoning_effort=active.reasoning_effort and a.generation_path=active.generation_path
        and a.finished_at >= clock_timestamp()-interval '30 days' and a.run_id <> active.run_id
    ), durations as (
      select extract(epoch from (finished_at-observed_at))::double precision seconds
      from comparable where observed_at is not null and finished_at >= observed_at order by finished_at desc limit 60
    )
    select count(*), percentile_cont(.2) within group (order by seconds), percentile_cont(.8) within group (order by seconds)
    into samples,lower_seconds,upper_seconds from durations;
  end if;

  update hyperframe_layer_run_attempts set
    eta_lower_at=case when samples >= 20 then milestone + make_interval(secs => lower_seconds) end,
    eta_upper_at=case when samples >= 20 then milestone + make_interval(secs => upper_seconds) end
  where run_id=p_run_id and attempt=p_attempt;
end $$;

create function estimate_received_layer_text() returns trigger language plpgsql as $$
begin
  perform refresh_layer_generation_estimate(new.run_id, new.attempt);
  return new;
end $$;

revoke execute on function estimate_received_layer_text() from public;

create trigger hyperframe_layer_received_text after update of first_text_at on hyperframe_layer_run_attempts
  for each row when (old.first_text_at is distinct from new.first_text_at) execute function estimate_received_layer_text();
