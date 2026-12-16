begin;

create or replace function public.monitoring_report(p_owner_id uuid, p_days integer)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with window_end as (
    select statement_timestamp() as until, (statement_timestamp() at time zone 'UTC')::date as today
    where p_owner_id is not null and p_days in (7, 30, 90)
  ), bounds as (
    select until, today, today - (p_days - 1) as first_day,
      ((today - (p_days - 1))::timestamp at time zone 'UTC') as since
    from window_end
  ), events as (
    select operation, outcome, reason, latency_ms, version, encoder_sha256, fusion_sha256, capture_policy
    from public.inference_events, bounds
    where owner_id = p_owner_id and occurred_at >= since and occurred_at < until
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
  ), visits as (
    select (created_at at time zone 'UTC')::date as visit_day,
      fecha_inferencia is not null as inferred,
      coalesce(alerta_umbral, false) as alerted,
      fecha_confirmacion_lab is not null as lab_confirmed,
      coalesce(sexo, 'No especificado') as sex_group,
      case when edad is null then 'No especificada'
        when edad < 18 then '1-17' when edad < 30 then '18-29'
        when edad < 45 then '30-44' when edad < 60 then '45-59'
        else '60+' end as age_group
    from public.evaluations, bounds
    where owner_id = p_owner_id and created_at >= since and created_at < until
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
  ) from bounds;
$$;

revoke all on function public.monitoring_report(uuid, integer) from public, anon, authenticated;
grant execute on function public.monitoring_report(uuid, integer) to service_role;
notify pgrst, 'reload schema';
commit;
