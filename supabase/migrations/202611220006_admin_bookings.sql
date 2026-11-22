alter table public.bookings
  add column checked_in_at timestamptz,
  add column checked_out_at timestamptz,
  add column rejected_at timestamptz,
  add column created_by_staff uuid references public.user_profiles(id) on delete restrict;

alter table public.bookings drop constraint bookings_customer_contact;
alter table public.bookings add constraint bookings_customer_contact check (
  customer_profile_id is not null or (
    guest_name is not null and guest_phone is not null and (
      created_by_staff is not null or (terms_accepted_at is not null and terms_version is not null)
    )
  )
);

alter table public.shuttle_jobs add column assignment_conflict text;
alter table public.shuttle_assignments add column released_at timestamptz;
alter table public.shuttle_assignments
  drop constraint shuttle_assignments_unique_driver,
  drop constraint shuttle_assignments_unique_vehicle,
  drop constraint shuttle_assignments_driver_no_overlap,
  drop constraint shuttle_assignments_vehicle_no_overlap,
  add constraint shuttle_assignments_driver_no_overlap exclude using gist (driver_id with =, job_period with &&) where (released_at is null),
  add constraint shuttle_assignments_vehicle_no_overlap exclude using gist (vehicle_id with =, job_period with &&) where (released_at is null);
create unique index shuttle_assignments_active_driver_key on public.shuttle_assignments (job_id, driver_id) where released_at is null;
create unique index shuttle_assignments_active_vehicle_key on public.shuttle_assignments (job_id, vehicle_id) where released_at is null;

alter table public.audit_logs add column booking_id uuid;
create index audit_logs_booking_idx on public.audit_logs (booking_id, created_at desc);
create index bookings_admin_checkin_idx on public.bookings (parking_start_at, id);
create index bookings_admin_submitted_idx on public.bookings (created_at desc, id);

create function booking_private.audit_booking_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_old jsonb;
  v_new jsonb;
  v_row jsonb;
  v_booking uuid;
begin
  if tg_op <> 'INSERT' then v_old := to_jsonb(old) - array['submission_key', 'submission_digest']; end if;
  if tg_op <> 'DELETE' then v_new := to_jsonb(new) - array['submission_key', 'submission_digest']; end if;
  if v_old - 'updated_at' = v_new - 'updated_at' then return null; end if;
  v_row := coalesce(v_new, v_old);
  case tg_table_name
    when 'bookings' then v_booking := (v_row->>'id')::uuid;
    when 'shuttle_assignments' then
      select booking_id into v_booking from public.shuttle_jobs where id = (v_row->>'job_id')::uuid;
    else v_booking := (v_row->>'booking_id')::uuid;
  end case;
  insert into public.audit_logs (actor_profile_id, booking_id, table_name, record_id, action, old_data, new_data)
  values ((select id from public.user_profiles where id = auth.uid()), v_booking, tg_table_name, v_row->>'id', lower(tg_op), v_old, v_new);
  return null;
end;
$$;

create trigger bookings_audit after insert or update or delete on public.bookings
  for each row execute function booking_private.audit_booking_change();
create trigger booking_vehicles_audit after insert or update or delete on public.booking_vehicles
  for each row execute function booking_private.audit_booking_change();
create trigger shuttle_jobs_audit after insert or update or delete on public.shuttle_jobs
  for each row execute function booking_private.audit_booking_change();
create trigger shuttle_assignments_audit after insert or update or delete on public.shuttle_assignments
  for each row execute function booking_private.audit_booking_change();

-- Staff use transactional RPCs for booking edits and transitions.
drop policy "admins manage bookings" on public.bookings;
create policy "admins read bookings" on public.bookings for select to authenticated using (public.is_admin());
drop policy "admins manage booking vehicles" on public.booking_vehicles;
create policy "admins read booking vehicles" on public.booking_vehicles for select to authenticated using (public.is_admin());
alter policy "customers insert own bookings" on public.bookings with check (
  public.current_profile_role() = 'customer' and customer_profile_id = auth.uid()
  and status = 'draft' and submission_key is null and submission_digest is null
  and guest_name is null and guest_phone is null and guest_email is null
  and terms_accepted_at is null and terms_version is null and created_by_staff is null
  and checked_in_at is null and checked_out_at is null and rejected_at is null
);

