begin;

create schema if not exists hemovia_private;
revoke all on schema hemovia_private from public, anon, authenticated;

-- Read the current account assignment so a role change takes effect even
-- while an earlier access token remains valid.
create function hemovia_private.current_account_role() returns text
language sql stable security definer set search_path = '' as $$
  select case
    when u.raw_app_meta_data is null then 'personal'
    when jsonb_typeof(u.raw_app_meta_data) <> 'object' then null
    when not (u.raw_app_meta_data ? 'hemovia_role') then 'personal'
    when jsonb_typeof(u.raw_app_meta_data -> 'hemovia_role') = 'string'
      then u.raw_app_meta_data ->> 'hemovia_role'
    else null
  end
  from auth.users u
  where u.id = (select auth.uid());
$$;

revoke all on function hemovia_private.current_account_role() from public, anon, authenticated;
grant execute on function hemovia_private.current_account_role() to authenticated;

alter policy evaluations_read_own on public.evaluations
  using (
    owner_id = (select auth.uid())
    and (select hemovia_private.current_account_role()) in ('personal', 'admin', 'operador', 'supervisor')
  );

alter policy evaluations_update_own_lab on public.evaluations
  using (
    owner_id = (select auth.uid())
    and (select hemovia_private.current_account_role()) in ('personal', 'admin', 'supervisor')
    and fecha_inferencia is not null
  )
  with check (
    owner_id = (select auth.uid())
    and (select hemovia_private.current_account_role()) in ('personal', 'admin', 'supervisor')
    and fecha_inferencia is not null
    and fecha_confirmacion_lab is not null
  );

-- The existing captures_read_own policy uses the parent evaluation lookup,
-- which applies evaluations_read_own to the same account.

notify pgrst, 'reload schema';
commit;
