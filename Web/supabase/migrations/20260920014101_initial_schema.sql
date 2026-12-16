create table public.evaluations (
  id uuid primary key default gen_random_uuid(),
  code text not null check (code ~ '^[A-Za-z0-9_-]{3,24}$'),
  consent boolean not null check (consent = true),
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  status text not null default 'draft' check (status in ('draft','completed')),
  analysis_status text not null default 'unavailable' check (analysis_status = 'unavailable'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);
create table public.captures (
  id uuid primary key default gen_random_uuid(),
  evaluation_id uuid not null references public.evaluations(id) on delete cascade,
  modality text not null check (modality in ('nails','palm','fingertip')),
  mime text not null,
  bytes bigint not null check (bytes > 0 and bytes <= 83886080),
  width integer not null check (width between 1 and 12000),
  height integer not null check (height between 1 and 12000),
  duration_seconds double precision,
  object_key text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(evaluation_id,modality),
  check ((modality = 'nails' and mime in ('image/jpeg','image/png','image/webp') and bytes <= 12582912 and duration_seconds is null)
    or (modality in ('palm','fingertip') and mime in ('video/mp4','video/webm','video/quicktime') and duration_seconds is not null and duration_seconds > 0 and duration_seconds <= 600))
);
alter table public.evaluations enable row level security;
alter table public.captures enable row level security;
revoke all on public.evaluations, public.captures from public, anon, authenticated;
grant select, insert, update, delete on public.evaluations, public.captures to service_role;

-- Row locks serialize capture changes with the completion operation.
create function public.capture_changed() returns trigger language plpgsql security invoker set search_path = '' as $$
declare eval_id uuid;
begin
  if TG_OP = 'DELETE' then eval_id := OLD.evaluation_id; else eval_id := NEW.evaluation_id; end if;
  perform 1 from public.evaluations where id = eval_id for update;
  update public.evaluations set status = 'draft', completed_at = null, updated_at = now() where id = eval_id;
  if TG_OP = 'DELETE' then return OLD; end if;
  NEW.updated_at := now();
  return NEW;
end;
$$;
revoke all on function public.capture_changed() from public, anon, authenticated;
grant execute on function public.capture_changed() to service_role;
create trigger captures_changed before insert or update or delete on public.captures for each row execute function public.capture_changed();

create function public.complete_evaluation(p_evaluation_id uuid) returns table(capture_count integer) language plpgsql security invoker set search_path = '' as $$
declare n integer;
begin
  perform 1 from public.evaluations where id = p_evaluation_id for update;
  if not found then return; end if;
  select count(*)::integer into n from public.captures where evaluation_id = p_evaluation_id;
  if n = 3 then
    update public.evaluations set status = 'completed', completed_at = now(), updated_at = now() where id = p_evaluation_id;
  end if;
  return query select n;
end;
$$;
revoke all on function public.complete_evaluation(uuid) from public, anon, authenticated;
grant execute on function public.complete_evaluation(uuid) to service_role;
comment on table public.evaluations is 'Anonymous evaluation metadata; no clinical inference implemented.';
comment on table public.captures is 'Client-declared technical metadata only. Original media is not uploaded.';
