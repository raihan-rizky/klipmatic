alter table hyperframe_layer_run_attempts
  add column eta_lower_at timestamptz,
  add column eta_upper_at timestamptz;

create index hyperframe_layer_generation_cohort_idx on hyperframe_layer_run_attempts
  (mode, preset, has_media, finished_at desc) where outcome='completed';

create function refresh_layer_generation_estimate(p_run_id uuid, p_attempt integer)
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

create function estimate_layer_run_milestone() returns trigger language plpgsql as $$
begin
  if tg_op='INSERT' or row(new.claimed_at,new.media_started_at,new.dispatched_at,new.first_content_at,new.finished_at,
      new.slots is null,new.ready_count,jsonb_array_length(jsonb_path_query_array(new.slots,'$[*] ? (@.state == "skipped")')))
    is distinct from row(old.claimed_at,old.media_started_at,old.dispatched_at,old.first_content_at,old.finished_at,
      old.slots is null,old.ready_count,jsonb_array_length(jsonb_path_query_array(old.slots,'$[*] ? (@.state == "skipped")'))) then
    perform refresh_layer_generation_estimate(new.run_id,new.attempt);
  end if;
  return new;
end $$;

create trigger hyperframe_layer_estimate_milestone after insert or update of claimed_at,media_started_at,dispatched_at,first_content_at,slots,finished_at
  on hyperframe_layer_run_attempts for each row execute function estimate_layer_run_milestone();

revoke execute on function refresh_layer_generation_estimate(uuid,integer), estimate_layer_run_milestone() from public;
