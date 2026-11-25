-- Only active application admins may start or finish an invitation.
create function public.admin_prepare_admin_invite(p_email text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  v_email text := lower(btrim(p_email));
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return v_email is not null and length(v_email) <= 254
    and v_email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
    and not exists (select 1 from auth.users u where lower(u.email) = v_email)
    and not exists (select 1 from public.user_profiles p where p.email = v_email);
end;
$$;

create function public.admin_link_admin_invite(p_user_id uuid, p_email text, p_full_name text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_email text := lower(btrim(p_email));
  v_name text := btrim(p_full_name);
  v_profile uuid;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if coalesce(length(v_name), 0) not between 2 and 120
    or not exists (select 1 from auth.users u
      where u.id = p_user_id and lower(u.email) = v_email and u.invited_at is not null) then
    raise exception 'The invited user could not be verified' using errcode = 'AI001';
  end if;

  insert into public.user_profiles (id, email, full_name, role, is_active)
  values (p_user_id, v_email, v_name, 'admin', true)
  on conflict do nothing
  returning id into v_profile;
  if not found then
    raise exception 'A profile already exists' using errcode = '23505';
  end if;

  insert into public.audit_logs (actor_profile_id, table_name, record_id, action, new_data)
  values (auth.uid(), 'user_profiles', v_profile::text, 'insert',
    jsonb_build_object('role', 'admin', 'is_active', true, 'source', 'admin_invitation'));
end;
$$;

revoke all on function public.admin_prepare_admin_invite(text),
  public.admin_link_admin_invite(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.admin_prepare_admin_invite(text),
  public.admin_link_admin_invite(uuid, text, text) to authenticated;