create or replace function public.sync_assignment_schedule()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.scheduled_pickup_at is distinct from new.scheduled_pickup_at
    or old.expected_end_at is distinct from new.expected_end_at then
    update public.shuttle_assignments
    set scheduled_pickup_at = new.scheduled_pickup_at, expected_end_at = new.expected_end_at
    where job_id = new.id and released_at is null;
  end if;
  return new;
end;
$$;
create or replace function public.validate_assignment()
returns trigger language plpgsql set search_path = public as $$
declare
  v_pickup timestamptz;
  v_end timestamptz;
  v_working_exists boolean;
begin
  if new.released_at is not null then return new; end if;
  if exists (select 1 from public.shuttle_jobs where id = new.job_id and status in ('cancelled', 'completed')) then
    raise exception 'Cannot assign a closed shuttle job';
  end if;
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

update public.shuttle_assignments a set released_at = coalesce(j.cancelled_at, b.cancelled_at, now())
from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
where a.job_id = j.id and (j.status = 'cancelled' or b.status = 'cancelled');

create or replace function public.assigned_driver_jobs()
returns table (
  id uuid,
  status public.shuttle_job_status,
  scheduled_pickup_at timestamptz,
  pickup_location text,
  destination text,
  customer_name text,
  customer_phone text
)
language sql stable security definer set search_path = '' as $$
  select j.id, j.status, j.scheduled_pickup_at, j.pickup_location, j.destination,
    coalesce(b.guest_name, p.full_name), coalesce(b.guest_phone, p.phone)
  from public.shuttle_assignments a
  join public.drivers d on d.id = a.driver_id
  join public.shuttle_jobs j on j.id = a.job_id
  join public.bookings b on b.id = j.booking_id
  left join public.user_profiles p on p.id = b.customer_profile_id
  where d.profile_id = auth.uid()
    and d.is_active and a.released_at is null
    and public.current_profile_role() = 'driver'
    and j.status in ('scheduled', 'in_transit')
    and b.status <> 'cancelled'
  order by j.scheduled_pickup_at nulls last, j.id;
$$;




create function booking_private.job_staffing(p_job uuid, p_passengers integer, p_suitcases integer)
returns text language sql stable set search_path = '' as $$
  select case
    when count(*) = 0 then 'unassigned'
    when count(*) filter (where d.is_active and dp.is_active and dp.role = 'driver')
        < greatest(1, count(*) filter (where v.is_active))
      or coalesce(sum(v.passenger_capacity) filter (where v.is_active), 0) < greatest(1, p_passengers)
      or coalesce(sum(v.large_suitcase_capacity) filter (where v.is_active), 0) < greatest(0, p_suitcases)
      then 'partial'
    else 'full' end
  from public.shuttle_assignments a
  left join public.drivers d on d.id = a.driver_id
  left join public.user_profiles dp on dp.id = d.profile_id
  left join public.shuttle_vehicles v on v.id = a.vehicle_id
  where a.job_id = p_job and a.released_at is null;
$$;

create function booking_private.booking_staffing(p_booking public.bookings)
returns text language sql stable set search_path = '' as $$
  select case when count(*) = 0 then 'none'
    when bool_and(staffing = 'full' and assignment_conflict is null) then 'full'
    when bool_and(staffing = 'unassigned') then 'unassigned'
    else 'partial' end
  from (
    select j.assignment_conflict, case when j.status = 'completed' then 'full' else
      booking_private.job_staffing(j.id, coalesce(j.requested_passengers, p_booking.passenger_count),
        coalesce(j.requested_large_suitcases, p_booking.large_suitcase_count)) end as staffing
    from public.shuttle_jobs j where j.booking_id = p_booking.id and j.status <> 'cancelled'
  ) jobs;
$$;

