-- "code" is the pseudonym displayed as codigo_evaluacion. "id" identifies the visit.
-- Existing account ownership and outstanding upload tickets remain valid.
begin;

alter table public.evaluations
  add column if not exists sexo text check (sexo in ('F', 'M', 'No especificado')),
  add column if not exists edad integer check (edad between 1 and 120),
  add column if not exists sintomas text[] check (
    cardinality(sintomas) <= 5
    and coalesce(array_ndims(sintomas), 1) = 1
    and sintomas <@ array['fatiga', 'palidez', 'mareos', 'disnea', 'ninguno']::text[]
    and ('ninguno' <> all(sintomas) or cardinality(sintomas) = 1)
  ),
  add column if not exists consentimiento_uso_secundario boolean not null default false,
  add column if not exists score_experimental double precision check (score_experimental between 0 and 1),
  add column if not exists alerta_umbral boolean,
  add column if not exists etiqueta_experimental text,
  add column if not exists modelo_version text,
  add column if not exists umbral_aplicado double precision check (umbral_aplicado between 0 and 1),
  add column if not exists fecha_inferencia timestamptz,
  add column if not exists hb_referencia_g_dl numeric(4,2) check (hb_referencia_g_dl between 0.01 and 99.99),
  add column if not exists metodo_referencia text check (
    metodo_referencia in ('Hemograma venoso', 'Hemoglobinómetro capilar', 'Otro')
  ),
  add column if not exists clasificacion_clinica_ref text check (
    clasificacion_clinica_ref in ('Normal', 'Anemia leve', 'Anemia moderada', 'Anemia severa')
  ),
  add column if not exists fecha_confirmacion_lab timestamptz,
  add column if not exists notas_operativas text check (char_length(notas_operativas) <= 500);

alter table public.evaluations
  drop constraint if exists evaluations_analysis_status_check,
  drop constraint if exists evaluations_inference_check,
  drop constraint if exists evaluations_lab_check,
  drop constraint if exists evaluations_owner_data_check;

alter table public.evaluations
  add constraint evaluations_analysis_status_check check (analysis_status in ('unavailable', 'completed')),
  add constraint evaluations_inference_check check (
    case num_nonnulls(score_experimental, alerta_umbral, etiqueta_experimental, modelo_version, umbral_aplicado, fecha_inferencia)
      when 0 then analysis_status = 'unavailable'
      when 6 then analysis_status = 'completed' and status = 'completed'
        and alerta_umbral = (score_experimental >= umbral_aplicado)
      else false
    end
  ),
  add constraint evaluations_lab_check check (
    case num_nonnulls(hb_referencia_g_dl, metodo_referencia, clasificacion_clinica_ref, fecha_confirmacion_lab)
      when 0 then notas_operativas is null
      when 4 then fecha_inferencia is not null
      else false
    end
  ),
  add constraint evaluations_owner_data_check check (
    owner_id is not null or (
      num_nonnulls(sexo, edad, sintomas, score_experimental, hb_referencia_g_dl) = 0
      and not consentimiento_uso_secundario
    )
  );

comment on table public.evaluations is 'Pseudonymous visits. Owner-scoped operational metadata, model results and separately entered laboratory findings.';
comment on column public.evaluations.consentimiento_uso_secundario is 'Optional preference for a future pilot. This flag does not authorize storage of original media.';
comment on column public.evaluations.notas_operativas is 'Operational notes only; do not enter identifying information.';

alter table public.evaluations enable row level security;
alter table public.captures enable row level security;

-- Account JWTs can read their own history. Only the backend can write predictions,
-- change ownership, or read/rotate the hashed tickets.
revoke all on table public.evaluations, public.captures from public, anon, authenticated;
revoke update (updated_at) on public.evaluations from public, anon, authenticated;
revoke select (id, created_at, updated_at) on public.captures from public, anon, authenticated;
grant select (id, code, owner_id, status, analysis_status, created_at, updated_at, completed_at,
  sexo, edad, sintomas, consentimiento_uso_secundario, score_experimental, alerta_umbral,
  etiqueta_experimental, modelo_version, umbral_aplicado, fecha_inferencia, hb_referencia_g_dl,
  metodo_referencia, clasificacion_clinica_ref, fecha_confirmacion_lab, notas_operativas)
  on public.evaluations to authenticated;
