begin;

-- Derive expiry when dispatch is read or edited. Keep the actual trip status
-- and assignment history, including driver progress, for historical records.
create function booking_private.dispatch_is_past(p_job public.shuttle_jobs, p_booking public.bookings,
  p_at timestamptz default statement_timestamp())
returns boolean language sql stable set search_path = '' as $$
  select p_job.status in ('draft', 'scheduled', 'in_transit') and coalesce(
    coalesce(p_job.expected_end_at,
      p_job.requested_pickup_at + booking_private.dispatch_route_duration(p_job),
      p_job.requested_pickup_at,
      case when p_job.job_type = 'departure' then p_booking.parking_start_at else p_booking.parking_end_at end
    ) <= p_at, false);
$$;

revoke all on function booking_private.dispatch_is_past(public.shuttle_jobs, public.bookings, timestamptz)
  from public, anon, authenticated, service_role;

create or replace function booking_private.booking_staffing(p_booking public.bookings)
returns text language sql stable set search_path = '' as $$
  select case
    when count(*) = 0 then 'none'
    when bool_and(staffing = 'full' and assignment_conflict is null) then 'full'
    when bool_and(staffing = 'unassigned') then 'unassigned'
    else 'partial' end
  from (
    select j.assignment_conflict, case when j.status = 'completed' then 'full' else
      booking_private.job_staffing(j.id, coalesce(j.requested_passengers, p_booking.passenger_count),
        coalesce(j.requested_large_suitcases, p_booking.large_suitcase_count)) end as staffing
    from public.shuttle_jobs j
    where j.booking_id = p_booking.id and j.status <> 'cancelled'
      and j.legacy_review_state is distinct from 'historical'
      and not booking_private.dispatch_is_past(j, p_booking)
  ) jobs;
$$;

create or replace function booking_private.booking_vehicle_trips(p_booking uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(booking_private.vehicle_commitment(j, b) || jsonb_build_object('key', j.job_type::text)
    order by j.job_type), '[]'::jsonb)
  from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
  where b.id = p_booking and j.status in ('draft','scheduled','in_transit')
    and not booking_private.dispatch_is_past(j, b)
    and (j.legacy_review_state is null or j.legacy_review_state='verified');
$$;

create or replace function booking_private.dispatch_entry(p_job uuid)
returns jsonb language sql stable set search_path = '' as $$
  select base.entry || jsonb_build_object('transfer_preference', j.transfer_preference, 'past', state.past,
    'editable', (base.entry->>'editable')::boolean and not state.past)
  from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
  cross join lateral (select booking_private.dispatch_entry_before_transfer(j.id) as entry offset 0) base
  cross join lateral (select booking_private.dispatch_is_past(j, b) as past) state
  where j.id = p_job;
$$;

create or replace function public.admin_dispatch_staffing_queue(p_page integer)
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
      where (j.legacy_review_state is null or j.legacy_review_state = 'verified')
        and j.status in ('draft', 'scheduled', 'in_transit')
        and b.status not in ('cancelled', 'completed', 'no_show')
        and not booking_private.dispatch_is_past(j, b)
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

