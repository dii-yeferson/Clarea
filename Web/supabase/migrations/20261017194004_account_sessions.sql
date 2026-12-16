-- Existing anonymous records keep owner_id NULL and are never assigned by code/email.
alter table public.evaluations add column owner_id uuid references auth.users(id) on delete cascade;
alter table public.evaluations add column upload_token_expires_at timestamptz;
create index evaluations_owner_created_idx on public.evaluations(owner_id,created_at desc);

create table public.web_sessions (
  id_hash text primary key check (id_hash ~ '^[a-f0-9]{64}$'),
  user_id uuid not null references auth.users(id) on delete cascade,
  sealed text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index web_sessions_user_idx on public.web_sessions(user_id);
create index web_sessions_expiry_idx on public.web_sessions(expires_at);
alter table public.web_sessions enable row level security;
revoke all on public.web_sessions from public,anon,authenticated;
grant select,insert,update,delete on public.web_sessions to service_role;

-- One-use, five-minute tickets allow large temporary media uploads directly to Render.
create function public.consume_upload_ticket(p_evaluation_id uuid,p_token_hash text)
returns boolean language sql security invoker set search_path='' as $$
  with consumed as (
    update public.evaluations set upload_token_expires_at=null
    where id=p_evaluation_id and token_hash=p_token_hash
      and owner_id is not null and upload_token_expires_at>now()
    returning id
  ) select exists(select 1 from consumed);
$$;
revoke all on function public.consume_upload_ticket(uuid,text) from public,anon,authenticated;
grant execute on function public.consume_upload_ticket(uuid,text) to service_role;
comment on table public.web_sessions is 'Revocable application sessions. Provider credentials are encrypted by Render; browser identifiers are hashed.';
