-- Public previews expose aggregate availability and calculated amounts only.
create table public.booking_rates (
  id integer primary key check (id = 1),
  covered numeric(12,2) not null check (covered >= 0),
  uncovered numeric(12,2) not null check (uncovered >= 0),
  departure numeric(12,2) not null check (departure >= 0),
  return_shuttle numeric(12,2) not null check (return_shuttle >= 0)
);

create table public.long_stay_discounts (
  id uuid primary key default gen_random_uuid(),
  min_days integer not null check (min_days > 0),
  max_days integer check (max_days >= min_days),
  percentage numeric(5,2) not null check (percentage between 0 and 100),
  active boolean not null default true
);

create table public.booking_price_snapshots (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete restrict,
  revision integer not null check (revision > 0),
  quote jsonb not null,
  quoted_at timestamptz not null default now(),
  unique (booking_id, revision)
);

create index booking_price_snapshots_discount_idx on public.booking_price_snapshots ((quote->>'discountId'))
  where quote->>'discountId' is not null;

alter table public.booking_rates enable row level security;
alter table public.long_stay_discounts enable row level security;
alter table public.booking_price_snapshots enable row level security;
revoke all on public.booking_rates, public.long_stay_discounts, public.booking_price_snapshots
  from public, anon, authenticated, service_role;
grant select on public.booking_rates, public.long_stay_discounts, public.booking_price_snapshots to authenticated;
create policy "admins read rates" on public.booking_rates for select to authenticated using (public.is_admin());
create policy "admins read discounts" on public.long_stay_discounts for select to authenticated using (public.is_admin());
create policy "admins read snapshots" on public.booking_price_snapshots for select to authenticated using (public.is_admin());

create trigger booking_rates_audit after insert or update on public.booking_rates
  for each row execute function booking_private.audit_booking_change();
create trigger long_stay_discounts_audit after insert or update or delete on public.long_stay_discounts
  for each row execute function booking_private.audit_booking_change();
create trigger booking_price_snapshots_audit after insert on public.booking_price_snapshots
  for each row execute function booking_private.audit_booking_change();

create function public.admin_save_booking_rates(p_covered text, p_uncovered text, p_departure text, p_returning text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('booking-pricing', 0));
  insert into public.booking_rates values (1, booking_private.parse_myr(p_covered, true),
    booking_private.parse_myr(p_uncovered, true), booking_private.parse_myr(p_departure, true),
    booking_private.parse_myr(p_returning, true))
  on conflict (id) do update set covered = excluded.covered, uncovered = excluded.uncovered,
    departure = excluded.departure, return_shuttle = excluded.return_shuttle;
end;
$$;

create function public.admin_save_long_stay_discount(
  p_id uuid, p_min integer, p_max integer, p_percentage text, p_active boolean, p_delete boolean
)
returns void language plpgsql security definer set search_path = '' as $$
declare v_percentage numeric;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('booking-pricing', 0));
  if p_delete then
    if exists (select 1 from public.booking_price_snapshots where quote->>'discountId' = p_id::text) then
      raise exception 'Disable a discount that was used on a booking' using errcode = 'PR003';
    end if;
    delete from public.long_stay_discounts where id = p_id;
  else
    v_percentage := booking_private.parse_myr(p_percentage, true);
    if p_min is null or p_min < 1 or p_max < p_min or v_percentage > 100 or p_active is null then
      raise exception 'Invalid discount tier' using errcode = 'PR004';
    end if;
    if p_id is null then
      insert into public.long_stay_discounts (min_days, max_days, percentage, active)
        values (p_min, p_max, v_percentage, p_active);
    else
      update public.long_stay_discounts set min_days = p_min, max_days = p_max, percentage = v_percentage, active = p_active
      where id = p_id;
      if not found then raise exception 'Discount not found' using errcode = 'PR004'; end if;
    end if;
  end if;
end;
$$;

