-- Capacity changes and booking confirmations share the same per-parking-type lock.
drop policy "admins manage capacity" on public.parking_capacity_rules;
create policy "admins read capacity" on public.parking_capacity_rules for select to authenticated using (public.is_admin());

create trigger parking_capacity_audit after insert or update or delete on public.parking_capacity_rules
  for each row execute function booking_private.audit_booking_change();
create index audit_logs_parking_capacity_idx on public.audit_logs (created_at desc, id)
  where table_name = 'parking_capacity_rules';

create index bookings_pending_parking_idx on public.bookings (parking_type, parking_start_at, parking_end_at)
  where status = 'pending_confirmation';

-- Build a sweep of half-open intervals. Changes at the same instant are netted
-- before computing occupancy, so a departure and arrival can share the same bay.
create function booking_private.parking_timeline(
  p_type public.parking_type, p_start timestamptz, p_end timestamptz,
  p_exclude uuid, p_include_pending boolean
)
returns table (starts_at timestamptz, ends_at timestamptz, occupied bigint, pending bigint, capacity integer)
language sql stable set search_path = '' as $$
  with reservations as materialized (
    select greatest(b.parking_start_at, p_start) as starts_at,
      least(b.parking_end_at, p_end) as ends_at, b.status,
      (select count(*) from public.booking_vehicles v where v.booking_id = b.id) as spaces
    from public.bookings b
    where b.parking_type = p_type and b.id is distinct from p_exclude
      and b.parking_start_at < p_end and b.parking_end_at > p_start
      and (b.status = 'confirmed' or (p_include_pending and b.status = 'pending_confirmation'))
  ), deltas as (
    select r.starts_at as at, r.status, r.spaces as delta from reservations r
    union all select r.ends_at, r.status, -r.spaces from reservations r
    union all select p_start, 'confirmed', 0
    union all select p_end, 'confirmed', 0
    union all select c.effective_from, 'confirmed', 0 from public.parking_capacity_rules c
      where c.parking_type = p_type and c.effective_from > p_start and c.effective_from < p_end
    union all select c.effective_to, 'confirmed', 0 from public.parking_capacity_rules c
      where c.parking_type = p_type and c.effective_to > p_start and c.effective_to < p_end
  ), events as (
    select at,
      coalesce(sum(delta) filter (where status = 'confirmed'), 0) as occupied_delta,
      coalesce(sum(delta) filter (where status = 'pending_confirmation'), 0) as pending_delta
    from deltas group by at
  ), segments as (
    select at, lead(at) over timeline as ends_at,
      sum(occupied_delta) over timeline as occupied,
      sum(pending_delta) over timeline as pending
    from events window timeline as (order by at)
  )
  select s.at, s.ends_at, s.occupied::bigint, s.pending::bigint, c.capacity
  from segments s
  left join public.parking_capacity_rules c on c.parking_type = p_type and c.effective_period @> s.at
  where s.ends_at > s.at and p_start < p_end
  order by s.at;
$$;

create or replace function booking_private.parking_available(
  p_type public.parking_type, p_start timestamptz, p_end timestamptz,
  p_spaces integer, p_exclude uuid default null
)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(bool_and(coalesce(t.capacity, 0) >= t.occupied + p_spaces), false)
  from booking_private.parking_timeline(p_type, p_start, p_end, p_exclude, false) t;
$$;

create or replace function public.confirm_booking(p_booking_id uuid)
returns public.bookings language plpgsql security definer set search_path = '' as $$
declare
  v_booking public.bookings;
  v_spaces integer;
begin
  if not public.is_admin() then raise exception 'Only admins may confirm bookings'; end if;
  select * into v_booking from public.bookings where id = p_booking_id for update;
  if not found then raise exception 'Booking not found'; end if;
  if v_booking.status not in ('draft', 'pending_confirmation') then
    raise exception 'This booking cannot be confirmed' using errcode = 'AV004';
  end if;
  if v_booking.parking_type is null or v_booking.parking_start_at is null or v_booking.parking_end_at is null then
    raise exception 'Booking parking interval is incomplete' using errcode = 'AV004';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_booking.parking_type::text, 0));
  select count(*) into v_spaces from public.booking_vehicles where booking_id = p_booking_id;
  if v_spaces = 0 then raise exception 'Add a parking vehicle before confirming' using errcode = 'AV004'; end if;
  if not booking_private.parking_available(v_booking.parking_type, v_booking.parking_start_at,
    v_booking.parking_end_at, v_spaces, p_booking_id) then
    raise exception 'Parking capacity unavailable for %', v_booking.parking_type using errcode = 'AV001';
  end if;
  update public.bookings set status = 'confirmed' where id = p_booking_id returning * into v_booking;
  return v_booking;
end;
$$;

