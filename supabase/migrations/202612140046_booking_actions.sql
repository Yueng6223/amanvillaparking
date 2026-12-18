begin;

-- One undo per booking. Only the staff member who performed it may use it.
-- There is intentionally no FK to bookings: a deletion must be recoverable.
create table booking_private.booking_undo (
  booking_id uuid primary key,
  token uuid not null unique default gen_random_uuid(),
  actor uuid not null,
  reference text not null,
  operation text not null,
  performed_at timestamptz not null default clock_timestamp(),
  previous jsonb not null,
  expected bytea,
  restoring boolean not null default false
);
create index booking_undo_deleted on booking_private.booking_undo(actor, performed_at desc) where operation = 'delete';
revoke all on booking_private.booking_undo from public, anon, authenticated, service_role;

-- Canonical order matters for detecting intervening changes, including finance and dispatch.
create function booking_private.booking_state(p_id uuid)
returns jsonb language sql stable set search_path = '' set timezone = 'UTC' as $$
  with jobs as (select * from public.shuttle_jobs where booking_id = p_id),
    assignments as (select * from public.shuttle_assignments where job_id in (select id from jobs))
  select jsonb_build_object(
    'booking', to_jsonb(b),
    'claims', array(select reference from booking_private.booking_reference_claims where booking_id = p_id order by reference),
    'vehicles', array(select to_jsonb(v) from public.booking_vehicles v where booking_id = p_id order by id),
    'payments', array(select to_jsonb(p) from public.payments p where booking_id = p_id order by id),
    'prices', array(select to_jsonb(s) from public.booking_price_snapshots s where booking_id = p_id order by revision desc),
    'legacy', array(select to_jsonb(l) from public.legacy_booking_review l where booking_id = p_id),
    'jobs', array(select to_jsonb(j) from jobs j order by id),
    'assignments', array(select to_jsonb(a) - 'job_period' from assignments a order by id),
    'issues', array(select to_jsonb(i) from public.shuttle_issues i where assignment_id in (select id from assignments) order by id)
  ) from public.bookings b where b.id = p_id;
$$;

create function booking_private.lock_booking_state(p_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  perform booking_private.lock_vehicle_booking();
  perform 1 from public.bookings where id = p_id for update;
  perform 1 from public.shuttle_jobs where booking_id = p_id order by id for update;
  perform 1 from public.shuttle_assignments a join public.shuttle_jobs j on j.id = a.job_id
    where j.booking_id = p_id order by a.id for update of a;
  perform 1 from public.payments where booking_id = p_id order by id for update;
  perform 1 from public.legacy_booking_review where booking_id = p_id for update;
  perform 1 from public.booking_vehicles where booking_id = p_id order by id for update;
end;
$$;

-- Keep the existing quote approval, typed deletion and cancellation checks in one transaction.
create function public.admin_perform_booking_action(
  p_id uuid, p_version timestamptz, p_operation text, p_actual timestamptz default null,
  p_reason text default null, p_approved jsonb default null, p_vehicle_counts jsonb default null,
  p_confirmation text default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  prior jsonb;
  actual timestamptz;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  perform booking_private.lock_booking_state(p_id);
  select * into b from public.bookings where id = p_id;
  if not found then raise exception 'Booking not found' using errcode = 'AV003'; end if;
  if b.updated_at is distinct from p_version then raise exception 'Booking changed' using errcode = 'AV005'; end if;
  prior := booking_private.booking_state(p_id);
  if p_operation = 'confirm' then
    perform public.admin_confirm_with_vehicle_quote(p_id, p_version, p_approved, p_vehicle_counts);
  elsif p_operation = 'delete' then
    perform public.admin_delete_booking(p_id, p_version, p_confirmation);
  elsif p_operation in ('cancel', 'reject') then
    perform public.admin_booking_transition(p_id, p_version, p_operation, p_reason, false);
  elsif p_operation in ('check_in', 'check_out') and b.status = 'confirmed' then
    actual := coalesce(p_actual, clock_timestamp());
    if not isfinite(actual) or actual > clock_timestamp() then
      raise exception 'Use a current or past time' using errcode = 'BT001';
    end if;
    if p_operation = 'check_in' and b.checked_in_at is null then
      update public.bookings set checked_in_at = actual where id = p_id;
    elsif p_operation = 'check_out' and b.checked_in_at is not null then
      if actual <= b.checked_in_at then raise exception 'Exit must be after entry' using errcode = 'BT002'; end if;
      if b.parking_type is not null then
        perform pg_advisory_xact_lock(hashtextextended(b.parking_type::text, 0));
      end if;
      update public.bookings set checked_out_at = actual, status = 'completed' where id = p_id;
    else
      raise exception 'Invalid transition' using errcode = 'AV004';
    end if;
  else
    raise exception 'Invalid action' using errcode = 'AV004';
  end if;

  -- Only deletion needs the entire record. For other actions retain just the fields we can restore.
  if p_operation <> 'delete' then
    prior := jsonb_build_object(
      'booking', jsonb_build_object('status', b.status, 'checked_in_at', b.checked_in_at,
        'checked_out_at', b.checked_out_at, 'cancelled_at', b.cancelled_at, 'rejected_at', b.rejected_at,
        'cancellation_reason', b.cancellation_reason, 'total_amount_myr', b.total_amount_myr,
        'payment_total_reason', b.payment_total_reason),
      'jobs', array(select jsonb_build_object('id', j->'id', 'status', j->'status',
        'cancelled_at', j->'cancelled_at', 'assignment_conflict', j->'assignment_conflict',
        'confirmed_vehicle_count', j->'confirmed_vehicle_count') from jsonb_array_elements(prior->'jobs') j),
      'active', array(select a->>'id' from jsonb_array_elements(prior->'assignments') a where a->>'released_at' is null),
      'price', prior->'prices'->0);
  end if;
  delete from booking_private.booking_undo where booking_id = p_id;
  insert into booking_private.booking_undo(booking_id, actor, reference, operation, previous, expected)
    values (p_id, auth.uid(), b.reference, p_operation, prior,
      sha256(convert_to(booking_private.booking_state(p_id)::text, 'UTF8')));
end;
$$;

-- Only return labels and an opaque token. Never expose the saved customer record.
create function public.admin_booking_undo_options(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('token', token, 'reference', reference,
    'operation', operation, 'performed_at', performed_at) order by performed_at desc)
    from booking_private.booking_undo where actor = auth.uid() and
      case when p_id is null then operation = 'delete'
        else booking_id = p_id and operation <> 'delete'
          and expected = sha256(convert_to(booking_private.booking_state(p_id)::text, 'UTF8')) end), '[]'::jsonb);
