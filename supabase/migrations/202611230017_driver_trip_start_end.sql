-- Keep historical progress values while allowing started trips to end in one step.
create or replace function public.driver_update_progress(p_assignment uuid, p_progress text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_assignment public.shuttle_assignments;
  v_next text;
begin
  v_assignment := booking_private.lock_driver_assignment(p_assignment);
  if p_progress = v_assignment.driver_progress then return; end if;
  v_next := case
    when v_assignment.driver_progress = 'assigned' then 'on_the_way'
    when v_assignment.driver_progress in ('on_the_way', 'arrived', 'passenger_picked_up') then 'completed'
  end;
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
