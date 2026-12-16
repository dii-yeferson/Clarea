begin;

create table public.monitoring_simulation_people (
  owner_id uuid not null references auth.users(id) on delete cascade,
  person_no integer not null check (person_no between 1 and 50),
  day_offset integer not null check (day_offset between 0 and 29),
  edad integer not null check (edad between 18 and 79),
  sexo text not null check (sexo in ('F', 'M', 'No especificado')),
  outcome text not null check (outcome in ('succeeded', 'rejected', 'failed')),
  alerted boolean not null,
  lab_confirmed boolean not null,
  preview_rejected boolean not null,
  latency_ms integer not null check (latency_ms > 0),
  version text not null check (version in ('simulado-v1', 'simulado-v2')),
  check ((not alerted and not lab_confirmed) or outcome = 'succeeded'),
  primary key (owner_id, person_no)
);

comment on table public.monitoring_simulation_people is 'Fictional demonstration cohort. Each account has up to 50 generated people and no real observations.';
alter table public.monitoring_simulation_people enable row level security;
revoke all on table public.monitoring_simulation_people from public, anon, authenticated, service_role;
grant select, insert on table public.monitoring_simulation_people to service_role;

create function public.provision_monitoring_simulation(p_owner_id uuid)
returns jsonb language sql volatile security invoker set search_path = '' as $$
  with daily_volumes as (
    select volume, (day_number - 1)::integer as day_offset
    from unnest(array[
      3, 0, 1, 2, 0, 3, 1,
      1, 0, 3, 2, 0, 4, 1, 2, 0, 3, 1, 5, 0, 2, 2, 0, 4, 1, 3, 0, 2, 2, 2
    ]) with ordinality as days(volume, day_number)
  ), numbered_people as (
    select row_number() over (order by day_offset, person_in_day)::integer as n, day_offset
    from daily_volumes cross join lateral generate_series(1, volume) as people(person_in_day)
  ), seeds as (
    select n, day_offset,
      case when n % 9 = 0 then 'failed' when n % 8 = 0 then 'rejected' else 'succeeded' end as outcome
    from numbered_people
  ), inserted as (
    insert into public.monitoring_simulation_people (
      owner_id, person_no, day_offset, edad, sexo, outcome, alerted, lab_confirmed, preview_rejected, latency_ms, version
    )
    select p_owner_id, n, day_offset,
      18 + (n * 11) % 62,
      case when n % 7 = 2 then 'No especificado' when n % 5 in (1, 3) then 'M' else 'F' end,
      outcome, outcome = 'succeeded' and n % 5 in (0, 1), outcome = 'succeeded' and n % 3 = 0,
      n % 8 = 0, 550 + (n * 137) % 2300,
      case when day_offset < 18 then 'simulado-v2' else 'simulado-v1' end
    from seeds
    order by n
    on conflict (owner_id, person_no) do nothing
    returning person_no
  )
  select jsonb_build_object('source', 'simulated', 'people', 50, 'created', exists (select 1 from inserted));
$$;

