-- Revoke application access while retaining the user and their activity history.
create function public.admin_remove_administrator(p_user_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('amanvilla:administrator-access', 0));
  -- A competing request may have removed the caller while they waited.
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_user_id = v_actor then
    raise exception 'Administrators cannot remove their own access' using errcode = 'AD001';
  end if;
  if not exists (select 1 from public.user_profiles where role = 'admin' and is_active and id <> p_user_id) then
    raise exception 'At least one active administrator must remain' using errcode = 'AD002';
  end if;

  update public.user_profiles set is_active = false
    where id = p_user_id and role = 'admin' and is_active;
  if not found then
    raise exception 'This administrator is no longer active' using errcode = 'AD003';
  end if;

  insert into public.audit_logs (actor_profile_id, table_name, record_id, action, old_data, new_data)
  values (v_actor, 'user_profiles', p_user_id::text, 'update',
    jsonb_build_object('role', 'admin', 'is_active', true),
    jsonb_build_object('role', 'admin', 'is_active', false, 'source', 'admin_removal'));
end;
$$;

revoke all on function public.admin_remove_administrator(uuid) from public, anon, authenticated, service_role;
grant execute on function public.admin_remove_administrator(uuid) to authenticated;