create function booking_private.booking_quote(
  p_type public.parking_type, p_start timestamptz, p_end timestamptz, p_spaces integer,
  p_departure boolean, p_return boolean, p_lock boolean
)
returns jsonb language plpgsql set search_path = '' as $$
declare
  rates public.booking_rates;
  tier public.long_stay_discounts;
  days integer;
  daily numeric;
  parking numeric;
  discount numeric;
  departure numeric;
  v_returning numeric;
  total numeric;
begin
  if p_type is null or p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end)
    or p_end <= p_start or coalesce(p_spaces, 0) not between 1 and 100 then
    raise exception 'Invalid quote dates or vehicles' using errcode = '22023';
  end if;
  days := (p_end at time zone 'Asia/Kuala_Lumpur')::date - (p_start at time zone 'Asia/Kuala_Lumpur')::date + 1;
  if p_lock then perform pg_advisory_xact_lock_shared(hashtextextended('booking-pricing', 0)); end if;
  select * into rates from public.booking_rates where id = 1;
  if not found then raise exception 'Configure booking rates first' using errcode = 'PR001'; end if;
  select * into tier from public.long_stay_discounts d
    where d.active and days >= d.min_days and (d.max_days is null or days <= d.max_days)
    order by d.percentage desc, d.min_days desc, d.id limit 1;
  daily := case when p_type = 'covered' then rates.covered else rates.uncovered end;
  parking := daily * days * p_spaces;
  discount := round(parking * coalesce(tier.percentage, 0) / 100, 2);
  departure := case when p_departure then rates.departure else 0 end;
  v_returning := case when p_return then rates.return_shuttle else 0 end;
  total := parking - discount + departure + v_returning;
  if total >= 10000000000 then raise exception 'Booking total exceeds supported amount' using errcode = 'PR004'; end if;
  return jsonb_build_object('currency', 'MYR', 'type', p_type, 'days', days, 'spaces', p_spaces,
    'daily', daily::text, 'parking', parking::text, 'discountId', tier.id,
    'minDays', tier.min_days, 'maxDays', tier.max_days, 'percentage', coalesce(tier.percentage, 0)::text,
    'discount', discount::text, 'departure', case when p_departure then departure::text end,
    'returning', case when p_return then v_returning::text end, 'total', total::text);
end;
$$;

create function booking_private.customer_parking_available(
  p_type public.parking_type, p_start timestamptz, p_end timestamptz, p_spaces integer
)
returns boolean language plpgsql stable set search_path = '' as $$
declare
  first_day date := (p_start at time zone 'Asia/Kuala_Lumpur')::date;
  last_day date := (p_end at time zone 'Asia/Kuala_Lumpur')::date;
begin
  if not booking_private.parking_available(p_type, p_start, p_end, p_spaces) then return false; end if;
  -- A local calendar day is closed to web requests when any segment reaches 99%.
  return coalesce((select bool_and(t.capacity > 0 and t.occupied * 100 < t.capacity::bigint * 99)
    from booking_private.parking_timeline(p_type, first_day::timestamp at time zone 'Asia/Kuala_Lumpur',
      (last_day + 1)::timestamp at time zone 'Asia/Kuala_Lumpur', null, false) t), false);
end;
$$;

create function public.booking_calendar(p_month date, p_type public.parking_type)
returns jsonb language sql stable security definer set search_path = '' as $$
  with bounds as (
    select p_month as first_day, (p_month + interval '1 month')::date as next_month
    where extract(day from p_month) = 1 and p_month between date '1900-01-01' and date '9998-12-01'
  ), timeline as materialized (
    select t.* from bounds b cross join lateral booking_private.parking_timeline(p_type,
      b.first_day::timestamp at time zone 'Asia/Kuala_Lumpur',
      b.next_month::timestamp at time zone 'Asia/Kuala_Lumpur', null, false) t
  ), daily as (
    select b.first_day + n as day,
      min(coalesce(t.capacity, 0) - t.occupied) as remaining,
      max(case when t.capacity is null or t.capacity = 0 then 100::numeric
        else t.occupied::numeric * 100 / t.capacity end) as percent,
      bool_or(t.capacity is null or t.capacity = 0 or t.occupied * 100 >= t.capacity::bigint * 99) as closed
    from bounds b cross join lateral generate_series(0, b.next_month - b.first_day - 1) n
      join timeline t on t.starts_at < (b.first_day + n + 1)::timestamp at time zone 'Asia/Kuala_Lumpur'
        and t.ends_at > (b.first_day + n)::timestamp at time zone 'Asia/Kuala_Lumpur'
    group by b.first_day + n
  )
  select coalesce(jsonb_agg(to_jsonb(d) order by d.day), '[]'::jsonb) from daily d;