create or replace function public.admin_dispatch_board(p_from date, p_to date, p_filter text, p_page integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_start timestamptz; v_end timestamptz;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to) or p_from > p_to
    or (p_filter is not null and p_filter not in ('assigned', 'unassigned', 'partial', 'full', 'conflicts')) then
    raise exception 'Invalid dispatch filters' using errcode = 'DS001';
  end if;
  v_start := p_from::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_end := (p_to + 1)::timestamp at time zone 'Asia/Kuala_Lumpur';
  return (
    with candidates as (
      select j.id, j.assignment_conflict, booking_private.dispatch_is_past(j, b) as past,
        coalesce(j.scheduled_pickup_at, j.requested_pickup_at,
          case when j.job_type = 'departure' then b.parking_start_at else b.parking_end_at end, j.created_at) as sort_at,
        coalesce(j.requested_passengers, b.passenger_count) as passengers,
        coalesce(j.requested_large_suitcases, b.large_suitcase_count) as suitcases
      from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
      where (j.legacy_review_state is null or j.legacy_review_state = 'verified')
        and ((j.scheduled_pickup_at < v_end and j.expected_end_at > v_start)
        or (j.scheduled_pickup_at is null and
          coalesce(j.requested_pickup_at, case when j.job_type = 'departure' then b.parking_start_at else b.parking_end_at end, j.created_at) >= v_start
          and coalesce(j.requested_pickup_at, case when j.job_type = 'departure' then b.parking_start_at else b.parking_end_at end, j.created_at) < v_end))
    ), matching as (
      select c.id, c.sort_at from candidates c
      where p_filter is null or (not c.past and exists (
        select 1 from booking_private.dispatch_staffing(c.id, c.passengers, c.suitcases) s
        where case p_filter
          when 'assigned' then s.assignment_count > 0
          when 'unassigned' then s.assignment_count = 0
          when 'partial' then s.assignment_count > 0 and (not s.fully_staffed or c.assignment_conflict is not null)
          when 'full' then s.fully_staffed and c.assignment_conflict is null
          when 'conflicts' then s.conflicts or c.assignment_conflict is not null
          else false end
      ))
    ), page as (
      select * from matching order by sort_at, id limit 40
      offset ((greatest(1, least(1000000, coalesce(p_page, 1))) - 1) * 40)
    )
    select jsonb_build_object('total', (select count(*) from matching),
      'jobs', coalesce((select jsonb_agg(booking_private.dispatch_entry(page.id) order by sort_at, id) from page), '[]'::jsonb))
  );
end;
$$;

