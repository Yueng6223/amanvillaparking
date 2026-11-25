-- Sort the complete filtered result before pagination. Keep existing sort keys valid.
create or replace function public.admin_list_bookings(
  p_query text, p_from date, p_to date, p_status text, p_parking text, p_payment text,
  p_assignment text, p_sort text, p_page integer
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return (
    with candidates as (
      select b.id, b.reference, b.created_at, b.parking_start_at, b.parking_end_at, b.parking_type,
        case when b.rejected_at is not null then 'rejected'
          when b.status = 'confirmed' and b.checked_in_at is not null then 'checked_in'
          else b.status::text end as status,
        coalesce(b.guest_name, p.full_name) as customer_name, coalesce(b.guest_phone, p.phone) as customer_phone
      from public.bookings b left join public.user_profiles p on p.id = b.customer_profile_id
      where (p_from is null or b.parking_start_at >= p_from::timestamp at time zone 'Asia/Kuala_Lumpur')
        and (p_to is null or b.parking_start_at < (p_to + 1)::timestamp at time zone 'Asia/Kuala_Lumpur')
        and (p_parking is null or b.parking_type::text = p_parking)
        and (p_payment is null or booking_private.payment_status(b.id) = p_payment)
        and (p_assignment is null or booking_private.booking_staffing(b) = p_assignment)
        and (p_query is null or strpos(lower(coalesce(b.reference, '')), lower(p_query)) > 0
          or strpos(lower(coalesce(b.guest_name, p.full_name, '')), lower(p_query)) > 0
          or (booking_private.phone_search_value(p_query) <> '' and p_query ~ '^[+0-9() .-]+$'
            and strpos(booking_private.phone_search_value(coalesce(b.guest_phone, p.phone)),
              booking_private.phone_search_value(p_query)) > 0)
          or (regexp_replace(upper(p_query), '[^A-Z0-9]', '', 'g') <> '' and exists (
            select 1 from public.booking_vehicles v where v.booking_id = b.id
              and strpos(regexp_replace(upper(v.registration_number), '[^A-Z0-9]', '', 'g'),
                regexp_replace(upper(p_query), '[^A-Z0-9]', '', 'g')) > 0
          )))
    ), matching as (
      select * from candidates c
      where p_status is null or c.status = p_status
    ), page as (
      select matching.*, row_number() over (order by
        case when p_sort = 'reference_asc' then reference end asc nulls last,
        case when p_sort = 'reference_desc' then reference end desc nulls last,
        case when p_sort = 'customer_asc' then lower(customer_name) end asc nulls last,
        case when p_sort = 'customer_desc' then lower(customer_name) end desc nulls last,
        case when p_sort = 'checkin' then parking_start_at end asc nulls last,
        case when p_sort = 'checkin_desc' then parking_start_at end desc nulls last,
        case when p_sort = 'checkout_asc' then parking_end_at end asc nulls last,
        case when p_sort = 'checkout_desc' then parking_end_at end desc nulls last,
        case when p_sort = 'status' then status end asc nulls last,
        created_at desc, id) as sort_position
      from matching
      order by sort_position
      limit 25 offset ((greatest(1, least(1000000, coalesce(p_page, 1))) - 1) * 25)
    ), enriched as (
      select page.*,
        case when b.parking_type is not null then greatest(1, (select count(*) from public.booking_vehicles v where v.booking_id = b.id))
          else 0 end as spaces,
        booking_private.payment_status(b.id) as payment_status,
        booking_private.booking_staffing(b) as staffing
      from page join public.bookings b on b.id = page.id
    )
    select jsonb_build_object('total', (select count(*) from matching),
      'rows', coalesce((select jsonb_agg(to_jsonb(enriched) - 'sort_position' order by sort_position) from enriched), '[]'::jsonb))
  );
end;
$$;
