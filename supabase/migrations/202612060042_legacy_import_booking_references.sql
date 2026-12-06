begin;

-- A retired number can be restored only for the same legacy booking.
create or replace function booking_private.retired_legacy_alias(p_alias text)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from booking_private.booking_reference_claims c
    join public.audit_logs a on a.booking_id = c.booking_id
    where c.reference = p_alias and a.action = 'delete' and a.table_name = 'bookings'
      and booking_private.legacy_reference_number(a.old_data->>'legacy_booking_id')
        = booking_private.legacy_reference_number(p_alias)
      and not exists (select 1 from public.bookings b where b.id = c.booking_id)
  );
$$;

create function booking_private.claim_legacy_booking_reference(p_reference text, p_booking uuid)
returns boolean language plpgsql set search_path = '' as $$
begin
  insert into booking_private.booking_reference_claims as claims(reference, booking_id)
    values (p_reference, p_booking)
  on conflict (reference) do update set booking_id = excluded.booking_id
    where claims.booking_id = excluded.booking_id
      or booking_private.retired_legacy_alias(excluded.reference);
  return found;
end;
$$;

create or replace function public.generate_booking_reference()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  candidate text;
  legacy_number numeric := booking_private.legacy_reference_number(new.legacy_booking_id);
begin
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

alter function booking_private.legacy_history_row(jsonb, timestamptz) rename to legacy_history_row_details;
create function booking_private.legacy_history_row(p_item jsonb, p_cutoff timestamptz)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  outcome jsonb := booking_private.legacy_history_row_details(p_item, p_cutoff);
  candidate text := booking_private.format_booking_reference(
    booking_private.legacy_reference_number(p_item->>'legacyId'));
begin
  if outcome->>'decision' = 'ready' then
    if exists (select 1 from booking_private.booking_reference_claims where reference = candidate)
      and not booking_private.retired_legacy_alias(candidate) then
      return outcome || jsonb_build_object('decision', 'blocked',
        'errors', coalesce(outcome->'errors', '[]') || jsonb_build_array(
          candidate || ' is already reserved for another booking. Reconcile the booking number before importing.'));
    end if;
    return outcome || jsonb_build_object('bookingReference', candidate);
  end if;
  return outcome;
end;
$$;

revoke all on function booking_private.claim_legacy_booking_reference(text, uuid),
  booking_private.legacy_history_row(jsonb, timestamptz) from public, anon, authenticated, service_role;

-- Keep existing links and manual edits. A conflicting claim is never reassigned
-- from a different booking, even when both bookings originated in a CSV.
set local lock_timeout = '5s';
lock table public.bookings in share row exclusive mode;
with candidates as materialized (
  select b.id, booking_private.format_booking_reference(
    booking_private.legacy_reference_number(b.legacy_booking_id)) as reference
  from public.bookings b join public.legacy_import_batches batch on batch.id = b.legacy_batch_id
  where batch.version >= 40
    and b.reference is distinct from booking_private.format_booking_reference(
      booking_private.legacy_reference_number(b.legacy_booking_id))
    and not exists (
      select 1 from public.audit_logs a where a.booking_id = b.id and a.table_name = 'bookings'
        and a.action = 'update' and a.old_data->>'reference' is distinct from a.new_data->>'reference'
    )
), claimed as materialized (
  select id, reference from candidates where reference is not null
    and booking_private.claim_legacy_booking_reference(reference, id)
)
update public.bookings b set reference = claimed.reference
from claimed where b.id = claimed.id;

commit;