$$;

create function public.preview_booking_quote(
  p_type public.parking_type, p_start timestamptz, p_end timestamptz, p_spaces integer,
  p_departure boolean, p_return boolean, p_customer boolean, p_check_availability boolean default true
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare quote jsonb;
begin
  quote := booking_private.booking_quote(p_type, p_start, p_end, p_spaces, p_departure, p_return, false);
  return jsonb_build_object('quote', quote, 'available', case
    when not p_check_availability then null
    when p_customer then booking_private.customer_parking_available(p_type, p_start, p_end, p_spaces)
    else booking_private.parking_available(p_type, p_start, p_end, p_spaces) end);
end;
$$;

create function booking_private.record_booking_quote(p_id uuid, p_quote jsonb, p_previous public.booking_price_snapshots)
returns void language plpgsql set search_path = '' as $$
begin
  insert into public.booking_price_snapshots (booking_id, revision, quote)
    values (p_id, coalesce(p_previous.revision, 0) + 1, p_quote);
  -- Keep any explicitly adjusted amount due and all payment ledger entries.
  update public.bookings b set total_amount_myr = (p_quote->>'total')::numeric, payment_total_reason = 'Automatic booking quote'
  where b.id = p_id and (p_previous.id is null or
    (b.payment_total_reason = 'Automatic booking quote' and b.total_amount_myr = (p_previous.quote->>'total')::numeric));
end;
$$;

alter function public.submit_guest_booking(uuid, jsonb, text, text) set schema booking_private;
revoke all on function booking_private.submit_guest_booking(uuid, jsonb, text, text) from public, service_role;
create function public.submit_guest_booking(p_key uuid, p_data jsonb, p_rate_key text, p_phone_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  n integer := jsonb_array_length(p_data->'vehicles');
  category public.parking_type := (p_data->>'type')::public.parking_type;
  starts timestamptz := (p_data->>'start')::timestamptz;
  ends timestamptz := (p_data->>'end')::timestamptz;
  quote jsonb;
  result jsonb;
  v_id uuid;
  existing boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_key::text, 1));
  select exists(select 1 from public.bookings b where b.submission_key = p_key) into existing;
  -- Replays must still work after price or availability changes.
  if existing then
    return booking_private.submit_guest_booking(p_key, p_data - 'reviewedQuote', p_rate_key, p_phone_key);
  end if;
  result := booking_private.submit_guest_booking(p_key, p_data - 'reviewedQuote', p_rate_key, p_phone_key);
  if result->>'status' <> 'ok' then return result; end if;
  perform pg_advisory_xact_lock(hashtextextended(category::text, 0));
  if not booking_private.customer_parking_available(category, starts, ends, n) then
    raise exception 'Parking is no longer available' using errcode = 'AV001';
  end if;
  quote := booking_private.booking_quote(category, starts, ends, n, jsonb_typeof(p_data->'departure') = 'object',
    jsonb_typeof(p_data->'return') = 'object', true);
  if p_data ? 'reviewedQuote' and p_data->'reviewedQuote' is distinct from quote then
    raise exception 'The booking quote changed' using errcode = 'PR002';
  end if;
  select id into v_id from public.bookings where submission_key = p_key;
  perform booking_private.record_booking_quote(v_id, quote, null);
  return result;
end;
$$;