end;
$$;

-- Same reference allocator as migration 0042. Only a locked, in-progress restore
-- can reinsert a database-assigned reference without advancing the sequence.
create or replace function public.generate_booking_reference()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  candidate text;
  legacy_number numeric := booking_private.legacy_reference_number(new.legacy_booking_id);
begin
  if new.reference is not null and exists (
    select 1 from booking_private.booking_undo u where u.booking_id = new.id and u.restoring
      and u.actor = auth.uid() and u.reference = new.reference and u.operation = 'delete'
  ) then return new; end if;
  if new.reference is not null or new.previous_reference is not null then
    raise exception 'Booking references are assigned by the database' using errcode = '23514';
  end if;
  if new.legacy_booking_id is not null then
    if legacy_number is null or legacy_number > 9223372036854775807 then
      raise exception 'Invalid legacy booking reference' using errcode = '23514';
    end if;
    candidate := booking_private.format_booking_reference(legacy_number);
    if not booking_private.claim_legacy_booking_reference(candidate, new.id)
      or (new.legacy_booking_id <> candidate and new.legacy_booking_id ~ '^AVP-[0-9]{6,}$'
        and not booking_private.claim_legacy_booking_reference(new.legacy_booking_id, new.id)) then
      raise exception 'The CSV booking number is already reserved for another booking' using errcode = '23505';
    end if;
    new.reference := candidate;
    return new;
  end if;
  loop
    candidate := booking_private.format_booking_reference(nextval('public.booking_reference_seq'));
    insert into booking_private.booking_reference_claims(reference, booking_id) values (candidate, new.id)
      on conflict (reference) do nothing;
    exit when found;
  end loop;
  new.reference := candidate;
  return new;
end;
$$;

