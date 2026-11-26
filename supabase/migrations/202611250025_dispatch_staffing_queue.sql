-- Keep this queue independent of pickup dates and use the same staffing checks as Dispatch.
create function public.admin_dispatch_staffing_queue(p_page integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;

  return (
    with matching as materialized (
      select j.id, coalesce(j.scheduled_pickup_at, j.requested_pickup_at,
        case when j.job_type = 'departure' then b.parking_start_at else b.parking_end_at end, j.created_at) as sort_at
      from public.shuttle_jobs j
      join public.bookings b on b.id = j.booking_id
      cross join lateral booking_private.dispatch_staffing(j.id,
        coalesce(j.requested_passengers, b.passenger_count), coalesce(j.requested_large_suitcases, b.large_suitcase_count)) s
      where j.status in ('draft', 'scheduled', 'in_transit')
        and b.status not in ('cancelled', 'completed', 'no_show')
        and (s.fully_staffed is not true or j.assignment_conflict is not null)
    ), totals as (
      select count(*) as total from matching
    ), pagination as (
      select total, least(greatest(1, coalesce(p_page, 1)), greatest(1, (total + 39) / 40)) as page
      from totals
    ), result_page as (
      select id, sort_at from matching order by sort_at, id
      limit 40 offset (select (page - 1) * 40 from pagination)
    )
    select jsonb_build_object('total', total, 'page', page,
      'jobs', coalesce((select jsonb_agg(booking_private.dispatch_entry(id) order by sort_at, id) from result_page), '[]'::jsonb))
    from pagination
  );
end;
$$;

revoke all on function public.admin_dispatch_staffing_queue(integer) from public, anon, authenticated, service_role;
grant execute on function public.admin_dispatch_staffing_queue(integer) to authenticated;
