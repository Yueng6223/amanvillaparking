-- Use current active-route settings for new dispatch decisions. Keep the
-- booking's original route snapshot and leave all saved assignments untouched.
create function booking_private.dispatch_route_duration(p_job public.shuttle_jobs)
returns interval language sql stable set search_path = '' as $$
  select coalesce(
    (select make_interval(mins => r.estimated_duration_minutes + r.buffer_minutes)
      from public.shuttle_routes r where r.id = p_job.route_id and r.is_active),
    p_job.expected_end_at - p_job.scheduled_pickup_at,
    make_interval(mins => p_job.route_duration_minutes + p_job.route_buffer_minutes)
  );
$$;

revoke all on function booking_private.dispatch_route_duration(public.shuttle_jobs) from public, anon, authenticated, service_role;

create or replace function booking_private.dispatch_interval(p_job public.shuttle_jobs)
returns table (pickup_at timestamptz, end_at timestamptz)
language sql stable set search_path = '' as $$
  select case
      when p_job.legacy_review_state in ('unverified','historical') then null
      when p_job.route_id is not null and p_job.status in ('draft','scheduled') then p_job.requested_pickup_at
      else p_job.scheduled_pickup_at end,
    case
      when p_job.legacy_review_state in ('unverified','historical') then null
      when p_job.route_id is not null and p_job.status in ('draft','scheduled') then
        p_job.requested_pickup_at + booking_private.dispatch_route_duration(p_job)
      else p_job.expected_end_at end;
$$;

create or replace function booking_private.guard_shuttle_route_snapshot()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.route_id is null then return new; end if;
  if (old.route_id, old.route_duration_minutes, old.route_buffer_minutes, old.pickup_location, old.destination)
    is distinct from (new.route_id, new.route_duration_minutes, new.route_buffer_minutes, new.pickup_location, new.destination) then
    raise exception 'Managed shuttle route cannot be changed on this job' using errcode = 'RT002';
  end if;
  if (new.scheduled_pickup_at, new.expected_end_at) is distinct from (old.scheduled_pickup_at, old.expected_end_at)
    and new.scheduled_pickup_at is not null and new.expected_end_at <
      new.scheduled_pickup_at + booking_private.dispatch_route_duration(old) then
    raise exception 'Scheduled interval is shorter than the route and buffer' using errcode = 'RT003';
  end if;
  return new;
end;
$$;