grant update (hb_referencia_g_dl, metodo_referencia, clasificacion_clinica_ref,
  fecha_confirmacion_lab, notas_operativas) on public.evaluations to authenticated;
grant select (evaluation_id, modality, mime, bytes, width, height, duration_seconds)
  on public.captures to authenticated;

drop policy if exists evaluations_read_own on public.evaluations;
create policy evaluations_read_own on public.evaluations for select to authenticated
  using (owner_id = (select auth.uid()));

drop policy if exists evaluations_update_own_lab on public.evaluations;
create policy evaluations_update_own_lab on public.evaluations for update to authenticated
  using (owner_id = (select auth.uid()) and fecha_inferencia is not null)
  with check (owner_id = (select auth.uid()) and fecha_inferencia is not null
    and fecha_confirmacion_lab is not null);

drop policy if exists captures_read_own on public.captures;
create policy captures_read_own on public.captures for select to authenticated
  using (exists (
    select 1 from public.evaluations e
    where e.id = captures.evaluation_id and e.owner_id = (select auth.uid())
  ));

create or replace function public.stamp_lab_confirmation() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if NEW.hb_referencia_g_dl is not null then
    NEW.fecha_confirmacion_lab := coalesce(NEW.fecha_confirmacion_lab, OLD.fecha_confirmacion_lab, statement_timestamp());
  end if;
  NEW.updated_at := statement_timestamp();
  return NEW;
end;
$$;
revoke all on function public.stamp_lab_confirmation() from public, anon, authenticated;

drop trigger if exists evaluations_lab_stamped on public.evaluations;
create trigger evaluations_lab_stamped
  before update of hb_referencia_g_dl, metodo_referencia, clasificacion_clinica_ref,
    fecha_confirmacion_lab, notas_operativas on public.evaluations
  for each row execute function public.stamp_lab_confirmation();

-- Keep the original capture trigger and its grants. Serialize changes against
-- inference and lab writes on the same visit; historical laboratory pairs stay intact.
create or replace function public.capture_changed() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  eval_id uuid;
  lab_at timestamptz;
begin
  if TG_OP = 'DELETE' then eval_id := OLD.evaluation_id; else eval_id := NEW.evaluation_id; end if;
  select fecha_confirmacion_lab into lab_at from public.evaluations where id = eval_id for update;
  if lab_at is not null then
    raise exception 'A visit with laboratory confirmation cannot change captures' using errcode = '23505';
  end if;
  update public.evaluations set status = 'draft', analysis_status = 'unavailable',
    completed_at = null, updated_at = now(), score_experimental = null, alerta_umbral = null,
    etiqueta_experimental = null, modelo_version = null, umbral_aplicado = null, fecha_inferencia = null
    where id = eval_id;
  if TG_OP = 'DELETE' then return OLD; end if;
  NEW.updated_at := now();
  return NEW;
end;
$$;

-- Repeated completion keeps the capture revision used for inference stable.
create or replace function public.complete_evaluation(p_evaluation_id uuid)
returns table(capture_count integer) language plpgsql security invoker set search_path = '' as $$
declare n integer;
begin
  perform 1 from public.evaluations where id = p_evaluation_id for update;
  if not found then return; end if;
  select count(*)::integer into n from public.captures where evaluation_id = p_evaluation_id;
  if n = 3 then
    update public.evaluations set status = 'completed', completed_at = now(), updated_at = now()
    where id = p_evaluation_id and (status <> 'completed' or completed_at is null);
  end if;
  return query select n;
end;
$$;

notify pgrst, 'reload schema';
commit;
