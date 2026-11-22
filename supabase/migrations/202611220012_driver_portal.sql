alter table public.shuttle_assignments
  add column driver_progress text not null default 'assigned' check (driver_progress in (
    'assigned', 'on_the_way', 'arrived', 'passenger_picked_up', 'completed'
  )),
  add column progress_updated_at timestamptz;

drop trigger shuttle_assignments_validate on public.shuttle_assignments;
create trigger shuttle_assignments_validate before insert or update of job_id, driver_id, vehicle_id,
  scheduled_pickup_at, expected_end_at, released_at on public.shuttle_assignments
  for each row execute function public.validate_assignment();

create table public.shuttle_issues (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references public.shuttle_assignments(id) on delete restrict,
  reported_by uuid not null references public.user_profiles(id) on delete restrict,
  kind text not null check (kind in ('delay', 'problem')),
  description text not null check (length(btrim(description)) between 1 and 1000),
  created_at timestamptz not null default now()
);
alter table public.shuttle_issues enable row level security;
revoke all on public.shuttle_issues from public, anon, authenticated;
grant select on public.shuttle_issues to authenticated;
create policy "admins read shuttle issues" on public.shuttle_issues for select to authenticated using (public.is_admin());
create index shuttle_issues_assignment_idx on public.shuttle_issues (assignment_id, created_at desc);

create function booking_private.portal_driver()
returns uuid language sql stable set search_path = '' as $$
  select d.id from public.drivers d
  where d.profile_id = auth.uid() and d.is_active and public.current_profile_role() = 'driver';
$$;

create function booking_private.portal_assignment_state(a public.shuttle_assignments, j public.shuttle_jobs, b public.bookings)
returns text language sql stable set search_path = '' as $$
  select case
    when j.status = 'cancelled' or b.status = 'cancelled' then 'cancelled'
    when a.released_at is not null then 'reassigned'
    when a.driver_progress = 'completed' or j.status = 'completed' then 'completed'
    when j.status not in ('scheduled', 'in_transit') or b.status in ('completed', 'no_show')
      or a.vehicle_id is null
      or booking_private.resource_assignment_issue('driver', a.driver_id, a) is not null
      or booking_private.resource_assignment_issue('vehicle', a.vehicle_id, a) is not null then 'unavailable'
    else 'active' end;
$$;

create function public.driver_portal_schedule()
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
        case when state.value in ('active','completed') then j.pickup_location end as pickup_location,
        case when state.value in ('active','completed') then j.destination end as destination,
        case when state.value in ('active','completed') then coalesce(b.guest_name, p.full_name) end as customer_name,
        case when state.value = 'active' then coalesce(b.guest_phone, p.phone) end as customer_phone,
        case when state.value in ('active','completed') then coalesce(j.requested_passengers, b.passenger_count) end as passengers,
        case when state.value in ('active','completed') then coalesce(j.requested_large_suitcases, b.large_suitcase_count) end as suitcases,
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
      where a.driver_id = v_driver and a.scheduled_pickup_at < v_end and a.expected_end_at > v_start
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

-- Booking then job is the same lock order used by dispatch and cancellation.
create function booking_private.lock_driver_assignment(p_assignment uuid)
returns public.shuttle_assignments language plpgsql set search_path = '' as $$
declare
  v_driver uuid := booking_private.portal_driver();
  v_booking public.bookings;
  v_job public.shuttle_jobs;
  v_assignment public.shuttle_assignments;
  v_booking_id uuid;
  v_job_id uuid;
begin
  if v_driver is null then raise exception 'Active driver access required' using errcode = '42501'; end if;
  select j.booking_id, j.id into v_booking_id, v_job_id
  from public.shuttle_assignments a join public.shuttle_jobs j on j.id = a.job_id
  where a.id = p_assignment and a.driver_id = v_driver;
  if not found then raise exception 'Assignment not available' using errcode = '42501'; end if;
  select * into v_booking from public.bookings where id = v_booking_id for update;
  select * into v_job from public.shuttle_jobs where id = v_job_id for update;
  select * into v_assignment from public.shuttle_assignments where id = p_assignment and driver_id = v_driver for update;
  if not found then raise exception 'Assignment changed' using errcode = 'DP001'; end if;
  if v_assignment.released_at is not null or v_job.status = 'cancelled' or v_booking.status = 'cancelled' then
    raise exception 'Assignment changed' using errcode = 'DP001';
  end if;

  perform booking_private.resource_lock('driver', v_driver);
  if v_assignment.vehicle_id is not null then perform booking_private.resource_lock('vehicle', v_assignment.vehicle_id); end if;
  if booking_private.portal_driver() is distinct from v_driver then
    raise exception 'Active driver access required' using errcode = '42501';
  end if;
  if booking_private.portal_assignment_state(v_assignment, v_job, v_booking) = 'unavailable' then
    raise exception 'Assignment unavailable' using errcode = 'DP001';
  end if;
  return v_assignment;
