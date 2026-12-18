begin;
set local lock_timeout = '5s';

-- A reference is a searchable label. All relationships still use bookings.id.
alter table public.bookings drop constraint bookings_reference_key;
create index bookings_reference_idx on public.bookings(reference);
alter table booking_private.booking_reference_claims drop constraint booking_reference_claims_pkey,
  add primary key (reference, booking_id);

-- Lock even a previously unused number. Import, auto-allocation and manual edits
-- serialize on the same key. Only an acknowledged admin edit may share a claim.
create function booking_private.lock_reference(p_reference text)
returns void language sql set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended(p_reference, 47));
$$;
revoke all on function booking_private.lock_reference(text) from public, anon, authenticated, service_role;

create or replace function booking_private.claim_legacy_booking_reference(p_reference text, p_booking uuid)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform booking_private.lock_reference(p_reference);
  if exists (select 1 from booking_private.booking_reference_claims where reference=p_reference and booking_id<>p_booking) then
    if not booking_private.retired_legacy_alias(p_reference)
      or exists (select 1 from booking_private.booking_reference_claims c join public.bookings b on b.id=c.booking_id
        where c.reference=p_reference and c.booking_id<>p_booking) then return false; end if;
    delete from booking_private.booking_reference_claims where reference=p_reference and booking_id<>p_booking;
  end if;
  insert into booking_private.booking_reference_claims values (p_reference,p_booking) on conflict do nothing;
  return true;
end;
$$;

-- Keep strict behaviour for older clients. The new form must first receive a
-- warning bound to this admin, booking version, number and set of claimants.
drop function public.admin_edit_booking_reference(uuid,timestamptz,text);
create function public.admin_edit_booking_reference(
  p_id uuid, p_version timestamptz, p_reference text, p_acknowledgement text default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  booking public.bookings;
  entered text := upper(btrim(p_reference));
  candidate text;
  number numeric;
  conflicts text;
  current_count int;
  alias_count int;
  challenge text;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if entered is null or entered !~ '^(AVP-)?[0-9]{1,19}$' then
    raise exception 'Invalid booking number' using errcode = 'BR001';
  end if;
  number := regexp_replace(entered, '^AVP-', '')::numeric;
  if number < 1 or number > 9223372036854775807 then
    raise exception 'Invalid booking number' using errcode = 'BR001';
  end if;
  candidate := booking_private.format_booking_reference(number);
  select * into booking from public.bookings where id = p_id for update;
  if not found then raise exception 'Booking not found' using errcode = 'AV003'; end if;
  if booking.updated_at is distinct from p_version then raise exception 'Booking changed' using errcode = 'AV005'; end if;
  if candidate = booking.reference then return; end if;
  perform booking_private.lock_reference(candidate);
  select string_agg(c.booking_id::text || ':' || coalesce(b.reference,'deleted'), ',' order by c.booking_id),
    count(*) filter(where b.reference=candidate), count(*) filter(where b.id is not null and b.reference<>candidate)
  into conflicts,current_count,alias_count
  from booking_private.booking_reference_claims c left join public.bookings b on b.id=c.booking_id
  where c.reference=candidate and c.booking_id<>p_id;
  if conflicts is not null then
    challenge := encode(sha256(convert_to(concat_ws('|',auth.uid(),p_id,extract(epoch from p_version),candidate,conflicts),'UTF8')),'hex');
    if p_acknowledgement is distinct from challenge then
      raise exception 'Duplicate booking number' using errcode='BR002',
        detail=jsonb_build_object('number',candidate,'currentCount',current_count,'aliasCount',alias_count,'challenge',challenge)::text;
    end if;
    insert into public.audit_logs(actor_profile_id,booking_id,table_name,record_id,action,new_data)
      values(auth.uid(),p_id,'booking_reference_override',p_id::text,'update',jsonb_build_object(
        'reference',candidate,'currentCount',current_count,'aliasCount',alias_count,'acknowledged',true));
  end if;
  insert into booking_private.booking_reference_claims(reference,booking_id) values(candidate,p_id) on conflict do nothing;
  update public.bookings set reference=candidate where id=p_id;
end;
$$;
revoke all on function public.admin_edit_booking_reference(uuid,timestamptz,text,text) from public, anon, authenticated, service_role;
grant execute on function public.admin_edit_booking_reference(uuid,timestamptz,text,text) to authenticated;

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
    perform booking_private.lock_reference(candidate);
    continue when exists (select 1 from booking_private.booking_reference_claims where reference=candidate);
    insert into booking_private.booking_reference_claims(reference,booking_id) values(candidate,new.id);
    exit;
  end loop;
  new.reference := candidate;
  return new;
end;
$$;

-- Remember who shared each number so undo cannot create a new, unreviewed collision.
create function booking_private.capture_shared_claims()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.previous := new.previous || jsonb_build_object('sharedClaims', coalesce((
    select jsonb_agg(jsonb_build_array(reference,booking_id))
    from booking_private.booking_reference_claims
    where booking_id<>new.booking_id and new.previous->'claims' ? reference
  ),'[]'::jsonb));
  return new;
end;
$$;
revoke all on function booking_private.capture_shared_claims() from public, anon, authenticated, service_role;
create trigger capture_shared_claims before insert on booking_private.booking_undo
  for each row when (new.operation='delete') execute function booking_private.capture_shared_claims();

create or replace function booking_private.restore_deleted_booking(p_id uuid, prior jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  b public.bookings := jsonb_populate_record(null::public.bookings, prior->'booking');
  alias_name text;
begin
  update booking_private.booking_undo set restoring = true where booking_id = p_id;
  b.updated_at := clock_timestamp();
  for alias_name in select jsonb_array_elements_text(prior->'claims') order by 1 loop
    perform booking_private.lock_reference(alias_name);
    if exists (select 1 from booking_private.booking_reference_claims where reference=alias_name and booking_id<>p_id
      and not coalesce(prior->'sharedClaims','[]'::jsonb) @> jsonb_build_array(jsonb_build_array(reference,booking_id))) then
      raise exception 'Reference in use' using errcode = 'BR002';
    end if;
    insert into booking_private.booking_reference_claims(reference,booking_id) values(alias_name,p_id) on conflict do nothing;
  end loop;
  insert into public.bookings select b.*;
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

-- Never select a random booking when two records for the same customer match.
create or replace function public.customer_lookup_booking(p_reference text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when count(*)=1 then jsonb_agg(jsonb_build_object('reference', b.reference, 'status', b.status))->0 end
  from public.bookings b
  where b.customer_profile_id = auth.uid() and public.current_profile_role() = 'customer'
    and (upper(btrim(p_reference)) in (upper(b.reference), upper(b.previous_reference), upper(b.legacy_booking_id))
      or exists (select 1 from booking_private.booking_reference_claims c
        where c.booking_id = b.id and c.reference = upper(btrim(p_reference))));
$$;
revoke all on function public.customer_lookup_booking(text) from public, anon, authenticated, service_role;
grant execute on function public.customer_lookup_booking(text) to authenticated;

commit;