create or replace function public.admin_operations_dashboard(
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
        booking_private.dispatch_is_past(j, b) as past,
        coalesce(j.scheduled_pickup_at, j.requested_pickup_at,
          case when j.job_type = 'departure' then b.parking_start_at else b.parking_end_at end, j.created_at) as starts,
        coalesce(j.requested_passengers, b.passenger_count) as passengers,
        coalesce(j.requested_large_suitcases, b.large_suitcase_count) as suitcases
      from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
      where j.status <> 'cancelled' and b.status not in ('cancelled', 'no_show')
        and (j.legacy_review_state is null or j.legacy_review_state = 'verified')
    ), jobs as materialized (
      select j.*, coalesce(j.expected_end_at, j.starts + interval '1 microsecond') as ends,
        j.status in ('draft', 'scheduled', 'in_transit') and j.booking_status <> 'completed' and not j.past as actionable,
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
        null::boolean as editable, null::boolean as fully_staffed, null::boolean as conflict, null::boolean as past
      from movements m left join public.user_profiles p on p.id = m.customer_profile_id
      where m.at >= v_day_start and m.at < v_day_end
      union all
      select 'shuttle', j.id, j.reference, j.starts, j.expected_end_at, j.scheduled_pickup_at, j.requested_pickup_at,
        j.pickup_location || ' to ' || j.destination, j.job_type::text,
        j.status in ('draft', 'scheduled') and j.actionable, j.fully_staffed, j.conflict and not j.past, j.past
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

create or replace function public.admin_booking_detail(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return (
    select jsonb_build_object(
      'booking', (to_jsonb(b) - array['submission_key', 'submission_digest']) || jsonb_build_object(
        'customer_name', coalesce(b.guest_name, p.full_name),
        'customer_phone', coalesce(b.guest_phone, p.phone),
        'customer_email', case when b.guest_name is not null then b.guest_email else p.email end
      ),
      'staffing', booking_private.booking_staffing(b),
      'paymentStatus', booking_private.payment_status(b.id),
      'vehicles', coalesce((select jsonb_agg(to_jsonb(v) order by v.created_at, v.id)
        from public.booking_vehicles v where v.booking_id = b.id), '[]'::jsonb),
      'jobs', coalesce((select jsonb_agg(to_jsonb(j) || jsonb_build_object(
        'dispatch_past', booking_private.dispatch_is_past(j, b),
        'staffing', booking_private.job_staffing(j.id, coalesce(j.requested_passengers, b.passenger_count),
          coalesce(j.requested_large_suitcases, b.large_suitcase_count)),
        'assignments', coalesce((
          select jsonb_agg(to_jsonb(a) || jsonb_build_object(
            'driver_name', d.full_name, 'vehicle_plate', vehicle.registration_number,
            'driver_issue', booking_private.resource_assignment_issue('driver', a.driver_id, a),
            'vehicle_issue', booking_private.resource_assignment_issue('vehicle', a.vehicle_id, a)
          ) order by a.released_at nulls first, a.created_at, a.id)
          from public.shuttle_assignments a
          left join public.drivers d on d.id = a.driver_id
          left join public.shuttle_vehicles vehicle on vehicle.id = a.vehicle_id
          where a.job_id = j.id
        ), '[]'::jsonb)
      ) order by j.job_type) from public.shuttle_jobs j where j.booking_id = b.id), '[]'::jsonb),
      'payments', coalesce((select jsonb_agg(jsonb_build_object(
        'id', payment.id, 'amount', payment.amount, 'method', payment.method, 'status', payment.verification_status,
        'currency', payment.currency, 'created_at', payment.created_at
      ) order by payment.created_at desc) from public.payments payment where payment.booking_id = b.id), '[]'::jsonb),
      'history', coalesce((
        select jsonb_agg(to_jsonb(history) order by history.created_at desc, history.id)
        from (
          select log.id, log.table_name, log.action, log.created_at, log.old_data, log.new_data, actor.full_name as actor
          from public.audit_logs log left join public.user_profiles actor on actor.id = log.actor_profile_id
          where log.booking_id = b.id or (log.booking_id is null and log.table_name = 'bookings' and log.record_id = b.id::text)
          order by log.created_at desc, log.id limit 100
        ) history
      ), '[]'::jsonb)
    )
    from public.bookings b left join public.user_profiles p on p.id = b.customer_profile_id
    where b.id = p_id
  );
end;
$$;

create or replace function public.admin_save_dispatch(
  p_job uuid, p_version timestamptz, p_pairs jsonb, p_override text
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_booking public.bookings;
  v_job public.shuttle_jobs;
  v_booking_id uuid;
  v_resource uuid;
  v_pair record;
  v_count integer;
  v_seats integer;
  v_luggage integer;
  v_small_luggage integer;
  v_passengers integer;
  v_suitcases integer;
  v_issue text;
  v_reason text;
  v_move boolean;
  v_start timestamptz;
  v_end timestamptz;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if jsonb_typeof(p_pairs) is distinct from 'array' then
    raise exception 'Enter complete driver/vehicle pairs' using errcode = 'DS001';
  end if;
  v_count := jsonb_array_length(p_pairs);
  if v_count > 100 or exists (select 1 from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid, profile_id uuid)
    where x.vehicle_id is null)
    or (select count(distinct x.driver_id) <> count(x.driver_id) or count(distinct x.vehicle_id) <> v_count
      from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid, profile_id uuid)) then
    raise exception 'Each driver and vehicle can appear only once, in a complete pair' using errcode = 'DS001';
  end if;

  perform booking_private.lock_vehicle_booking();
  select booking_id into v_booking_id from public.shuttle_jobs where id = p_job;
  select * into v_booking from public.bookings where id = v_booking_id for update;
  select * into v_job from public.shuttle_jobs where id = p_job and booking_id = v_booking.id for update;
  if not found then raise exception 'Shuttle job not found' using errcode = 'DS002'; end if;
  if v_job.updated_at is distinct from p_version then raise exception 'Job changed, reload before assigning' using errcode = 'DS003'; end if;
  if v_job.status not in ('draft', 'scheduled') or v_booking.status in ('cancelled', 'completed', 'no_show') then
    raise exception 'This shuttle job cannot be edited' using errcode = 'DS001';
  end if;

  if booking_private.dispatch_is_past(v_job, v_booking) then
    raise exception 'This trip is in the past and no longer needs dispatch' using errcode = 'DS006';
  end if;

  select pickup_at, end_at into v_start, v_end from booking_private.dispatch_interval(v_job);
  if v_start is null or v_end is null or not isfinite(v_start) or not isfinite(v_end) or v_start >= v_end then
    raise exception 'A requested pickup and managed route are required' using errcode = 'RT004';
  end if;

  -- Lock all old and new resources in a consistent order before reading availability.
  for v_resource in
    select a.driver_id from public.shuttle_assignments a where a.job_id = p_job and a.released_at is null and a.driver_id is not null
    union select x.driver_id from jsonb_to_recordset(p_pairs) x(driver_id uuid) where x.driver_id is not null
    order by 1
  loop perform booking_private.resource_lock('driver', v_resource); end loop;
  for v_resource in
    select a.vehicle_id from public.shuttle_assignments a where a.job_id = p_job and a.released_at is null and a.vehicle_id is not null
    union select x.vehicle_id from jsonb_to_recordset(p_pairs) x(vehicle_id uuid)
    order by 1
  loop perform booking_private.resource_lock('vehicle', v_resource); end loop;

  for v_pair in select * from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid, profile_id uuid) loop
    if v_pair.driver_id is not null then
      v_issue := booking_private.resource_issue('driver', v_pair.driver_id, v_start, v_end, p_job);
    if v_issue is not null then
      raise exception 'Driver scheduling conflict' using errcode = 'DS004', detail = 'driver:' || v_issue;
    end if;
    end if;
    v_issue := booking_private.resource_issue('vehicle', v_pair.vehicle_id, v_start, v_end, p_job);
    if v_issue is not null then
      raise exception 'Vehicle scheduling conflict' using errcode = 'DS004', detail = 'vehicle:' || v_issue;
    end if;
  end loop;
  if exists (select 1 from jsonb_to_recordset(p_pairs) x(vehicle_id uuid, profile_id uuid)
    where not exists (select 1 from public.shuttle_vehicle_capacity_profiles p where p.vehicle_id = x.vehicle_id and p.is_active
      and (p.id = x.profile_id or (x.profile_id is null and p.name = 'Standard')))) then
    raise exception 'Choose an active capacity profile for each vehicle' using errcode = 'DS001';
  end if;
  select coalesce(sum(p.passenger_capacity), 0), coalesce(sum(p.large_suitcase_capacity), 0),
    coalesce(sum(p.small_suitcase_capacity), 0) into v_seats, v_luggage, v_small_luggage
  from jsonb_to_recordset(p_pairs) x(vehicle_id uuid, profile_id uuid)
  join public.shuttle_vehicle_capacity_profiles p on p.vehicle_id = x.vehicle_id
    and (p.id = x.profile_id or (x.profile_id is null and p.name = 'Standard'));
  v_passengers := coalesce(v_job.requested_passengers, v_booking.passenger_count);
  v_suitcases := coalesce(v_job.requested_large_suitcases, v_booking.large_suitcase_count);
  if v_count > 0 and (v_seats < v_passengers or v_luggage < v_suitcases
    or v_small_luggage < v_job.requested_small_suitcases) then
    v_reason := nullif(btrim(p_override), '');
    if coalesce(length(v_reason), 0) not between 1 and 500 then
      raise exception 'Capacity warning requires an override reason' using errcode = 'DS005';
    end if;
  end if;

  v_move := v_job.scheduled_pickup_at is distinct from v_start or v_job.expected_end_at is distinct from v_end;
  update public.shuttle_assignments a set released_at = now()
  where a.job_id = p_job and a.released_at is null and (v_move or not exists (
    select 1 from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid, profile_id uuid)
    where x.driver_id is not distinct from a.driver_id and x.vehicle_id = a.vehicle_id
      and x.profile_id is not distinct from a.capacity_profile_id
  ));
  update public.shuttle_jobs set scheduled_pickup_at = v_start, expected_end_at = v_end,
    status = 'scheduled', assignment_conflict = null where id = p_job;
  insert into public.shuttle_assignments (job_id, driver_id, vehicle_id, capacity_profile_id)
  select p_job, x.driver_id, x.vehicle_id, x.profile_id from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid, profile_id uuid)
  where not exists (select 1 from public.shuttle_assignments a where a.job_id = p_job and a.released_at is null
    and a.driver_id = x.driver_id and a.vehicle_id = x.vehicle_id);

  if v_booking.status = 'confirmed' or v_count > 0 then
    perform booking_private.vehicle_reservation_plan(booking_private.booking_vehicle_trips(v_booking.id), v_booking.id);
  end if;

  if v_reason is not null then
    insert into public.audit_logs (actor_profile_id, booking_id, table_name, record_id, action, new_data)
    values (auth.uid(), v_booking.id, 'shuttle_jobs', p_job::text, 'update', jsonb_build_object(
      'capacity_override_reason', v_reason, 'assigned_passenger_capacity', v_seats,
      'assigned_suitcase_capacity', v_luggage, 'assigned_small_suitcase_capacity', v_small_luggage,
      'requested_small_suitcases', v_job.requested_small_suitcases, 'requested_passengers', v_passengers, 'requested_large_suitcases', v_suitcases
    ));
  end if;
end;
$$;

commit;
