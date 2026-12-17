begin;
set local lock_timeout = '5s';

-- Keep the physical staffing calculation intact. A review only clears the
-- staffing task for this precise load, schedule, vehicle set and driver set.
create table booking_private.dispatch_shortfall_reviews (
  job_id uuid primary key references public.shuttle_jobs(id) on delete cascade,
  reviewed_by uuid not null,
  reviewed_at timestamptz not null default now(),
  plan jsonb not null
);
revoke all on booking_private.dispatch_shortfall_reviews from public, anon, authenticated, service_role;

create function booking_private.dispatch_shortfall_plan(p_job uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'confirmed', j.confirmed_vehicle_count, 'assigned', a.total,
    'passengers', coalesce(j.requested_passengers,b.passenger_count),
    'large', coalesce(j.requested_large_suitcases,b.large_suitcase_count), 'small', j.requested_small_suitcases,
    'pickup', extract(epoch from j.scheduled_pickup_at), 'end', extract(epoch from j.expected_end_at),
    'origin', j.pickup_location, 'destination', j.destination, 'pairs', a.pairs,
    'seats', a.seats, 'largeCapacity', a.large_capacity, 'smallCapacity', a.small_capacity)
  from public.shuttle_jobs j join public.bookings b on b.id=j.booking_id
  cross join lateral (
    select count(*) as total, sum(p.passenger_capacity) as seats, sum(p.large_suitcase_capacity) as large_capacity,
      sum(p.small_suitcase_capacity) as small_capacity,
      jsonb_agg(jsonb_build_array(s.id,s.driver_id,s.vehicle_id,p.id) order by s.id) as pairs
    from public.shuttle_assignments s
    left join public.shuttle_vehicle_capacity_profiles p on p.vehicle_id=s.vehicle_id and p.is_active
      and (p.id=s.capacity_profile_id or (s.capacity_profile_id is null and p.name='Standard'))
    where s.job_id=j.id and s.released_at is null
    having count(*) > 0 and count(*)=count(s.driver_id) and count(*)=count(p.id)
  ) a
  where j.id=p_job and j.status in ('scheduled','in_transit') and j.assignment_conflict is null
    and (j.legacy_review_state is null or j.legacy_review_state='verified')
    and (a.total < j.confirmed_vehicle_count or a.seats < coalesce(j.requested_passengers,b.passenger_count)
      or a.large_capacity < coalesce(j.requested_large_suitcases,b.large_suitcase_count)
      or a.small_capacity < j.requested_small_suitcases);
$$;

create function booking_private.dispatch_shortfall_reviewed(p_job uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from booking_private.dispatch_shortfall_reviews r
    where r.job_id=p_job and r.plan=booking_private.dispatch_shortfall_plan(r.job_id));
$$;
revoke all on function booking_private.dispatch_shortfall_plan(uuid),
  booking_private.dispatch_shortfall_reviewed(uuid) from public, anon, authenticated, service_role;

-- Only carry forward explicit overrides from the current save, with the
-- original requested and assigned capacities. Older count-only checkboxes
-- were never sent to the database and must be reconfirmed.
insert into booking_private.dispatch_shortfall_reviews(job_id,reviewed_by,reviewed_at,plan)
select j.id, l.actor_profile_id, l.created_at, s.plan
from public.shuttle_jobs j
join public.audit_logs l on l.table_name='shuttle_jobs' and l.record_id=j.id::text and l.created_at=j.updated_at
cross join lateral (select booking_private.dispatch_shortfall_plan(j.id) as plan offset 0) s
where j.status='scheduled' and j.expected_end_at > now() and l.actor_profile_id is not null
  and l.new_data->>'capacity_override_reason' is not null
  and not exists (select 1 from public.shuttle_assignments a where a.job_id=j.id and a.updated_at>l.created_at)
  and s.plan @> jsonb_build_object('passengers',l.new_data->'requested_passengers',
    'large',l.new_data->'requested_large_suitcases','small',l.new_data->'requested_small_suitcases',
    'seats',l.new_data->'assigned_passenger_capacity','largeCapacity',l.new_data->'assigned_suitcase_capacity',
    'smallCapacity',l.new_data->'assigned_small_suitcase_capacity')
on conflict do nothing;

-- Reuse the existing role checks, locks, version check, DS005 reason
-- requirement, availability checks and assignment audit in the same transaction.
alter function public.admin_save_dispatch(uuid,timestamptz,jsonb,text) set schema booking_private;
revoke all on function booking_private.admin_save_dispatch(uuid,timestamptz,jsonb,text)
  from public, anon, authenticated, service_role;
create function public.admin_save_dispatch(p_job uuid,p_version timestamptz,p_pairs jsonb,p_override text,
  p_accept_fewer boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare
  plan jsonb;
begin
  perform booking_private.admin_save_dispatch(p_job,p_version,p_pairs,p_override);
  delete from booking_private.dispatch_shortfall_reviews where job_id=p_job;
  if p_accept_fewer is true or nullif(btrim(p_override),'') is not null then
    plan := booking_private.dispatch_shortfall_plan(p_job);
    if plan is not null and (p_accept_fewer is true
        or (plan->>'assigned')::integer >= coalesce((plan->>'confirmed')::integer,0)) then
      insert into booking_private.dispatch_shortfall_reviews(job_id,reviewed_by,plan) values(p_job,auth.uid(),plan);
      insert into public.audit_logs(actor_profile_id,booking_id,table_name,record_id,action,new_data)
        select auth.uid(),j.booking_id,'shuttle_jobs',j.id::text,'update',
          jsonb_build_object('staffing_shortfall_accepted',true,'plan',plan) from public.shuttle_jobs j where j.id=p_job;
    end if;
  end if;
end;
$$;
revoke all on function public.admin_save_dispatch(uuid,timestamptz,jsonb,text,boolean) from public, anon, authenticated, service_role;
grant execute on function public.admin_save_dispatch(uuid,timestamptz,jsonb,text,boolean) to authenticated;

create or replace function booking_private.dispatch_entry(p_job uuid)
returns jsonb language sql stable set search_path = '' as $$
  select base.entry || jsonb_build_object('transfer_preference', j.transfer_preference, 'past', state.past, 'legacy_review_state', j.legacy_review_state,
    'confirmed_vehicle_count', j.confirmed_vehicle_count,
    'shortfall_reviewed', not (base.entry->>'conflicts')::boolean and booking_private.dispatch_shortfall_reviewed(j.id),
    'editable', (base.entry->>'editable')::boolean and not state.past and j.legacy_review_state is distinct from 'unverified')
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
      where (j.legacy_review_state is null or j.legacy_review_state = 'verified'
        or (j.legacy_review_state='unverified' and exists (
          select 1 from public.legacy_import_batches h where h.id=b.legacy_batch_id and h.version>=40)))
        and j.status in ('draft', 'scheduled', 'in_transit')
        and b.status not in ('cancelled', 'completed', 'no_show')
        and not booking_private.dispatch_is_past(j, b)
        and (j.assignment_conflict is not null or s.conflicts or
          (s.fully_staffed is not true and not booking_private.dispatch_shortfall_reviewed(j.id)))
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

commit;
