-- Return only application admins who were invited and still have no password.
create function public.admin_pending_invitations(p_user_id uuid default null)
returns table (id uuid, email text, email_confirmed boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return query
    select p.id, p.email, u.email_confirmed_at is not null
    from public.user_profiles p join auth.users u on u.id = p.id and lower(u.email) = p.email
    where (p_user_id is null or p.id = p_user_id) and p.role = 'admin' and p.is_active
      and u.invited_at is not null and nullif(u.encrypted_password, '') is null
      and (u.banned_until is null or u.banned_until <= now()) and u.deleted_at is null;
end;
$$;

-- Only the freshly authenticated recipient can check their own recovery eligibility.
create function public.can_complete_admin_invitation()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.user_profiles p join auth.users u on u.id = p.id and lower(u.email) = p.email
    where p.id = auth.uid() and p.role = 'admin' and p.is_active
      and u.invited_at is not null and u.email_confirmed_at is not null and nullif(u.encrypted_password, '') is null
      and (u.banned_until is null or u.banned_until <= now()) and u.deleted_at is null
  );
$$;

revoke all on function public.admin_pending_invitations(uuid), public.can_complete_admin_invitation()
  from public, anon, authenticated, service_role;
grant execute on function public.admin_pending_invitations(uuid), public.can_complete_admin_invitation() to authenticated;