create function booking_private.restore_deleted_booking(p_id uuid, prior jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  b public.bookings := jsonb_populate_record(null::public.bookings, prior->'booking');
  alias_name text;
begin
  update booking_private.booking_undo set restoring = true where booking_id = p_id;
  b.updated_at := clock_timestamp();
  insert into public.bookings select b.*;
  -- Some installations release claims on deletion. Never steal a reused reference.
  for alias_name in select jsonb_array_elements_text(prior->'claims') loop
    insert into booking_private.booking_reference_claims(reference, booking_id) values (alias_name, p_id)
      on conflict (reference) do nothing;
    if not exists (select 1 from booking_private.booking_reference_claims where reference = alias_name and booking_id = p_id) then
      raise exception 'Reference in use' using errcode = 'BR002';
    end if;
  end loop;
  insert into public.legacy_booking_review select * from jsonb_populate_recordset(null::public.legacy_booking_review, prior->'legacy');
  insert into public.booking_vehicles select * from jsonb_populate_recordset(null::public.booking_vehicles, prior->'vehicles');
  insert into public.booking_price_snapshots select * from jsonb_populate_recordset(null::public.booking_price_snapshots, prior->'prices');
  insert into public.payments select * from jsonb_populate_recordset(null::public.payments, prior->'payments');
  insert into public.shuttle_jobs select * from jsonb_populate_recordset(null::public.shuttle_jobs, prior->'jobs');
  -- job_period is generated. Let the existing assignment triggers and exclusions validate resources.
  insert into public.shuttle_assignments(id,job_id,driver_id,vehicle_id,scheduled_pickup_at,expected_end_at,
    created_at,updated_at,released_at,driver_progress,progress_updated_at,capacity_profile_id)
  select id,job_id,driver_id,vehicle_id,scheduled_pickup_at,expected_end_at,
    created_at,updated_at,released_at,driver_progress,progress_updated_at,capacity_profile_id
    from jsonb_populate_recordset(null::public.shuttle_assignments, prior->'assignments');
  insert into public.shuttle_issues select * from jsonb_populate_recordset(null::public.shuttle_issues, prior->'issues');
end;
$$;

create function public.admin_undo_booking_action(p_token uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  u booking_private.booking_undo;
  b public.bookings;
  prior jsonb;
  latest integer;
  spaces integer;
  finished_jobs uuid[];
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  perform booking_private.lock_vehicle_booking();
  select * into u from booking_private.booking_undo where token = p_token and actor = auth.uid() for update;
  if not found then raise exception 'Undo unavailable' using errcode = 'BU001'; end if;
  perform booking_private.lock_booking_state(u.booking_id);
  if u.expected is distinct from sha256(convert_to(booking_private.booking_state(u.booking_id)::text, 'UTF8')) then
    raise exception 'Booking changed' using errcode = 'BU001';
  end if;
  prior := u.previous;
  -- Restore historical assignments before closing their trips. Never disable the
  -- assignment validators, and never publish an intermediate trip status.
  if u.operation in ('cancel','reject','delete') then
    select array_agg((j->>'id')::uuid) into finished_jobs
      from jsonb_array_elements(prior->'jobs') j where j->>'status' = 'completed';
    if finished_jobs is not null then
      prior := jsonb_set(prior, '{jobs}', (select jsonb_agg(
        case when j->>'status' = 'completed' then j || '{"status":"scheduled"}'::jsonb else j end)
        from jsonb_array_elements(prior->'jobs') j));
    end if;
  end if;
  if u.operation = 'delete' then
    perform booking_private.restore_deleted_booking(u.booking_id, prior);
  else
    b := jsonb_populate_record(null::public.bookings, prior->'booking');
    update public.bookings set status = b.status, checked_in_at = b.checked_in_at, checked_out_at = b.checked_out_at,
      cancelled_at = b.cancelled_at, rejected_at = b.rejected_at, cancellation_reason = b.cancellation_reason,
      total_amount_myr = b.total_amount_myr, payment_total_reason = b.payment_total_reason
    where id = u.booking_id;
    if u.operation in ('cancel','reject','confirm') then
      update public.shuttle_jobs j set status = old.status, cancelled_at = old.cancelled_at,
        assignment_conflict = old.assignment_conflict, confirmed_vehicle_count = old.confirmed_vehicle_count
      from jsonb_populate_recordset(null::public.shuttle_jobs, prior->'jobs') old
      where j.id = old.id and j.booking_id = u.booking_id;
      update public.shuttle_assignments set released_at = null
        where released_at is not null and id in (select jsonb_array_elements_text(prior->'active')::uuid);
    end if;
    if u.operation = 'confirm' and prior->'price'->'quote' is not null then
      select max(revision) into latest from public.booking_price_snapshots where booking_id = u.booking_id;
      if latest > (prior->'price'->>'revision')::integer then
        insert into public.booking_price_snapshots(booking_id,revision,quote)
          values (u.booking_id,latest + 1,prior->'price'->'quote');
      end if;
    end if;
  end if;

  if finished_jobs is not null then
    update public.shuttle_jobs set status = 'completed' where booking_id = u.booking_id and id = any(finished_jobs);
  end if;

  -- Reacquire capacity only when the action released it. Any conflict rolls back the entire undo.
  select * into strict b from public.bookings where id = u.booking_id;
  if b.status = 'confirmed' and u.operation in ('cancel','check_out','delete') then
    if b.parking_type is not null then
      perform pg_advisory_xact_lock(hashtextextended(b.parking_type::text, 0));
      select count(*) into spaces from public.booking_vehicles where booking_id = b.id;
      if not booking_private.parking_available(b.parking_type,b.parking_start_at,b.parking_end_at,spaces,b.id) then
        raise exception 'Insufficient parking' using errcode = 'AV001';
      end if;
    end if;
    perform booking_private.vehicle_reservation_plan(booking_private.booking_vehicle_trips(b.id), b.id);
  end if;
  insert into public.audit_logs(actor_profile_id,booking_id,table_name,record_id,action,new_data)
    values(auth.uid(),b.id,'booking_undo',b.id::text,'update',jsonb_build_object('operation',u.operation,'performed_at',u.performed_at));
  delete from booking_private.booking_undo where token = p_token;
  return b.id;
end;
$$;

revoke all on function booking_private.booking_state(uuid), booking_private.lock_booking_state(uuid),
  booking_private.restore_deleted_booking(uuid,jsonb),
  public.admin_perform_booking_action(uuid,timestamptz,text,timestamptz,text,jsonb,jsonb,text),
  public.admin_undo_booking_action(uuid), public.admin_booking_undo_options(uuid) from public, anon, authenticated, service_role;
grant execute on function public.admin_perform_booking_action(uuid,timestamptz,text,timestamptz,text,jsonb,jsonb,text),
  public.admin_undo_booking_action(uuid), public.admin_booking_undo_options(uuid) to authenticated;
commit;
