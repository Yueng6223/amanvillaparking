-- The import preview only needs a feasible witness. Leave uncertain groups for
-- staff review instead of exhaustively optimizing every combination.
create or replace function booking_private.legacy_history_fleet_group(p_trips jsonb)
returns boolean language plpgsql stable set search_path = '' as $$
declare
  itinerary jsonb;
  trip jsonb;
  candidate jsonb;
  allocation jsonb := '[]';
  horizon interval;
begin
  select make_interval(mins => coalesce(max(estimated_duration_minutes + buffer_minutes), 0))
    into horizon from public.shuttle_routes where is_active;

  with recursive jobs as materialized (
    select booking_private.vehicle_commitment(j, b) as trip
    from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
    where b.status = 'confirmed' and j.status in ('draft', 'scheduled', 'in_transit')
  ), connected(trip) as (
    select value from jsonb_array_elements(p_trips)
    union
    select j.trip from connected c join jobs j
      on (j.trip->>'start')::timestamptz < (c.trip->>'end')::timestamptz + horizon
      and (j.trip->>'end')::timestamptz > (c.trip->>'start')::timestamptz - horizon
  )
  select jsonb_agg(c.trip order by (c.trip->>'start')::timestamptz, c.trip->>'key', c.trip->>'id')
    into itinerary from connected c;

  if jsonb_array_length(itinerary) > 8 then return false; end if;
  for trip in select value from jsonb_array_elements(itinerary) loop
    select option.plan into candidate
    from booking_private.vehicle_trip_options(trip, allocation) option(plan)
    where booking_private.vehicle_plan_positions(allocation || option.plan)
    order by jsonb_array_length(option.plan), option.plan::text
    limit 1;
    if not found then return false; end if;
    allocation := allocation || candidate;
  end loop;
  return true;
end;
$$;
