begin;

create schema if not exists hemovia_ops;
revoke all on schema hemovia_ops from public, anon, authenticated, service_role;

create table hemovia_ops.role_assignments (
  id bigint generated always as identity primary key,
  account_id uuid not null,
  previous_role text,
  assigned_role text not null,
  reason text not null,
  database_actor text not null default session_user,
  assigned_at timestamptz not null default now()
);
revoke all on table hemovia_ops.role_assignments from public, anon, authenticated, service_role;

-- The caller must already have administrative privileges on auth.users.
-- An expected previous role prevents silently overwriting a concurrent assignment.
create function hemovia_ops.assign_account_role(
  target_id uuid, expected_role text, new_role text, assignment_reason text
) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  previous text;
begin
  if new_role is null or new_role not in ('personal','admin','operador','analista','supervisor','sin_acceso') then
    raise exception 'Rol no reconocido';
  end if;
  if nullif(btrim(assignment_reason),'') is null then
    raise exception 'Se requiere un motivo administrativo';
  end if;
  select case when coalesce(raw_app_meta_data,'{}'::jsonb) ? 'hemovia_role'
              then coalesce(raw_app_meta_data->>'hemovia_role','sin_acceso')
              else 'personal' end
    into previous from auth.users where id=target_id for update;
  if not found then raise exception 'Cuenta inexistente'; end if;
  if previous is distinct from expected_role then raise exception 'El rol actual difiere del esperado'; end if;
  if previous=new_role then return; end if;
  update auth.users set raw_app_meta_data=jsonb_set(coalesce(raw_app_meta_data,'{}'::jsonb),
    '{hemovia_role}',to_jsonb(new_role)), updated_at=now() where id=target_id;
  insert into hemovia_ops.role_assignments(account_id, previous_role, assigned_role, reason)
    values(target_id,previous,new_role,btrim(assignment_reason));
end;
$$;
revoke all on function hemovia_ops.assign_account_role(uuid,text,text,text) from public, anon, authenticated, service_role;
commit;
