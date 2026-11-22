create index bookings_confirmed_checkout_idx on public.bookings (parking_end_at) where status = 'confirmed';
create index shuttle_jobs_dispatch_times_idx on public.shuttle_jobs (scheduled_pickup_at, expected_end_at)
  where scheduled_pickup_at is not null;
create index shuttle_jobs_requested_times_idx on public.shuttle_jobs (requested_pickup_at)
  where scheduled_pickup_at is null;
create index shuttle_assignments_dashboard_idx on public.shuttle_assignments (scheduled_pickup_at, expected_end_at)
  where released_at is null and driver_id is not null;
create index payments_dashboard_unverified_idx on public.payments (id) where verification_status = 'unverified';

create function public.admin_operations_dashboard(
  p_from date, p_to date, p_week date, p_day date, p_driver_start time, p_driver_end time
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_now timestamptz := statement_timestamp();
  v_today date := (v_now at time zone 'Asia/Kuala_Lumpur')::date;
  v_today_start timestamptz;
  v_tomorrow timestamptz;
  v_range_start timestamptz;
  v_range_end timestamptz;
  v_week_start timestamptz;
  v_week_end timestamptz;
  v_day_start timestamptz;
  v_day_end timestamptz;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_week is null or p_day is null
    or not isfinite(p_from) or not isfinite(p_to) or not isfinite(p_week) or not isfinite(p_day)
    or p_to < p_from or extract(isodow from p_week) <> 1
    or (p_driver_start is null) <> (p_driver_end is null)
    or p_driver_start = p_driver_end or p_driver_start = time '24:00' then
    raise exception 'Invalid dashboard dates or interval' using errcode = 'OP001';
  end if;
  v_today_start := v_today::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_tomorrow := (v_today + 1)::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_range_start := p_from::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_range_end := (p_to + 1)::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_week_start := p_week::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_week_end := (p_week + 7)::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_day_start := p_day::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_day_end := (p_day + 1)::timestamp at time zone 'Asia/Kuala_Lumpur';

  return (
    with windows as (
      select 'week' as kind, p_week as first_day, 7 as length
      union all select 'demand', v_today, 14
    ), days as (
      select w.kind, w.first_day + i.day_index as day,
        (w.first_day + i.day_index)::timestamp at time zone 'Asia/Kuala_Lumpur' as starts,
        (w.first_day + i.day_index + 1)::timestamp at time zone 'Asia/Kuala_Lumpur' as ends
      from windows w cross join lateral generate_series(0, w.length - 1) i(day_index)
    ), parking as materialized (
      select w.kind, k.parking_type, t.*
      from windows w cross join unnest(enum_range(null::public.parking_type)) k(parking_type)
      cross join lateral booking_private.parking_timeline(k.parking_type,
        w.first_day::timestamp at time zone 'Asia/Kuala_Lumpur',
        (w.first_day + w.length)::timestamp at time zone 'Asia/Kuala_Lumpur', null, true) t
    ), parking_days as (
      select d.kind, d.day, p.parking_type,
        max(p.occupied) as peak_occupied, max(p.pending) as peak_pending,
        bool_and(p.capacity is not null) as configured,
        min(p.capacity) as min_capacity, max(p.capacity) as max_capacity,
        round(max(case when p.capacity > 0 then 100 * p.occupied::numeric / p.capacity
          when p.occupied > 0 then 100 else 0 end), 1) as peak_percent,
        round(max(case when p.capacity > 0 then 100 * (p.occupied + p.pending)::numeric / p.capacity
          when p.occupied + p.pending > 0 then 100 else 0 end), 1) as demand_percent,
        bool_or(p.capacity is not null and p.occupied > p.capacity) as over_capacity
      from days d join parking p on p.kind = d.kind and p.starts_at < d.ends and p.ends_at > d.starts
      group by d.kind, d.day, p.parking_type
    ), parking_now as (
      select k.parking_type, t.occupied, t.capacity,
        case when t.capacity is not null then greatest(0, t.capacity - t.occupied) end as available
      from unnest(enum_range(null::public.parking_type)) k(parking_type)
      cross join lateral booking_private.parking_timeline(k.parking_type, v_now, v_now + interval '1 microsecond', null, false) t
    ), movements as materialized (
      select 'check_in' as kind, b.id, b.reference, b.parking_start_at as at, b.parking_type, b.customer_profile_id, b.guest_name
      from public.bookings b where b.status = 'confirmed' and (
        (b.parking_start_at >= v_today_start and b.parking_start_at < v_tomorrow)
        or (b.parking_start_at >= v_week_start and b.parking_start_at < v_week_end)
        or (b.parking_start_at >= v_day_start and b.parking_start_at < v_day_end))
      union all
      select 'check_out', b.id, b.reference, b.parking_end_at, b.parking_type, b.customer_profile_id, b.guest_name
      from public.bookings b where b.status = 'confirmed' and (
        (b.parking_end_at >= v_today_start and b.parking_end_at < v_tomorrow)
        or (b.parking_end_at >= v_week_start and b.parking_end_at < v_week_end)
        or (b.parking_end_at >= v_day_start and b.parking_end_at < v_day_end))
    ), dated_jobs as (
      select j.id, j.booking_id, j.job_type, j.status, j.pickup_location, j.destination, j.assignment_conflict,
        b.reference, b.status as booking_status, j.scheduled_pickup_at, j.expected_end_at, j.requested_pickup_at,
        coalesce(j.scheduled_pickup_at, j.requested_pickup_at,
          case when j.job_type = 'departure' then b.parking_start_at else b.parking_end_at end, j.created_at) as starts,
        coalesce(j.requested_passengers, b.passenger_count) as passengers,
        coalesce(j.requested_large_suitcases, b.large_suitcase_count) as suitcases
      from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
      where j.status <> 'cancelled' and b.status not in ('cancelled', 'no_show')
    ), jobs as materialized (
      select j.*, coalesce(j.expected_end_at, j.starts + interval '1 microsecond') as ends,
        j.status in ('draft', 'scheduled', 'in_transit') and j.booking_status <> 'completed' as actionable,
        s.assignment_count, s.fully_staffed and j.assignment_conflict is null as fully_staffed,
        s.conflicts as resource_conflict,
        s.conflicts or j.assignment_conflict is not null as conflict
      from dated_jobs j
      cross join lateral booking_private.dispatch_staffing(j.id, j.passengers, j.suitcases) s
      where (j.starts < v_range_end and coalesce(j.expected_end_at, j.starts + interval '1 microsecond') > v_range_start)
        or (j.starts < v_week_end and coalesce(j.expected_end_at, j.starts + interval '1 microsecond') > v_week_start)
        or (j.starts < v_day_end and coalesce(j.expected_end_at, j.starts + interval '1 microsecond') > v_day_start)
    ), selected_jobs as materialized (
      select * from jobs j where j.starts < v_range_end and j.ends > v_range_start and j.actionable
    ), timeline as materialized (
      select a.id, a.job_id, a.driver_id, d.full_name as driver, b.reference,
        a.scheduled_pickup_at as starts, a.expected_end_at as ends,
        booking_private.resource_assignment_issue('driver', d.id, a) as driver_issue,
        booking_private.resource_assignment_issue('vehicle', a.vehicle_id, a) as vehicle_issue
      from public.shuttle_assignments a join public.drivers d on d.id = a.driver_id
      join public.shuttle_jobs j on j.id = a.job_id join public.bookings b on b.id = j.booking_id
      where a.released_at is null and a.driver_id is not null and a.scheduled_pickup_at < v_week_end and a.expected_end_at > v_week_start
        and j.status <> 'cancelled' and b.status not in ('cancelled', 'no_show')
    ), active_drivers as (
      select d.id from public.drivers d left join public.user_profiles p on p.id = d.profile_id
      where d.is_active and (d.profile_id is null or (p.is_active and p.role = 'driver'))
    ), availability_days as (
      select day from days where kind = 'week' union select p_day
    ), availability as materialized (
      select a.day, case when p_driver_start is not null then (
        select count(*) from active_drivers d
        where booking_private.resource_issue('driver', d.id,
          (a.day + p_driver_start) at time zone 'Asia/Kuala_Lumpur',
          (a.day + p_driver_end + case when p_driver_end < p_driver_start then interval '1 day' else interval '0' end)
            at time zone 'Asia/Kuala_Lumpur', null) is null
      ) end as available_drivers
      from availability_days a
    ), week as (
      select d.day, a.available_drivers,
        (select count(*) from movements m where m.kind = 'check_in' and m.at >= d.starts and m.at < d.ends) as check_ins,
        (select count(*) from movements m where m.kind = 'check_out' and m.at >= d.starts and m.at < d.ends) as check_outs,
        (select count(*) from jobs j where j.starts < d.ends and j.ends > d.starts) as jobs,
        (select count(*) from jobs j where j.starts < d.ends and j.ends > d.starts and j.actionable and not j.fully_staffed) as understaffed,
        (select count(distinct t.driver_id) from timeline t where t.starts < d.ends and t.ends > d.starts) as scheduled_drivers,
        (select count(*) from timeline t where t.starts < d.ends and t.ends > d.starts) as assignments,
        (select jsonb_agg(to_jsonb(p) - array['kind', 'day'] order by p.parking_type) from parking_days p where p.kind = 'week' and p.day = d.day) as parking
      from days d join availability a on a.day = d.day where d.kind = 'week'
    ), daily as (
      select m.kind, m.id, m.reference, m.at, null::timestamptz as ends,
        null::timestamptz as scheduled_at, null::timestamptz as requested_at,
        coalesce(m.guest_name, p.full_name) as detail, m.parking_type::text as extra,
        null::boolean as editable, null::boolean as fully_staffed, null::boolean as conflict
      from movements m left join public.user_profiles p on p.id = m.customer_profile_id
      where m.at >= v_day_start and m.at < v_day_end
      union all
      select 'shuttle', j.id, j.reference, j.starts, j.expected_end_at, j.scheduled_pickup_at, j.requested_pickup_at,
        j.pickup_location || ' to ' || j.destination, j.job_type::text,
        j.status in ('draft', 'scheduled') and j.booking_status <> 'completed', j.fully_staffed, j.conflict
      from jobs j where j.starts < v_day_end and j.ends > v_day_start
    )
    select jsonb_build_object(
      'today', v_today,
      'parking', (select jsonb_agg(to_jsonb(n) order by n.parking_type) from parking_now n),
      'kpis', jsonb_build_object(
        'occupied', (select coalesce(sum(occupied), 0) from parking_now),
        'check_ins', (select count(*) from movements m where m.kind = 'check_in' and m.at >= v_today_start and m.at < v_tomorrow),
        'check_outs', (select count(*) from movements m where m.kind = 'check_out' and m.at >= v_today_start and m.at < v_tomorrow),
        'pending_bookings', (select count(*) from public.bookings b where b.status = 'pending_confirmation'),
        'pending_payments', (select count(*) from public.payments p where p.verification_status = 'unverified'),
        'unassigned', (select count(*) from selected_jobs where assignment_count = 0),
        'partial', (select count(*) from selected_jobs where assignment_count > 0 and not fully_staffed),
        'conflicts', (select count(*) from selected_jobs where resource_conflict),
        'available_drivers', (select available_drivers from availability where day = p_day),
        'active_drivers', (select count(*) from active_drivers)
      ),
      'week', (select jsonb_agg(to_jsonb(w) order by w.day) from week w),
      'daily_count', (select count(*) from daily),
      'daily', coalesce((select jsonb_agg(to_jsonb(e) order by e.at, e.kind, e.id)
        from (select * from daily order by at, kind, id limit 60) e), '[]'::jsonb),
      'timeline', coalesce((select jsonb_agg(to_jsonb(t) order by t.driver, t.starts, t.id) from timeline t), '[]'::jsonb),
      'high_demand', coalesce((select jsonb_agg(to_jsonb(p) - 'kind' order by p.day, p.parking_type)
        from parking_days p where p.kind = 'demand' and p.configured and p.demand_percent >= 85), '[]'::jsonb)
    )
  );
end;
$$;

revoke all on function public.admin_operations_dashboard(date, date, date, date, time, time) from public, anon, authenticated;
grant execute on function public.admin_operations_dashboard(date, date, date, date, time, time) to authenticated;
