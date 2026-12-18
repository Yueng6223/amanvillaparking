begin;
set local lock_timeout = '5s';

-- Keep one row per outstanding action. The existing unique token still
-- identifies the exact set of actions shown in a confirmation dialog.
alter table booking_private.booking_undo drop constraint booking_undo_pkey,
  add column step bigint generated always as identity primary key;
create index booking_undo_steps on booking_private.booking_undo(booking_id,step desc);

-- Compare only the lifecycle fields restored by undo. Payments, contact edits
-- and reference changes do not invalidate a check-in and must survive undo.
create function booking_private.lifecycle_digest(p_id uuid)
returns bytea language sql stable set search_path = '' set timezone = 'UTC' as $$
  select sha256(convert_to(jsonb_build_array(status,checked_in_at,checked_out_at,
    cancelled_at,rejected_at,cancellation_reason)::text,'UTF8'))
  from public.bookings where id=p_id;
$$;
revoke all on function booking_private.lifecycle_digest(uuid) from public,anon,authenticated,service_role;

-- Upgrade only previously safe records. Do not revive stale recovery tokens.
update booking_private.booking_undo u set expected=booking_private.lifecycle_digest(u.booking_id)
  where u.expected=sha256(convert_to(booking_private.booking_state(u.booking_id)::text,'UTF8'));

create or replace function public.admin_perform_booking_action(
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
  if p_operation='delete' then
    prior := prior || jsonb_build_object('reviews',array(
      select to_jsonb(r) from booking_private.dispatch_shortfall_reviews r
        join public.shuttle_jobs j on j.id=r.job_id where j.booking_id=p_id));
  end if;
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
      'price', prior->'prices'->0,
      'confirmedRevision', (select max(revision) from public.booking_price_snapshots where booking_id=p_id),
      'confirmedTotal', (select total_amount_myr from public.bookings where id=p_id),
      'confirmedReason', (select payment_total_reason from public.bookings where id=p_id));
  end if;
  -- An older open dialog must never silently reverse a newer operation.
  update booking_private.booking_undo set token=gen_random_uuid() where booking_id=p_id;
  insert into booking_private.booking_undo(booking_id, actor, reference, operation, previous, expected)
    values (p_id, auth.uid(), b.reference, p_operation, prior,
      booking_private.lifecycle_digest(p_id));
end;
$$;


-- A deletion is restored from the bookings list. For a live booking the
-- original admin may choose any step in their uninterrupted action history.
create or replace function public.admin_booking_undo_options(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode='42501'; end if;
  if p_id is null then
    return coalesce((select jsonb_agg(jsonb_build_object('token',token,'reference',reference,
      'operation',operation,'performed_at',performed_at) order by step desc)
      from booking_private.booking_undo where actor=auth.uid() and operation='delete'),'[]'::jsonb);
  end if;
  return (with history as (
    select u.*, bool_and(actor=auth.uid() and operation<>'delete') over w as owned,
      array_agg(operation) over (order by step desc rows between unbounded preceding and 1 preceding) as later,
      first_value(expected) over w as head
    from booking_private.booking_undo u where booking_id=p_id
    window w as (order by step desc)
  )
  select coalesce(jsonb_agg(jsonb_build_object('token',token,'reference',b.reference,
    'operation',operation,'performed_at',performed_at,'later',coalesce(later,'{}'::text[]))
    order by step desc),'[]'::jsonb)
    from history h join public.bookings b on b.id=h.booking_id
    where owned and head=booking_private.lifecycle_digest(p_id));
end;
$$;

create function booking_private.reverse_booking_step(p_token uuid)
returns uuid language plpgsql set search_path = '' as $$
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
  if u.expected is distinct from booking_private.lifecycle_digest(u.booking_id) then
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
    update booking_private.booking_undo set restoring=false where booking_id=u.booking_id;
    insert into booking_private.dispatch_shortfall_reviews
      select * from jsonb_populate_recordset(null::booking_private.dispatch_shortfall_reviews,prior->'reviews');
  else
    b := jsonb_populate_record(null::public.bookings, prior->'booking');
    update public.bookings set status = b.status, checked_in_at = b.checked_in_at, checked_out_at = b.checked_out_at,
      cancelled_at = b.cancelled_at, rejected_at = b.rejected_at, cancellation_reason = b.cancellation_reason
    where id = u.booking_id;
    if u.operation in ('cancel','reject') then
      update public.shuttle_jobs j set status = old.status, cancelled_at = old.cancelled_at,
        assignment_conflict = old.assignment_conflict, confirmed_vehicle_count = old.confirmed_vehicle_count
      from jsonb_populate_recordset(null::public.shuttle_jobs, prior->'jobs') old
      where j.id = old.id and j.booking_id = u.booking_id;
      update public.shuttle_assignments set released_at = null
        where released_at is not null and id in (select jsonb_array_elements_text(prior->'active')::uuid);
    end if;
    -- Confirmation affects price and count but never assigns a driver.
    -- Preserve subsequent re-quotes, manual totals and dispatch changes.
    if u.operation='confirm' then
      select max(revision) into latest from public.booking_price_snapshots where booking_id=u.booking_id;
      if not (prior ? 'confirmedRevision') or latest is not distinct from (prior->>'confirmedRevision')::integer then
        update public.shuttle_jobs j set confirmed_vehicle_count=old.confirmed_vehicle_count
          from jsonb_populate_recordset(null::public.shuttle_jobs,prior->'jobs') old
          where j.id=old.id and j.booking_id=u.booking_id and j.status in ('draft','scheduled')
            and j.confirmed_vehicle_count is distinct from old.confirmed_vehicle_count;
        update public.bookings set total_amount_myr=b.total_amount_myr, payment_total_reason=b.payment_total_reason
          where id=u.booking_id and (not (prior ? 'confirmedTotal') or
            (total_amount_myr is not distinct from (prior->>'confirmedTotal')::numeric
              and payment_total_reason is not distinct from prior->>'confirmedReason'));
        if prior->'price'->'quote' is not null and latest > (prior->'price'->>'revision')::integer then
          insert into public.booking_price_snapshots(booking_id,revision,quote)
            values(u.booking_id,latest+1,prior->'price'->'quote');
        end if;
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


revoke all on function booking_private.reverse_booking_step(uuid) from public,anon,authenticated,service_role;

-- Roll back the selected action and its dependants as one transaction. Any
-- failed authorization, parking, fleet or assignment check aborts every step.
create or replace function public.admin_undo_booking_action(p_token uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  target booking_private.booking_undo;
  item booking_private.booking_undo;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode='42501'; end if;
  perform booking_private.lock_vehicle_booking();
  select * into target from booking_private.booking_undo where token=p_token and actor=auth.uid() for update;
  if not found then raise exception 'Undo unavailable' using errcode='BU001'; end if;
  perform booking_private.lock_booking_state(target.booking_id);
  for item in select * from booking_private.booking_undo where booking_id=target.booking_id
    and step>=target.step order by step desc for update loop
    if item.actor<>auth.uid() or (item.operation='delete' and item.step<>target.step) then
      raise exception 'Another action must be reversed first' using errcode='BU001';
    end if;
    perform booking_private.reverse_booking_step(item.token);
  end loop;
  update booking_private.booking_undo set token=gen_random_uuid() where booking_id=target.booking_id;
  return target.booking_id;
end;
$$;
commit;
