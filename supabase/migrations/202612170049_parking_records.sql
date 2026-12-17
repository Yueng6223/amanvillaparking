begin;

-- Match stays once, even across months. Both dates are inclusive in Malaysia.
create function public.admin_parking_records(p_from date, p_to date, p_actual boolean, p_page integer)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  first_at timestamptz;
  until_at timestamptz;
  page_size constant integer := 50;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to) or p_from > p_to
     or p_actual is null or p_page is null or p_page < 1 then
    raise exception 'Invalid parking range or page' using errcode = '22023';
  end if;
  first_at := p_from::timestamp at time zone 'Asia/Kuala_Lumpur';
  until_at := (p_to + 1)::timestamp at time zone 'Asia/Kuala_Lumpur';
  return (
    with matches as (
      select b.id, b.reference, b.parking_type, coalesce(b.guest_name, p.full_name) as customer,
        case when p_actual then b.checked_in_at else b.parking_start_at end as entry_at,
        case when p_actual then b.checked_out_at else b.parking_end_at end as exit_at,
        v.plates
      from public.bookings b
      left join public.user_profiles p on p.id = b.customer_profile_id
      cross join lateral (
        select array_agg(registration_number order by registration_number) as plates
        from public.booking_vehicles where booking_id = b.id
      ) v
      where b.parking_type is not null and v.plates is not null and (
        (not p_actual and b.status = 'confirmed'
          and b.parking_start_at < until_at and b.parking_end_at > first_at)
        or (p_actual and b.status in ('confirmed','completed')
          and b.checked_in_at < until_at and b.checked_in_at <= now()
          and (b.checked_out_at > first_at or (b.checked_out_at is null and first_at <= now())))
      )
    ), page_rows as (
      select * from matches order by entry_at, id limit page_size offset (p_page::bigint - 1) * page_size
    )
    select jsonb_build_object('total', count(*), 'vehicles', coalesce(sum(cardinality(plates)),0),
      'page_size', page_size, 'rows', coalesce((select jsonb_agg(r order by entry_at, id) from page_rows r),'[]'::jsonb))
    from matches
  );
end;
$$;
revoke all on function public.admin_parking_records(date,date,boolean,integer) from public, anon, authenticated, service_role;
grant execute on function public.admin_parking_records(date,date,boolean,integer) to authenticated;

commit;
