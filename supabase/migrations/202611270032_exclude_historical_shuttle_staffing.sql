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
  ) jobs;
$$;
