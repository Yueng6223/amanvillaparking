begin;
set local lock_timeout = '5s';

create or replace function booking_private.format_booking_reference(p_number numeric)
returns text language sql immutable strict set search_path = '' as $$
  select 'AVP-' || lpad(p_number::text, greatest(6, length(p_number::text)), '0');
$$;

create or replace function booking_private.legacy_reference_number(p_reference text)
returns numeric language sql immutable strict set search_path = '' as $$
  select case when p_reference ~ '^AVP-[0-9]+$' and length(digits) between 1 and 19
    then digits::numeric end
  from (select ltrim(substr(p_reference, 5), '0') as digits) n;
$$;

-- Build and validate the mapping with booking writes blocked. The claim table
-- is also the completion marker, making a repeated execution a no-op for data.
lock table public.bookings in access exclusive mode;
do $$
declare
  next_number numeric;
begin
  if to_regclass('booking_private.booking_reference_claims') is not null then return; end if;

  create temporary table booking_reference_mapping on commit drop as
  with source as (
    select id, created_at, reference, legacy_booking_id,
      booking_private.legacy_reference_number(legacy_booking_id) as legacy_number
    from public.bookings
  ), ordinary as (
    select id, (select coalesce(max(legacy_number), 0) from source)
      + row_number() over (order by created_at, id) as booking_number
    from source where legacy_booking_id is null
  )
  select s.*, coalesce(s.legacy_number, o.booking_number) as booking_number,
    booking_private.format_booking_reference(coalesce(s.legacy_number, o.booking_number)) as proposed_reference
  from source s left join ordinary o using (id);

  if exists (select 1 from booking_reference_mapping where booking_number is null or booking_number >= 9223372036854775807) then
    raise exception 'Malformed legacy reference or exhausted bigint sequence. Run the booking reference dry-run SQL.';
  end if;
  if exists (
    select 1 from booking_reference_mapping m
    cross join lateral (values (m.reference), (m.legacy_booking_id), (m.proposed_reference)) a(ref)
    where a.ref is not null group by upper(a.ref) having count(distinct m.id) > 1
  ) then
    raise exception 'Booking reference collision. Run the booking reference dry-run SQL and resolve the conflicts.';
  end if;

  -- Keep canonical claims after deletion so the namespace cannot be reused.
  create table booking_private.booking_reference_claims (
    reference text primary key,
    booking_id uuid not null
  );
  revoke all on table booking_private.booking_reference_claims from public, anon, authenticated, service_role;
  insert into booking_private.booking_reference_claims(reference, booking_id)
  select distinct upper(a.ref), m.id from booking_reference_mapping m
  cross join lateral (values (m.reference), (m.legacy_booking_id), (m.proposed_reference)) a(ref)
  where upper(a.ref) ~ '^AVP-[0-9]{6,}$';

  alter table public.bookings add column previous_reference text unique;
  alter table public.bookings disable trigger bookings_updated_at;
  update public.bookings b set previous_reference = case when m.reference is distinct from m.proposed_reference then m.reference end,
    reference = m.proposed_reference
  from booking_reference_mapping m where m.id = b.id;
  alter table public.bookings enable trigger bookings_updated_at;
  alter table public.bookings alter column reference set not null,
    add constraint bookings_reference_format check (reference ~ '^AVP-(0*[1-9][0-9]*)$' and length(reference) >= 10);

  select coalesce(max(booking_number), 0) + 1 into next_number from booking_reference_mapping;
  execute format('alter sequence public.booking_reference_seq restart with %s', next_number);
end;
$$;

revoke all on sequence public.booking_reference_seq from public, anon, authenticated, service_role;

create or replace function public.generate_booking_reference()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  candidate text;
begin
  if new.reference is not null or new.previous_reference is not null then
    raise exception 'Booking references are assigned by the database' using errcode = '23514';
  end if;
  if new.legacy_booking_id is not null and (booking_private.legacy_reference_number(new.legacy_booking_id) is null
    or booking_private.legacy_reference_number(new.legacy_booking_id) > 9223372036854775807) then
    raise exception 'Invalid legacy booking reference' using errcode = '23514';
  end if;
  if new.legacy_booking_id ~ '^AVP-[0-9]{6,}$' then
    insert into booking_private.booking_reference_claims(reference, booking_id) values (new.legacy_booking_id, new.id);
  end if;
  loop
    candidate := booking_private.format_booking_reference(nextval('public.booking_reference_seq'));
    if candidate = new.legacy_booking_id then exit; end if;
    insert into booking_private.booking_reference_claims(reference, booking_id) values (candidate, new.id)
    on conflict (reference) do nothing;
    exit when found;
  end loop;
  new.reference := candidate;
  return new;
end;
$$;

create or replace function booking_private.guard_booking_reference()
returns trigger language plpgsql set search_path = '' as $$
begin
  if (new.reference, new.previous_reference) is distinct from (old.reference, old.previous_reference) then
    raise exception 'Assigned booking references are immutable' using errcode = '23514';
  end if;
  return new;