create function booking_private.close_shuttle(p_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  update public.shuttle_assignments set released_at = now() where job_id = p_id and released_at is null;
  update public.shuttle_jobs set status = 'cancelled', cancelled_at = now(), assignment_conflict = null
  where id = p_id and status not in ('completed', 'cancelled');
end;
$$;

create function booking_private.save_booking_shuttle(p_booking uuid, p_direction public.shuttle_job_type, p_leg jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  v_job public.shuttle_jobs;
  v_start timestamptz;
  v_end timestamptz;
  v_pickup timestamptz;
  v_assigned boolean;
  v_schedule_failed boolean := false;
begin
  select * into v_job from public.shuttle_jobs where booking_id = p_booking and job_type = p_direction for update;
  if v_job.status in ('in_transit', 'completed') then
    -- Preserve operational history and permit edits to the other booking fields.
    return;
  end if;
  if v_job.updated_at is distinct from (p_leg->>'version')::timestamptz then
    raise exception 'Shuttle details were changed. Reload this booking.' using errcode = 'AV005';
  end if;
  if not coalesce((p_leg->>'enabled')::boolean, false) then
    if v_job.id is not null then perform booking_private.close_shuttle(v_job.id); end if;
    return;
  end if;

  v_start := (p_leg->>'scheduled')::timestamptz;
  v_end := (p_leg->>'expectedEnd')::timestamptz;
  v_pickup := (p_leg->>'requested')::timestamptz;
  if (v_start is null) <> (v_end is null) or v_start >= v_end then
    raise exception 'Invalid shuttle schedule' using errcode = 'AV004';
  end if;

  if v_job.id is null then
    insert into public.shuttle_jobs (booking_id, job_type, status, pickup_location, destination)
    values (p_booking, p_direction, 'draft', p_leg->>'origin', p_leg->>'destination')
    returning * into v_job;
  end if;
  select exists (select 1 from public.shuttle_assignments where job_id = v_job.id and released_at is null) into v_assigned;

  if v_start is distinct from v_job.scheduled_pickup_at or v_end is distinct from v_job.expected_end_at then
    if v_start is null and v_assigned then
      v_schedule_failed := true;
    else
      begin
        update public.shuttle_jobs set scheduled_pickup_at = v_start, expected_end_at = v_end where id = v_job.id;
      exception when exclusion_violation or raise_exception then
        -- Keep the previous operational schedule and assignments if the new one conflicts.
        v_schedule_failed := true;
      end;
    end if;
  end if;

  update public.shuttle_jobs set
    status = case when (case when v_schedule_failed then v_job.scheduled_pickup_at else v_start end) is null
      then 'draft'::public.shuttle_job_status else 'scheduled'::public.shuttle_job_status end,
    requested_pickup_at = v_pickup, pickup_location = p_leg->>'origin', destination = p_leg->>'destination',
    requested_passengers = (p_leg->>'passengers')::smallint,
    requested_large_suitcases = (p_leg->>'suitcases')::smallint,
    flight_number = p_leg->>'flight', notes = p_leg->>'notes', cancelled_at = null,
    assignment_conflict = case
      when v_schedule_failed then 'Schedule change conflicts with an existing assignment. The previous schedule was kept.'
      when v_assigned and exists (select 1 from public.bookings b where b.id = p_booking
        and (v_start < b.parking_start_at or v_start > b.parking_end_at)) then 'Assigned pickup falls outside the updated parking dates.'
      when v_assigned and v_pickup is distinct from v_start then 'Requested pickup differs from the assigned schedule.'
      when v_assigned and (v_job.pickup_location is distinct from p_leg->>'origin'
        or v_job.destination is distinct from p_leg->>'destination') then 'Pickup location or destination changed. Review existing assignments.'
      when v_assigned and v_start is not distinct from v_job.scheduled_pickup_at
        and v_end is not distinct from v_job.expected_end_at
        and v_pickup is not distinct from v_job.requested_pickup_at then v_job.assignment_conflict
      else null end
  where id = v_job.id;
end;
$$;

create function public.admin_save_booking(p_id uuid, p_version timestamptz, p_data jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_old public.bookings;
  v_id uuid;
  v_type public.parking_type;
  v_start timestamptz;
  v_end timestamptz;
  v_spaces integer;
  v_lock text;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  v_type := (p_data->>'type')::public.parking_type;
  v_start := (p_data->>'start')::timestamptz;
  v_end := (p_data->>'end')::timestamptz;
  v_spaces := jsonb_array_length(p_data->'vehicles');
  if v_type is null or v_start is null or v_end is null or v_start >= v_end
    or coalesce(v_spaces, 0) not between 1 and 100
    or coalesce(length(btrim(p_data->>'name')), 0) not between 2 and 120
    or coalesce(length(btrim(p_data->>'phone')), 0) not between 6 and 30
    or (select count(distinct vehicle->>'plate') from jsonb_array_elements(p_data->'vehicles') vehicle) <> v_spaces
    or exists (select 1 from jsonb_array_elements(p_data->'vehicles') vehicle
      where coalesce(vehicle->>'plate', '') !~ '^[A-Z0-9]{2,12}$'
      or coalesce(length(btrim(vehicle->>'model')), 0) > 80) then
    raise exception 'Invalid booking details' using errcode = 'AV004';
  end if;

  if p_id is not null then
    select * into v_old from public.bookings where id = p_id for update;
    if not found then raise exception 'Booking not found' using errcode = 'AV003'; end if;
    if v_old.updated_at is distinct from p_version then
      raise exception 'Booking changed. Reload before saving.' using errcode = 'AV005';
    end if;
    if v_old.status not in ('draft', 'pending_confirmation', 'confirmed') then
      raise exception 'Closed bookings cannot be edited' using errcode = 'AV004';
    end if;
    if v_old.status = 'confirmed' then
      for v_lock in select distinct t from unnest(array[v_old.parking_type::text, v_type::text]) t
        where t is not null order by t loop
        perform pg_advisory_xact_lock(hashtextextended(v_lock, 0));
      end loop;
      if not booking_private.parking_available(v_type, v_start, v_end, v_spaces, p_id) then
        raise exception 'Parking capacity is insufficient' using errcode = 'AV001';
      end if;
    end if;
  end if;

  if exists (select 1 from jsonb_array_elements(p_data->'vehicles') vehicle
    where vehicle->>'id' is not null and not exists (select 1 from public.booking_vehicles v
      where v.booking_id = p_id and v.id::text = vehicle->>'id'))
    or exists (select 1 from jsonb_array_elements(p_data->'vehicles') vehicle where vehicle->>'id' is not null
      group by vehicle->>'id' having count(*) > 1) then
    raise exception 'Invalid booking vehicles' using errcode = 'AV004';
  end if;

  if p_id is null then
    insert into public.bookings (status, guest_name, guest_phone, guest_email, parking_type, parking_start_at, parking_end_at, created_by_staff)
    values ('pending_confirmation', p_data->>'name', p_data->>'phone', p_data->>'email', v_type, v_start, v_end, auth.uid())
    returning id into v_id;
  else
    v_id := p_id;
    update public.bookings set guest_name = p_data->>'name', guest_phone = p_data->>'phone',
      guest_email = p_data->>'email', parking_type = v_type, parking_start_at = v_start, parking_end_at = v_end
    where id = p_id;
  end if;

  delete from public.booking_vehicles v where v.booking_id = v_id and not exists (
    select 1 from jsonb_array_elements(p_data->'vehicles') vehicle where vehicle->>'id' = v.id::text
  );
  update public.booking_vehicles v set model = nullif(vehicle->>'model', ''), registration_number = vehicle->>'plate',
    parking_space_code = case when v_old.parking_type is distinct from v_type then null else v.parking_space_code end
  from jsonb_array_elements(p_data->'vehicles') vehicle
  where v.booking_id = v_id and v.id::text = vehicle->>'id'
    and (v.model is distinct from nullif(vehicle->>'model', '') or v.registration_number is distinct from vehicle->>'plate'
      or (v_old.parking_type is distinct from v_type and v.parking_space_code is not null));
  insert into public.booking_vehicles (booking_id, registration_number, model)
  select v_id, vehicle->>'plate', nullif(vehicle->>'model', '') from jsonb_array_elements(p_data->'vehicles') vehicle
  where vehicle->>'id' is null;

  perform booking_private.save_booking_shuttle(v_id, 'departure', p_data->'departure');
  perform booking_private.save_booking_shuttle(v_id, 'return', p_data->'return');
  return v_id;
end;
$$;

create function public.admin_booking_transition(
  p_id uuid, p_version timestamptz, p_operation text, p_reason text, p_reviewed_staffing boolean
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_booking public.bookings;
  v_job uuid;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  select * into v_booking from public.bookings where id = p_id for update;
  if not found then raise exception 'Booking not found' using errcode = 'AV003'; end if;
  if v_booking.updated_at is distinct from p_version then
    raise exception 'Booking changed. Reload before continuing.' using errcode = 'AV005';
  end if;

  if p_operation = 'confirm' and v_booking.status in ('draft', 'pending_confirmation') then
    -- Lock the job rows while checking the staffing acknowledgment.
    perform 1 from public.shuttle_jobs where booking_id = p_id order by id for update;
    if booking_private.booking_staffing(v_booking) in ('partial', 'unassigned') and not coalesce(p_reviewed_staffing, false) then
      raise exception 'Review the shuttle staffing warning first' using errcode = 'AV002';
    end if;
    perform public.confirm_booking(p_id);
  elsif (p_operation = 'cancel' and v_booking.status in ('draft', 'pending_confirmation', 'confirmed'))
    or (p_operation = 'reject' and v_booking.status in ('draft', 'pending_confirmation')) then
    if coalesce(length(btrim(p_reason)), 0) not between 1 and 500 then
      raise exception 'Provide a cancellation or rejection reason' using errcode = 'AV004';
    end if;
    if v_booking.status = 'confirmed' and v_booking.parking_type is not null then
      perform pg_advisory_xact_lock(hashtextextended(v_booking.parking_type::text, 0));
    end if;
    update public.bookings set status = 'cancelled', cancelled_at = now(), cancellation_reason = btrim(p_reason),
      rejected_at = case when p_operation = 'reject' then now() else null end where id = p_id;
    for v_job in select id from public.shuttle_jobs where booking_id = p_id order by id for update loop
      perform booking_private.close_shuttle(v_job);
    end loop;
  elsif p_operation = 'check_in' and v_booking.status = 'confirmed' and v_booking.checked_in_at is null then
    update public.bookings set checked_in_at = now() where id = p_id;
  elsif p_operation = 'check_out' and v_booking.status = 'confirmed' and v_booking.checked_in_at is not null then
    if v_booking.parking_type is not null then
      perform pg_advisory_xact_lock(hashtextextended(v_booking.parking_type::text, 0));
    end if;
    update public.bookings set status = 'completed', checked_out_at = now() where id = p_id;
  else
    raise exception 'This transition is not available for the current status' using errcode = 'AV004';
  end if;
end;
$$;

revoke all on function public.admin_save_booking(uuid, timestamptz, jsonb),
  public.admin_booking_transition(uuid, timestamptz, text, text, boolean) from public, anon, authenticated;
grant execute on function public.admin_save_booking(uuid, timestamptz, jsonb),
  public.admin_booking_transition(uuid, timestamptz, text, text, boolean) to authenticated;

-- Confirmation goes through the versioned lifecycle RPC and staffing review.
revoke execute on function public.confirm_booking(uuid) from authenticated;

create function booking_private.payment_status(p_id uuid)
returns text language sql stable set search_path = '' as $$
  select case when count(*) = 0 then 'none'
    when bool_or(verification_status = 'unverified') then 'unverified'
    when bool_or(verification_status = 'rejected') then 'rejected'
    else 'verified' end
  from public.payments where booking_id = p_id;
$$;

create function booking_private.phone_search_value(p_input text)
returns text language sql immutable set search_path = '' as $$
  select regexp_replace(regexp_replace(coalesce(p_input, ''), '[^0-9]', '', 'g'), '^(0060|60|0)', '');
$$;

create function public.admin_list_bookings(
  p_query text, p_from date, p_to date, p_status text, p_parking text, p_payment text,
  p_assignment text, p_sort text, p_page integer
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return (
    with candidates as (
      select b.id, b.reference, b.created_at, b.parking_start_at, b.parking_end_at, b.parking_type,
        case when b.rejected_at is not null then 'rejected'
          when b.status = 'confirmed' and b.checked_in_at is not null then 'checked_in'
          else b.status::text end as status,
        coalesce(b.guest_name, p.full_name) as customer_name, coalesce(b.guest_phone, p.phone) as customer_phone
      from public.bookings b left join public.user_profiles p on p.id = b.customer_profile_id
      where (p_from is null or b.parking_start_at >= p_from::timestamp at time zone 'Asia/Kuala_Lumpur')
        and (p_to is null or b.parking_start_at < (p_to + 1)::timestamp at time zone 'Asia/Kuala_Lumpur')
        and (p_parking is null or b.parking_type::text = p_parking)
        and (p_payment is null or booking_private.payment_status(b.id) = p_payment)
        and (p_assignment is null or booking_private.booking_staffing(b) = p_assignment)
        and (p_query is null or strpos(lower(coalesce(b.reference, '')), lower(p_query)) > 0
          or strpos(lower(coalesce(b.guest_name, p.full_name, '')), lower(p_query)) > 0
          or (booking_private.phone_search_value(p_query) <> '' and p_query ~ '^[+0-9() .-]+$'
            and strpos(booking_private.phone_search_value(coalesce(b.guest_phone, p.phone)),
              booking_private.phone_search_value(p_query)) > 0)
          or (regexp_replace(upper(p_query), '[^A-Z0-9]', '', 'g') <> '' and exists (
            select 1 from public.booking_vehicles v where v.booking_id = b.id
              and strpos(regexp_replace(upper(v.registration_number), '[^A-Z0-9]', '', 'g'),
                regexp_replace(upper(p_query), '[^A-Z0-9]', '', 'g')) > 0
          )))
    ), matching as (
      select * from candidates c
      where p_status is null or c.status = p_status
    ), page as (
      select matching.*, row_number() over (order by
        case when p_sort = 'checkin' then parking_start_at end asc nulls last,
        case when p_sort = 'status' then status end asc nulls last,
        created_at desc, id) as sort_position
      from matching
      order by sort_position
      limit 25 offset ((greatest(1, least(1000000, coalesce(p_page, 1))) - 1) * 25)
    ), enriched as (
      select page.*,
        case when b.parking_type is not null then greatest(1, (select count(*) from public.booking_vehicles v where v.booking_id = b.id))
          else 0 end as spaces,
        booking_private.payment_status(b.id) as payment_status,
        booking_private.booking_staffing(b) as staffing
      from page join public.bookings b on b.id = page.id
    )
    select jsonb_build_object('total', (select count(*) from matching),
      'rows', coalesce((select jsonb_agg(to_jsonb(enriched) - 'sort_position' order by sort_position) from enriched), '[]'::jsonb))
  );
end;
$$;

create function public.admin_booking_detail(p_id uuid)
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
        'staffing', booking_private.job_staffing(j.id, coalesce(j.requested_passengers, b.passenger_count),
          coalesce(j.requested_large_suitcases, b.large_suitcase_count)),
        'assignments', coalesce((
          select jsonb_agg(to_jsonb(a) || jsonb_build_object(
            'driver_name', profile.full_name, 'vehicle_plate', vehicle.registration_number
          ) order by a.released_at nulls first, a.created_at, a.id)
          from public.shuttle_assignments a
          left join public.drivers d on d.id = a.driver_id
          left join public.user_profiles profile on profile.id = d.profile_id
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

revoke all on function public.admin_list_bookings(text, date, date, text, text, text, text, text, integer),
  public.admin_booking_detail(uuid) from public, anon, authenticated;
grant execute on function public.admin_list_bookings(text, date, date, text, text, text, text, text, integer),
  public.admin_booking_detail(uuid) to authenticated;