end;
$$;

create function public.driver_update_progress(p_assignment uuid, p_progress text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_assignment public.shuttle_assignments;
  v_next text;
begin
  v_assignment := booking_private.lock_driver_assignment(p_assignment);
  if p_progress = v_assignment.driver_progress then return; end if;
  v_next := case v_assignment.driver_progress
    when 'assigned' then 'on_the_way'
    when 'on_the_way' then 'arrived'
    when 'arrived' then 'passenger_picked_up'
    when 'passenger_picked_up' then 'completed' end;
  if v_next is null or p_progress is distinct from v_next
    or not exists (select 1 from public.shuttle_jobs where id = v_assignment.job_id and status in ('scheduled','in_transit')) then
    raise exception 'Invalid progress transition' using errcode = 'DP002';
  end if;

  update public.shuttle_assignments set driver_progress = p_progress, progress_updated_at = now()
  where id = p_assignment;

  if p_progress = 'completed' and not exists (
    select 1 from public.shuttle_assignments a where a.job_id = v_assignment.job_id and a.released_at is null
      and (a.driver_id is null or a.vehicle_id is null or a.driver_progress <> 'completed')
  ) then
    update public.shuttle_jobs set status = 'completed' where id = v_assignment.job_id;
  else
    update public.shuttle_jobs set status = 'in_transit' where id = v_assignment.job_id and status = 'scheduled';
  end if;
end;
$$;

create function public.driver_report_issue(p_assignment uuid, p_kind text, p_description text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_assignment public.shuttle_assignments;
  v_report uuid;
  v_booking uuid;
begin
  v_assignment := booking_private.lock_driver_assignment(p_assignment);
  if p_kind is null or p_kind not in ('delay', 'problem') or coalesce(length(btrim(p_description)), 0) not between 1 and 1000 then
    raise exception 'Enter an issue type and description' using errcode = 'DP003';
  end if;
  if not exists (select 1 from public.shuttle_jobs where id = v_assignment.job_id and status in ('scheduled','in_transit')) then
    raise exception 'Assignment closed' using errcode = 'DP001';
  end if;
  insert into public.shuttle_issues (assignment_id, reported_by, kind, description)
  values (p_assignment, auth.uid(), p_kind, btrim(p_description)) returning id into v_report;
  select booking_id into v_booking from public.shuttle_jobs where id = v_assignment.job_id;
  insert into public.audit_logs (actor_profile_id, booking_id, table_name, record_id, action, new_data)
  values (auth.uid(), v_booking, 'shuttle_issues', v_report::text, 'insert',
    jsonb_build_object('job_id', v_assignment.job_id, 'assignment_id', p_assignment, 'kind', p_kind, 'description', btrim(p_description)));
end;
$$;

create or replace function public.admin_dispatch_job(p_job uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return booking_private.dispatch_entry(p_job) || jsonb_build_object('issues', coalesce((
    select jsonb_agg(to_jsonb(report) order by created_at desc, id)
    from (
      select i.id, i.kind, i.description, i.created_at, d.full_name as driver
      from public.shuttle_issues i join public.shuttle_assignments a on a.id = i.assignment_id
      left join public.drivers d on d.id = a.driver_id where a.job_id = p_job
      order by i.created_at desc, i.id limit 30
    ) report
  ), '[]'::jsonb));
end;
$$;

revoke all on function public.driver_portal_schedule(), public.driver_update_progress(uuid, text),
  public.driver_report_issue(uuid, text, text) from public, anon, authenticated;
grant execute on function public.driver_portal_schedule(), public.driver_update_progress(uuid, text),
  public.driver_report_issue(uuid, text, text) to authenticated;
