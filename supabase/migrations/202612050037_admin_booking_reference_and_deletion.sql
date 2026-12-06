begin;

create index booking_reference_claims_booking_idx on booking_private.booking_reference_claims (booking_id);

create function booking_private.matches_reference_alias(p_booking uuid, p_search text)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from booking_private.booking_reference_claims c
    where c.booking_id = p_booking and strpos(c.reference, upper(p_search)) > 0);
$$;
revoke all on function booking_private.matches_reference_alias(uuid, text) from public, anon, authenticated, service_role;

create or replace function booking_private.guard_booking_reference()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.previous_reference is distinct from old.previous_reference then
    raise exception 'Historical booking references are immutable' using errcode = '23514';
  end if;
  if new.reference is distinct from old.reference then
    if current_user in ('anon', 'authenticated', 'service_role') then
      raise exception 'Use the admin booking reference operation' using errcode = '23514';
    end if;
    if not exists (select 1 from booking_private.booking_reference_claims c
      where c.reference = new.reference and c.booking_id = old.id) then
      raise exception 'The booking must own the reference before it can be used' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

create function public.admin_edit_booking_reference(p_id uuid, p_version timestamptz, p_reference text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  booking public.bookings;
  entered text := upper(btrim(p_reference));
  candidate text;
  number numeric;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if entered is null or entered !~ '^(AVP-)?[0-9]{1,19}$' then
    raise exception 'Invalid booking number' using errcode = 'BR001';
  end if;
  number := regexp_replace(entered, '^AVP-', '')::numeric;
  if number < 1 or number > 9223372036854775807 then
    raise exception 'Invalid booking number' using errcode = 'BR001';
  end if;
  candidate := booking_private.format_booking_reference(number);

  select * into booking from public.bookings where id = p_id for update;
  if not found then raise exception 'Booking not found' using errcode = 'AV003'; end if;
  if booking.updated_at is distinct from p_version then raise exception 'Booking changed' using errcode = 'AV005'; end if;
  if candidate = booking.reference then return; end if;

  -- The namespace also covers deleted bookings. The shared sequence skips manually claimed numbers.
  insert into booking_private.booking_reference_claims(reference, booking_id) values (candidate, p_id)
  on conflict (reference) do nothing;
  if not found and not exists (select 1 from booking_private.booking_reference_claims
    where reference = candidate and booking_id = p_id) then
    raise exception 'This booking number has already been used' using errcode = 'BR002';
  end if;
  update public.bookings set reference = candidate where id = p_id;
end;
$$;

-- Preserve the full financial record in the existing staff-only audit log.
drop trigger payments_audit on public.payments;
create trigger payments_audit after insert or update or delete on public.payments
  for each row execute function booking_private.audit_booking_change();

create function public.admin_delete_booking(p_id uuid, p_version timestamptz, p_confirmation text)
returns void language plpgsql security definer set search_path = '' as $$
declare booking public.bookings;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  perform booking_private.lock_vehicle_booking();
  select * into booking from public.bookings where id = p_id for update;
  if not found then raise exception 'Booking not found' using errcode = 'AV003'; end if;
  if booking.updated_at is distinct from p_version then raise exception 'Booking changed' using errcode = 'AV005'; end if;
  if upper(btrim(p_confirmation)) is distinct from booking.reference then
    raise exception 'Type the current booking number to confirm deletion' using errcode = 'BR003';
  end if;
  if booking.status = 'confirmed' and booking.parking_type is not null then
    perform pg_advisory_xact_lock(hashtextextended(booking.parking_type::text, 0));
  end if;

  -- Lock the parents before removing their children so concurrent inserts cannot get between the deletes.
  perform 1 from public.shuttle_jobs where booking_id = p_id order by id for update;
  perform 1 from public.shuttle_assignments a join public.shuttle_jobs j on j.id = a.job_id
    where j.booking_id = p_id order by a.id for update of a;

  delete from public.shuttle_issues i using public.shuttle_assignments a, public.shuttle_jobs j
    where i.assignment_id = a.id and a.job_id = j.id and j.booking_id = p_id;
  delete from public.shuttle_assignments a using public.shuttle_jobs j where a.job_id = j.id and j.booking_id = p_id;
  delete from public.shuttle_jobs where booking_id = p_id;
  delete from public.payments where booking_id = p_id;
  delete from public.booking_price_snapshots where booking_id = p_id;
  delete from public.legacy_booking_review where booking_id = p_id;
  delete from public.booking_vehicles where booking_id = p_id;
  delete from public.bookings where id = p_id;
end;
$$;

revoke all on function public.admin_edit_booking_reference(uuid, timestamptz, text),
  public.admin_delete_booking(uuid, timestamptz, text) from public, anon, authenticated, service_role;
grant execute on function public.admin_edit_booking_reference(uuid, timestamptz, text),
  public.admin_delete_booking(uuid, timestamptz, text) to authenticated;

create or replace function public.admin_list_bookings_filtered(
  p_query text, p_from date, p_to date, p_status text, p_parking text, p_payment text,
  p_assignment text, p_sort text, p_page integer, p_legacy text
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return (
    with candidates as (
      select b.id, b.reference, b.legacy_booking_id, b.created_at, b.parking_start_at, b.parking_end_at, b.parking_type,
        case when b.rejected_at is not null then 'rejected'
          when b.status = 'confirmed' and b.checked_in_at is not null then 'checked_in'
          else b.status::text end as status,
        coalesce(b.guest_name, p.full_name) as customer_name, coalesce(b.guest_phone, p.phone) as customer_phone
      from public.bookings b left join public.user_profiles p on p.id = b.customer_profile_id
      left join public.legacy_booking_review legacy on legacy.booking_id = b.id
      where (p_legacy is null or case p_legacy
          when 'imported' then legacy.booking_id is not null
          when 'review' then cardinality(legacy.flags) > 0 or booking_private.legacy_capacity_review(b.id)
          when 'payment' then legacy.booking_id is not null and legacy.payment_verified_at is null
          when 'price' then legacy.booking_id is not null and (legacy.price_verified_at is null or 'price_breakdown_differs' = any(legacy.flags))
          when 'shuttle' then exists (select 1 from public.shuttle_jobs j where j.booking_id=b.id and j.legacy_review_state='unverified')
          when 'capacity' then booking_private.legacy_capacity_review(b.id)
          else false end)
        and (p_from is null or b.parking_start_at >= p_from::timestamp at time zone 'Asia/Kuala_Lumpur')
        and (p_to is null or b.parking_start_at < (p_to + 1)::timestamp at time zone 'Asia/Kuala_Lumpur')
        and (p_parking is null or b.parking_type::text = p_parking)
        and (p_payment is null or booking_private.payment_status(b.id) = p_payment)
        and (p_assignment is null or booking_private.booking_staffing(b) = p_assignment)
        and (p_query is null or strpos(lower(coalesce(b.reference, '')), lower(p_query)) > 0
          or strpos(lower(coalesce(b.legacy_booking_id, '')), lower(p_query)) > 0
          or strpos(lower(coalesce(b.previous_reference, '')), lower(p_query)) > 0
          or booking_private.matches_reference_alias(b.id, p_query)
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
        case when p_sort = 'reference_asc' then length(reference) end asc nulls last,
        case when p_sort = 'reference_asc' then reference end asc nulls last,
        case when p_sort = 'reference_desc' then length(reference) end desc nulls last,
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

create or replace function public.admin_list_payments(p_from date, p_to date, p_method text, p_status text, p_booking text, p_page integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return (
    with matching as (
      select p.id, p.payment_date, p.created_at, b.reference as booking_reference
      from public.payments p join public.bookings b on b.id = p.booking_id
      where (p_from is null or p.payment_date >= p_from)
        and (p_to is null or p.payment_date <= p_to)
        and (p_method is null or p.method::text = p_method)
        and (p_status is null or p.verification_status::text = p_status)
        and (p_booking is null or b.id::text = p_booking or strpos(lower(coalesce(b.reference, '')), lower(p_booking)) > 0
          or strpos(lower(coalesce(b.previous_reference, '')), lower(p_booking)) > 0
          or strpos(lower(coalesce(b.legacy_booking_id, '')), lower(p_booking)) > 0
          or booking_private.matches_reference_alias(b.id, p_booking))
    ), page as (
      select * from matching order by payment_date desc, created_at desc, id
      limit 25 offset ((greatest(1, least(1000000, coalesce(p_page, 1))) - 1) * 25)
    )
    select jsonb_build_object('total', (select count(*) from matching),
      'records', coalesce((select jsonb_agg(
        booking_private.payment_record(p) || jsonb_build_object('booking_reference', page.booking_reference)
        order by page.payment_date desc, page.created_at desc, page.id
      ) from page join public.payments p on p.id = page.id), '[]'::jsonb))
  );
end;
$$;

create or replace function public.customer_lookup_booking(p_reference text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('reference', b.reference, 'status', b.status)
  from public.bookings b
  where b.customer_profile_id = auth.uid() and public.current_profile_role() = 'customer'
    and (upper(btrim(p_reference)) in (upper(b.reference), upper(b.previous_reference), upper(b.legacy_booking_id))
      or exists (select 1 from booking_private.booking_reference_claims c
        where c.booking_id = b.id and c.reference = upper(btrim(p_reference))));
$$;
revoke all on function public.customer_lookup_booking(text) from public, anon, authenticated, service_role;
grant execute on function public.customer_lookup_booking(text) to authenticated;

commit;