create function public.admin_set_parking_capacity(
  p_type public.parking_type, p_date date, p_capacity integer
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz;
  v_today date;
  v_at timestamptz;
  v_until timestamptz;
  v_last_checkout timestamptz;
  v_conflict timestamptz;
  v_previous public.parking_capacity_rules;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_type is null or p_date is null or p_capacity is null or p_capacity < 0 then
    raise exception 'Enter a valid effective date and capacity' using errcode = 'PK001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_type::text, 0));

  v_now := clock_timestamp();
  v_today := (v_now at time zone 'Asia/Kuala_Lumpur')::date;
  if p_date < v_today then raise exception 'Capacity cannot be changed retroactively' using errcode = 'PK001'; end if;
  v_at := case when p_date = v_today then v_now else p_date::timestamp at time zone 'Asia/Kuala_Lumpur' end;

  select * into v_previous from public.parking_capacity_rules r where r.parking_type = p_type and r.effective_period @> v_at;
  if found then
    if v_previous.capacity = p_capacity then return; end if;
    v_until := v_previous.effective_to;
  else
    select min(r.effective_from) into v_until from public.parking_capacity_rules r
    where r.parking_type = p_type and r.effective_from > v_at;
  end if;

  select max(b.parking_end_at) into v_last_checkout from public.bookings b
  where b.status = 'confirmed' and b.parking_type = p_type
    and b.parking_end_at > v_at and (v_until is null or b.parking_start_at < v_until);

  if v_last_checkout is not null then
    select min(t.starts_at) into v_conflict
    from booking_private.parking_timeline(p_type, v_at, least(v_until, v_last_checkout), null, false) t
    where t.occupied > p_capacity;
    if v_conflict is not null then
      raise exception 'Capacity would invalidate confirmed reservations' using errcode = 'PK002',
        detail = to_char(v_conflict at time zone 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI');
    end if;
  end if;

  if v_previous.effective_from = v_at then
    update public.parking_capacity_rules set capacity = p_capacity where id = v_previous.id;
  else
    if v_previous.id is not null then
      update public.parking_capacity_rules set effective_to = v_at where id = v_previous.id;
    end if;
    insert into public.parking_capacity_rules (parking_type, effective_from, effective_to, capacity)
    values (p_type, v_at, v_until, p_capacity);
  end if;
end;
$$;

create function public.admin_parking_overview(p_month date, p_day date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_next date;
  v_month_start timestamptz;
  v_month_end timestamptz;
  v_day_start timestamptz;
  v_day_end timestamptz;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_month is null or p_day is null or extract(day from p_month) <> 1 then
    raise exception 'Invalid parking calendar date' using errcode = 'PK001';
  end if;
  v_next := (p_month + interval '1 month')::date;
  if p_day < p_month or p_day >= v_next then raise exception 'Day is outside the selected month' using errcode = 'PK001'; end if;

  v_month_start := p_month::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_month_end := v_next::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_day_start := p_day::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_day_end := (p_day + 1)::timestamp at time zone 'Asia/Kuala_Lumpur';

  return (
    with days as (
      select p_month + calendar.day_offset as day,
        (p_month + calendar.day_offset)::timestamp at time zone 'Asia/Kuala_Lumpur' as starts_at,
        (p_month + calendar.day_offset + 1)::timestamp at time zone 'Asia/Kuala_Lumpur' as ends_at
      from generate_series(0, v_next - p_month - 1) calendar(day_offset)
    ), timeline as materialized (
      select types.parking_type, segments.*
      from unnest(enum_range(null::public.parking_type)) types(parking_type)
      cross join lateral booking_private.parking_timeline(types.parking_type, v_month_start, v_month_end, null, true) segments
    ), stats as (
      select d.day, t.parking_type, max(t.occupied) as peak_occupied, max(t.pending) as peak_pending,
        min(coalesce(t.capacity, 0) - t.occupied) as minimum_available,
        max(case when t.capacity > 0 then round(100 * t.occupied::numeric / t.capacity, 1)
          when t.occupied > 0 then 100 else 0 end) as peak_percent,
        min(t.capacity) as minimum_capacity, max(t.capacity) as maximum_capacity,
        bool_and(t.capacity is not null) as fully_configured
      from days d join timeline t on t.starts_at < d.ends_at and t.ends_at > d.starts_at
      group by d.day, t.parking_type
    ), selected_segments as (
      select parking_type, greatest(starts_at, v_day_start) as starts_at, least(ends_at, v_day_end) as ends_at,
        occupied, pending, capacity, coalesce(capacity, 0) - occupied as available,
        case when capacity > 0 then round(100 * occupied::numeric / capacity, 1)
          when occupied > 0 then 100 else 0 end as percent
      from timeline where starts_at < v_day_end and ends_at > v_day_start
    ), bookings as (
      select b.id, b.reference, b.parking_type, b.parking_start_at, b.parking_end_at,
        coalesce(b.guest_name, p.full_name) as customer,
        b.parking_end_at > v_day_start as occupying,
        b.parking_start_at >= v_day_start as checks_in,
        b.parking_end_at < v_day_end as checks_out,
        (select count(*) from public.booking_vehicles v where v.booking_id = b.id) as spaces
      from public.bookings b left join public.user_profiles p on p.id = b.customer_profile_id
      where b.status = 'confirmed' and b.parking_type is not null
        and b.parking_start_at < v_day_end and b.parking_end_at >= v_day_start
    )
    select jsonb_build_object(
      'calendar', (select jsonb_agg(to_jsonb(stats) order by day, parking_type) from stats),
      'segments', (select jsonb_agg(to_jsonb(selected_segments) order by parking_type, starts_at) from selected_segments),
      'bookings', coalesce((select jsonb_agg(to_jsonb(bookings) order by parking_start_at, id) from bookings), '[]'::jsonb),
      'rules', (select coalesce(jsonb_agg(to_jsonb(r) order by r.effective_from desc, r.parking_type), '[]'::jsonb)
        from public.parking_capacity_rules r),
      'changes', coalesce((select jsonb_agg(to_jsonb(changes) order by created_at desc, id) from (
        select a.id, a.created_at, p.full_name as actor, a.old_data, a.new_data
        from public.audit_logs a left join public.user_profiles p on p.id = a.actor_profile_id
        where a.table_name = 'parking_capacity_rules' order by a.created_at desc, a.id limit 30
      ) changes), '[]'::jsonb)
    )
  );
end;
$$;

revoke all on function public.admin_parking_overview(date, date),
  public.admin_set_parking_capacity(public.parking_type, date, integer) from public, anon, authenticated;
grant execute on function public.admin_parking_overview(date, date),
  public.admin_set_parking_capacity(public.parking_type, date, integer) to authenticated;