create function public.monitoring_report_for_source(p_owner_id uuid, p_days integer, p_simulated boolean)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with window_end as (
    select statement_timestamp() as until, (statement_timestamp() at time zone 'UTC')::date as today
    where p_owner_id is not null and p_days in (7, 30, 90)
      and (not p_simulated or exists (
        select 1 from public.monitoring_simulation_people where owner_id = p_owner_id
      ))
  ), bounds as (
    select until, today, today - (p_days - 1) as first_day,
      ((today - (p_days - 1))::timestamp at time zone 'UTC') as since
    from window_end
  ), simulated_people as (
    -- The cohort stores offsets so the demonstration retains current dates without reseeding.
    select people.*, ((today - day_offset)::timestamp at time zone 'UTC') as created_at
    from public.monitoring_simulation_people people, bounds
    where p_simulated and owner_id = p_owner_id and day_offset < p_days
  ), events as (
    select operation, outcome, reason, latency_ms, version, encoder_sha256, fusion_sha256, capture_policy
    from public.inference_events, bounds
    where not p_simulated and owner_id = p_owner_id and occurred_at >= since and occurred_at < until
    union all
    select 'infer', outcome,
      case outcome when 'failed' then 'INFERENCE_FAILED' when 'rejected' then 'CAPTURE_REVIEW_REQUIRED' end,
      latency_ms, version, null, null, 'politica-simulada-v1'
    from simulated_people
    union all
    select 'preview', case when preview_rejected then 'rejected' else 'succeeded' end,
      case when preview_rejected then 'INPUT_QUALITY' end,
      latency_ms / 3, version, null, null, 'politica-simulada-v1'
    from simulated_people
  ), attempts as (
    select * from events where operation = 'infer'
  ), attempt_groups as (
    select grouping(version) as overall, version, encoder_sha256, fusion_sha256, capture_policy,
      count(*) as attempts,
      count(*) filter (where outcome = 'succeeded') as succeeded,
      count(*) filter (where outcome = 'rejected') as rejected,
      count(*) filter (where outcome = 'failed') as failed,
      round(percentile_cont(0.5) within group (order by latency_ms)::numeric, 1) as p50_ms,
      round(percentile_cont(0.95) within group (order by latency_ms)::numeric, 1) as p95_ms
    from attempts
    group by grouping sets ((), (version, encoder_sha256, fusion_sha256, capture_policy))
  ), source_visits as (
    select created_at, fecha_inferencia is not null as inferred, coalesce(alerta_umbral, false) as alerted,
      fecha_confirmacion_lab is not null as lab_confirmed, sexo, edad
    from public.evaluations, bounds
    where not p_simulated and owner_id = p_owner_id and created_at >= since and created_at < until
    union all
    select created_at, outcome = 'succeeded', alerted, lab_confirmed, sexo, edad from simulated_people
  ), visits as (
    select (created_at at time zone 'UTC')::date as visit_day, inferred, alerted, lab_confirmed,
      coalesce(sexo, 'No especificado') as sex_group,
      case when edad is null then 'No especificada'
        when edad < 18 then '1-17' when edad < 30 then '18-29'
        when edad < 45 then '30-44' when edad < 60 then '45-59'
        else '60+' end as age_group
    from source_visits
  ), visit_totals as (
    select count(*) as evaluations, count(*) filter (where inferred) as completed,
      count(*) filter (where alerted) as alerts, count(*) filter (where lab_confirmed) as lab_confirmed
    from visits
  ), daily_counts as (
    select first_day + day_offset as date,
      count(v.visit_day) as evaluations, count(*) filter (where v.inferred) as completed,
      count(*) filter (where v.alerted) as alerts
    from bounds cross join generate_series(0, p_days - 1) as offsets(day_offset)
    left join visits v on v.visit_day = first_day + day_offset
    group by first_day + day_offset
  ), demographic_counts as (
    select dimension, label, count(*) as visits_count, count(*) filter (where alerted) as alerts
    from visits cross join lateral (values ('age', age_group), ('sex', sex_group)) as groups(dimension, label)
    where inferred
    group by dimension, label
  ), ranked_groups as (
    select *, count(*) filter (where visits_count < 5) over (partition by dimension) as small_groups,
      row_number() over (partition by dimension order by (visits_count < 5), label collate "C") as release_order
    from demographic_counts
  ), released_groups as (
    -- One omitted populated group could be reconstructed from the visit and alert totals.
    -- In that case, also omit the first eligible group in a fixed label order.
    select dimension, label, jsonb_build_object('group', label, 'count', visits_count, 'alerts', alerts) as summary
    from ranked_groups
    where visits_count >= 5 and (small_groups <> 1 or release_order <> 1)
  ), quality as (
    select case when outcome = 'succeeded' then 'review_required' else 'rejected' end as "group",
      count(*) as count
    from events where operation = 'preview' and (outcome = 'succeeded' or reason = 'INPUT_QUALITY')
    group by 1
  ), causes as (
    select reason as code, count(*) as count from attempts where reason is not null group by reason
  )
  select jsonb_build_object(
    'period_days', p_days, 'from', since, 'to', until, 'minimum_group_size', 5,
    'totals', (select (to_jsonb(a) - '{overall,version,encoder_sha256,fusion_sha256,capture_policy}'::text[])
      || to_jsonb(v) from attempt_groups a cross join visit_totals v where a.overall = 1),
    'by_version', coalesce((select jsonb_agg(to_jsonb(a) - 'overall'
      order by version, encoder_sha256, fusion_sha256, capture_policy) from attempt_groups a where a.overall = 0), '[]'),
    'daily', coalesce((select jsonb_agg(d order by date) from daily_counts d), '[]'),
    'by_age', coalesce((select jsonb_agg(summary order by label) from released_groups where dimension = 'age'), '[]'),
    'by_sex', coalesce((select jsonb_agg(summary order by label) from released_groups where dimension = 'sex'), '[]'),
    'by_quality', coalesce((select jsonb_agg(q order by "group") from quality q), '[]'),
    'reasons', coalesce((select jsonb_agg(c order by count desc, code) from causes c), '[]')
  ) || case when p_simulated then jsonb_build_object('source', 'simulated') else '{}'::jsonb end from bounds;
$$;

create or replace function public.monitoring_report(p_owner_id uuid, p_days integer)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select public.monitoring_report_for_source(p_owner_id, p_days, false);
$$;

revoke all on function public.provision_monitoring_simulation(uuid),
  public.monitoring_report_for_source(uuid, integer, boolean),
  public.monitoring_report(uuid, integer) from public, anon, authenticated;
grant execute on function public.provision_monitoring_simulation(uuid),
  public.monitoring_report_for_source(uuid, integer, boolean),
  public.monitoring_report(uuid, integer) to service_role;
notify pgrst, 'reload schema';
commit;