end;
$$;

create or replace trigger bookings_guard_reference before update of reference, previous_reference on public.bookings
  for each row execute function booking_private.guard_booking_reference();

revoke all on function booking_private.format_booking_reference(numeric), booking_private.legacy_reference_number(text),
  booking_private.guard_booking_reference(), public.generate_booking_reference() from public, anon, authenticated, service_role;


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
          or strpos(lower(coalesce(b.legacy_booking_id, '')), lower(p_booking)) > 0)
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

create or replace function public.driver_portal_schedule()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_today date := (statement_timestamp() at time zone 'Asia/Kuala_Lumpur')::date;
  v_start timestamptz := v_today::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_end timestamptz := (v_today + 7)::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_driver uuid := booking_private.portal_driver();
begin
  if v_driver is null then raise exception 'Active driver access required' using errcode = '42501'; end if;
  return (
    with visible as (
      select distinct on (a.job_id) a.id as assignment_id, a.job_id as id, state.value as state,
        case when state.value = 'completed' then 'completed' else a.driver_progress end as progress,
        a.scheduled_pickup_at, a.expected_end_at,
        case when state.value in ('active','completed') then j.job_type end as direction,
        case when state.value in ('active','completed') then b.reference end as booking_reference,
        booking_private.portal_trip_overdue(a, j, v_start) as overdue,
        case when state.value in ('active','completed') then j.pickup_location end as pickup_location,
        case when state.value in ('active','completed') then j.destination end as destination,
        case when state.value in ('active','completed') then coalesce(b.guest_name, p.full_name) end as customer_name,
        case when state.value = 'active' then coalesce(b.guest_phone, p.phone) end as customer_phone,
        case when state.value = 'active' then b.secondary_phone end as customer_secondary_phone,
        case when state.value in ('active','completed') then coalesce(j.requested_passengers, b.passenger_count) end as passengers,
        case when state.value in ('active','completed') then coalesce(j.requested_large_suitcases, b.large_suitcase_count) end as suitcases,
        case when state.value in ('active','completed') then j.requested_small_suitcases end as small_suitcases,
        case when state.value in ('active','completed') then j.transfer_preference end as transfer_preference,
        case when state.value in ('active','completed') then (
          select (s.quote #>> array[case j.job_type when 'departure' then 'departureShuttle' else 'returnShuttle' end, 'requiredVehicles'])::integer
          from public.booking_price_snapshots s where s.booking_id = b.id order by s.revision desc limit 1
        ) end as quoted_vehicle_count,
        case when state.value in ('active','completed') then j.flight_number end as flight,
        case when state.value in ('active','completed') then v.name end as vehicle_name,
        case when state.value in ('active','completed') then v.registration_number end as vehicle_plate,
        case when state.value in ('active','completed') then coalesce((
          select jsonb_agg(d.full_name order by d.full_name, d.id)
          from public.shuttle_assignments other join public.drivers d on d.id = other.driver_id
          where other.job_id = a.job_id and other.released_at is null and other.driver_id <> v_driver
        ), '[]'::jsonb) else '[]'::jsonb end as other_drivers
      from public.shuttle_assignments a join public.shuttle_jobs j on j.id = a.job_id
      join public.bookings b on b.id = j.booking_id
      left join public.user_profiles p on p.id = b.customer_profile_id
      left join public.shuttle_vehicles v on v.id = a.vehicle_id
      cross join lateral (select booking_private.portal_assignment_state(a, j, b) as value) state
      where a.driver_id = v_driver and ((a.scheduled_pickup_at < v_end and a.expected_end_at > v_start)
        or (b.status not in ('cancelled', 'completed', 'no_show') and booking_private.portal_trip_overdue(a, j, v_start)))
        and (a.released_at is null or not exists (
          select 1 from public.shuttle_assignments current_assignment
          where current_assignment.job_id = a.job_id and current_assignment.driver_id = v_driver
            and current_assignment.released_at is null
            and current_assignment.scheduled_pickup_at < v_end and current_assignment.expected_end_at > v_start
        ))
      order by a.job_id, a.released_at desc nulls first, a.updated_at desc, a.id
    )
    select jsonb_build_object('today', v_today, 'jobs', coalesce((
      select jsonb_agg(to_jsonb(visible) order by scheduled_pickup_at, assignment_id) from visible
    ), '[]'::jsonb))
  );
end;
$$;

-- Account integrations can resolve an exact reference within the caller's own
-- bookings. Sequential numbers alone are never proof of guest ownership.
create or replace function public.customer_lookup_booking(p_reference text)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('reference', b.reference, 'status', b.status)
  from public.bookings b
  where b.customer_profile_id = auth.uid() and public.current_profile_role() = 'customer'
    and upper(btrim(p_reference)) in (upper(b.reference), upper(b.previous_reference), upper(b.legacy_booking_id));
$$;
revoke all on function public.customer_lookup_booking(text) from public, anon, authenticated, service_role;
grant execute on function public.customer_lookup_booking(text) to authenticated;

commit;