alter function public.admin_save_booking(uuid, timestamptz, jsonb) set schema booking_private;
revoke all on function booking_private.admin_save_booking(uuid, timestamptz, jsonb) from public, authenticated, service_role;
create function public.admin_save_booking(p_id uuid, p_version timestamptz, p_data jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  category public.parking_type := (p_data->>'type')::public.parking_type;
  starts timestamptz := (p_data->>'start')::timestamptz;
  ends timestamptz := (p_data->>'end')::timestamptz;
  n integer := jsonb_array_length(p_data->'vehicles');
  departure boolean := coalesce((p_data->'departure'->>'enabled')::boolean, false);
  v_returning boolean := coalesce((p_data->'return'->>'enabled')::boolean, false);
  old_booking public.bookings;
  prior public.booking_price_snapshots;
  quote jsonb;
  reprice boolean;
  v_id uuid;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_id is not null then
    select * into old_booking from public.bookings where id = p_id for update;
    select * into prior from public.booking_price_snapshots where booking_id = p_id order by revision desc limit 1;
  end if;
  if p_id is null then
    perform pg_advisory_xact_lock(hashtextextended(category::text, 0));
    if not booking_private.parking_available(category, starts, ends, n) then
      raise exception 'Parking capacity is insufficient' using errcode = 'AV001';
    end if;
  end if;
  v_id := booking_private.admin_save_booking(p_id, p_version, p_data);
  if prior.id is not null then
    select count(*) filter (where j.job_type = 'departure') > 0, count(*) filter (where j.job_type = 'return') > 0
      into departure, v_returning from public.shuttle_jobs j where j.booking_id = v_id and j.status <> 'cancelled';
  end if;
  reprice := p_id is null or (prior.id is not null and (
    old_booking.parking_type is distinct from category or old_booking.parking_start_at is distinct from starts
    or old_booking.parking_end_at is distinct from ends or (prior.quote->>'spaces')::integer <> n
    or (prior.quote->>'departure' is not null) <> departure or (prior.quote->>'returning' is not null) <> v_returning
  ));
  if reprice then
    quote := booking_private.booking_quote(category, starts, ends, n, departure, v_returning, true);
    if p_data ? 'reviewedQuote' and p_data->'reviewedQuote' is distinct from quote then
      raise exception 'The booking quote changed' using errcode = 'PR002';
    end if;
  end if;
  if quote is not null then perform booking_private.record_booking_quote(v_id, quote, prior); end if;
  return v_id;
end;
$$;

create or replace function booking_private.financial_state(p_due numeric, p_received numeric, p_refunded numeric)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_received = p_refunded and p_refunded > 0 then 'refunded'
    when p_received > 0 and p_due is not null and p_received - p_refunded >= p_due then 'paid'
    when p_received > p_refunded then 'partially_paid'
    else 'pending' end;
$$;

revoke all on function booking_private.booking_quote(public.parking_type, timestamptz, timestamptz, integer, boolean, boolean, boolean),
  booking_private.customer_parking_available(public.parking_type, timestamptz, timestamptz, integer),
  booking_private.record_booking_quote(uuid, jsonb, public.booking_price_snapshots) from public, anon, authenticated, service_role;
revoke all on function public.admin_save_booking_rates(text, text, text, text),
  public.admin_save_long_stay_discount(uuid, integer, integer, text, boolean, boolean),
  public.submit_guest_booking(uuid, jsonb, text, text), public.admin_save_booking(uuid, timestamptz, jsonb),
  public.booking_calendar(date, public.parking_type),
  public.preview_booking_quote(public.parking_type, timestamptz, timestamptz, integer, boolean, boolean, boolean, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_save_booking_rates(text, text, text, text),
  public.admin_save_long_stay_discount(uuid, integer, integer, text, boolean, boolean),
  public.admin_save_booking(uuid, timestamptz, jsonb) to authenticated;
grant execute on function public.submit_guest_booking(uuid, jsonb, text, text) to service_role;
grant execute on function public.booking_calendar(date, public.parking_type),
  public.preview_booking_quote(public.parking_type, timestamptz, timestamptz, integer, boolean, boolean, boolean, boolean)
  to anon, authenticated, service_role;
