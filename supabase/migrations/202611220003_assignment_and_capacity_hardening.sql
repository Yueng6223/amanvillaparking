-- Keep assignment schedule synchronized with the parent shuttle job.
create or replace function public.sync_assignment_schedule()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE' and (old.scheduled_pickup_at is distinct from new.scheduled_pickup_at or old.expected_end_at is distinct from new.expected_end_at) then
    update public.shuttle_assignments
    set scheduled_pickup_at = new.scheduled_pickup_at,
        expected_end_at = new.expected_end_at,
        updated_at = now()
    where job_id = new.id;
  end if;
  return new;
end;
$$;
create trigger shuttle_jobs_sync_assignment_schedule
after update on public.shuttle_jobs
for each row execute function public.sync_assignment_schedule();

-- Validate assigned resources when an assignment is created or changed.
create or replace function public.validate_assignment()
returns trigger language plpgsql set search_path = public as $$
declare
  v_pickup timestamptz;
  v_end timestamptz;
  v_working_exists boolean;
begin
  select scheduled_pickup_at, expected_end_at into v_pickup, v_end
  from public.shuttle_jobs where id = new.job_id;

  if v_pickup is null or v_end is null or v_pickup >= v_end then
    raise exception 'Assignment requires a valid shuttle job schedule';
  end if;

  if new.scheduled_pickup_at is distinct from v_pickup or new.expected_end_at is distinct from v_end then
    new.scheduled_pickup_at := v_pickup;
    new.expected_end_at := v_end;
  end if;

  if new.driver_id is not null then
    if not exists (select 1 from public.drivers where id = new.driver_id and is_active) then
      raise exception 'Cannot assign inactive or unknown driver';
    end if;

    if exists (
      select 1 from public.driver_unavailability
      where driver_id = new.driver_id
        and unavailable_start_at < v_end
        and unavailable_end_at > v_pickup
    ) then
      raise exception 'Driver is unavailable during the shuttle interval';
    end if;

    if ((v_end at time zone 'Asia/Kuala_Lumpur')::date
        = (v_pickup at time zone 'Asia/Kuala_Lumpur')::date) then
      select exists (
        select 1 from public.driver_working_hours w
        where w.driver_id = new.driver_id
          and w.is_active
          and w.day_of_week = extract(dow from v_pickup at time zone 'Asia/Kuala_Lumpur')::smallint
          and w.start_time <= (v_pickup at time zone 'Asia/Kuala_Lumpur')::time
          and w.end_time >= (v_end at time zone 'Asia/Kuala_Lumpur')::time
          and (w.effective_from is null or w.effective_from <= (v_pickup at time zone 'Asia/Kuala_Lumpur')::date)
          and (w.effective_to is null or w.effective_to >= (v_end at time zone 'Asia/Kuala_Lumpur')::date)
      ) into v_working_exists;
    elsif ((v_end at time zone 'Asia/Kuala_Lumpur')::date
           = ((v_pickup at time zone 'Asia/Kuala_Lumpur')::date + 1)) then
      select exists (
        select 1
        from public.driver_working_hours pickup_w
        join public.driver_working_hours end_w
          on end_w.driver_id = pickup_w.driver_id
         and end_w.day_of_week = extract(dow from v_end at time zone 'Asia/Kuala_Lumpur')::smallint
        where pickup_w.driver_id = new.driver_id
          and pickup_w.is_active
          and end_w.is_active
          and pickup_w.day_of_week = extract(dow from v_pickup at time zone 'Asia/Kuala_Lumpur')::smallint
          and pickup_w.start_time <= (v_pickup at time zone 'Asia/Kuala_Lumpur')::time
          and pickup_w.end_time >= time '23:59:59'
          and end_w.start_time <= time '00:00:00'
          and end_w.end_time >= (v_end at time zone 'Asia/Kuala_Lumpur')::time
      ) into v_working_exists;
    else
      v_working_exists := false;
    end if;

    if not v_working_exists then
      raise exception 'Driver is outside configured working hours';
    end if;
  end if;

  if new.vehicle_id is not null and not exists (
    select 1 from public.shuttle_vehicles where id = new.vehicle_id and is_active
  ) then
    raise exception 'Cannot assign inactive or unknown shuttle vehicle';
  end if;

  return new;
end;
$$;
create trigger shuttle_assignments_validate
before insert or update on public.shuttle_assignments
for each row execute function public.validate_assignment();

-- The requested covered/uncovered starting capacities.
insert into public.parking_capacity_rules (parking_type, effective_from, effective_to, capacity)
values
  ('covered', '2020-01-01 00:00:00+08', null, 100),
  ('uncovered', '2020-01-01 00:00:00+08', null, 100)
;
