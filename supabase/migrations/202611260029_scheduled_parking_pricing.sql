-- Existing all-time tiers cannot be merged safely without an administrator choosing which stays enabled.
do $$
begin
  if exists (select 1 from public.long_stay_discounts where active group by min_days having count(*) > 1) then
    raise exception 'Resolve duplicate enabled long-stay minimum-day tiers before applying migration 029';
  end if;
end;
$$;

create table public.scheduled_parking_rates (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 100),
  parking_type public.parking_type not null,
  daily_rate numeric(12,2) not null check (daily_rate >= 0 and daily_rate <> 'NaN'::numeric),
  start_date date not null,
  end_date date not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint scheduled_parking_rate_dates check (isfinite(start_date) and isfinite(end_date) and start_date <= end_date),
  constraint scheduled_parking_rate_no_overlap exclude using gist (
    parking_type with =, daterange(start_date, end_date, '[]') with &&
  ) where (is_active)
);
create index scheduled_parking_rate_dates_idx on public.scheduled_parking_rates (start_date, parking_type);
alter table public.scheduled_parking_rates enable row level security;
revoke all on public.scheduled_parking_rates from public, anon, authenticated, service_role;
grant select on public.scheduled_parking_rates to authenticated;
create policy "admins read scheduled parking rates" on public.scheduled_parking_rates
  for select to authenticated using (public.is_admin());
create trigger scheduled_parking_rates_updated_at before update on public.scheduled_parking_rates
  for each row execute function public.set_updated_at();
create trigger scheduled_parking_rates_audit after insert or update on public.scheduled_parking_rates
  for each row execute function booking_private.audit_booking_change();

alter table public.long_stay_discounts
  add column validity_type text not null default 'all_time',
  add column start_date date,
  add column end_date date,
  add constraint long_stay_discount_validity check (
    (validity_type = 'all_time' and start_date is null and end_date is null)
    or (validity_type = 'date_range' and start_date is not null and end_date is not null
      and isfinite(start_date) and isfinite(end_date) and start_date <= end_date)
  ),
  add constraint scheduled_discount_no_overlap exclude using gist (
    min_days with =, daterange(start_date, end_date, '[]') with &&
  ) where (active and validity_type = 'date_range');
create unique index long_stay_discount_all_time_threshold_idx on public.long_stay_discounts (min_days)
  where active and validity_type = 'all_time';
create index booking_price_snapshots_discount_ids_idx on public.booking_price_snapshots using gin ((quote->'discountIds'));

create function public.admin_save_scheduled_parking_rate(
  p_id uuid, p_name text, p_type public.parking_type, p_rate text, p_start date, p_end date,
  p_active boolean, p_acknowledged boolean, p_command text default 'save'
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  promotion public.scheduled_parking_rates;
  standard_rate numeric;
  conflict_name text;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('booking-pricing', 0));
  if p_id is not null then
    select * into promotion from public.scheduled_parking_rates where id = p_id;
    if not found then raise exception 'Scheduled rate not found' using errcode = 'PR004'; end if;
  end if;
  if p_command in ('enable', 'disable') and p_id is not null then
    promotion.is_active := p_command = 'enable';
  elsif p_command = 'save' then
    promotion.name := btrim(p_name);
    promotion.parking_type := p_type;
    promotion.daily_rate := booking_private.parse_myr(p_rate, true);
    promotion.start_date := p_start;
    promotion.end_date := p_end;
    promotion.is_active := p_active;
  else
    raise exception 'Invalid scheduled rate action' using errcode = 'PR004';
  end if;
  if promotion.name is null or char_length(promotion.name) not between 1 and 100
    or promotion.parking_type is null or promotion.is_active is null
    or promotion.start_date is null or promotion.end_date is null or promotion.start_date > promotion.end_date
    or not isfinite(promotion.start_date) or not isfinite(promotion.end_date) then
    raise exception 'Enter a name, parking type, and valid inclusive dates' using errcode = 'PR004';
  end if;
  if p_command <> 'disable' then
    select case promotion.parking_type when 'covered' then covered else uncovered end into standard_rate
      from public.booking_rates where id = 1;
    if not found then raise exception 'Set the standard rates first' using errcode = 'PR001'; end if;
    if promotion.daily_rate > standard_rate and p_acknowledged is not true then
      raise exception 'Confirm that the scheduled rate is higher than the standard rate' using errcode = 'PR008';
    end if;
  end if;
  if promotion.is_active then
    select r.name into conflict_name from public.scheduled_parking_rates r
    where r.id is distinct from p_id and r.is_active and r.parking_type = promotion.parking_type
      and daterange(r.start_date, r.end_date, '[]') && daterange(promotion.start_date, promotion.end_date, '[]')
    order by r.start_date limit 1;
    if found then raise exception 'Overlaps with %', conflict_name using errcode = 'PR007'; end if;
  end if;
  if p_id is null then
    insert into public.scheduled_parking_rates (name, parking_type, daily_rate, start_date, end_date, is_active)
      values (promotion.name, promotion.parking_type, promotion.daily_rate, promotion.start_date, promotion.end_date, promotion.is_active);
  else
    update public.scheduled_parking_rates set name = promotion.name, parking_type = promotion.parking_type,
      daily_rate = promotion.daily_rate, start_date = promotion.start_date, end_date = promotion.end_date,
      is_active = promotion.is_active where id = p_id;
  end if;
end;
$$;

drop function public.admin_save_long_stay_discount(uuid, integer, integer, text, boolean, boolean);
create function public.admin_save_long_stay_discount(
  p_id uuid, p_min integer, p_max integer, p_percentage text, p_active boolean, p_delete boolean,
  p_validity text default 'all_time', p_start date default null, p_end date default null, p_command text default 'save'
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  tier public.long_stay_discounts;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('booking-pricing', 0));
  if p_delete then
    if exists (select 1 from public.booking_price_snapshots
      where quote->>'discountId' = p_id::text or (quote->'discountIds') ? p_id::text) then
      raise exception 'Disable a discount that was used on a booking' using errcode = 'PR003';
    end if;
    delete from public.long_stay_discounts where id = p_id;
    return;
  end if;
  if p_id is not null then
    select * into tier from public.long_stay_discounts where id = p_id;
    if not found then raise exception 'Discount not found' using errcode = 'PR004'; end if;
  end if;
  if p_command in ('enable', 'disable') and p_id is not null then
    tier.active := p_command = 'enable';
  elsif p_command = 'save' then
    tier.min_days := p_min;
    tier.max_days := p_max;
    tier.percentage := booking_private.parse_myr(p_percentage, true);
    tier.active := p_active;
    tier.validity_type := p_validity;
    tier.start_date := p_start;
    tier.end_date := p_end;
  else
    raise exception 'Invalid discount action' using errcode = 'PR004';
  end if;
  if tier.min_days is null or tier.min_days < 1 or tier.max_days < tier.min_days
    or tier.percentage is null or tier.percentage > 100 or tier.active is null
    or tier.validity_type is null or tier.validity_type not in ('all_time', 'date_range')
    or (tier.validity_type = 'all_time' and (tier.start_date is not null or tier.end_date is not null))
    or (tier.validity_type = 'date_range' and (tier.start_date is null or tier.end_date is null
      or tier.start_date > tier.end_date or not isfinite(tier.start_date) or not isfinite(tier.end_date))) then
    raise exception 'Invalid discount tier' using errcode = 'PR004';
  end if;
  if tier.active and exists (select 1 from public.long_stay_discounts d
    where d.id is distinct from p_id and d.active and d.min_days = tier.min_days and d.validity_type = tier.validity_type
      and (d.validity_type = 'all_time' or daterange(d.start_date, d.end_date, '[]') && daterange(tier.start_date, tier.end_date, '[]'))) then
    raise exception 'An enabled % day tier already covers this validity', tier.min_days using errcode = 'PR007';
  end if;
  if p_id is null then
    insert into public.long_stay_discounts (min_days, max_days, percentage, active, validity_type, start_date, end_date)
      values (tier.min_days, tier.max_days, tier.percentage, tier.active, tier.validity_type, tier.start_date, tier.end_date);
  else
    update public.long_stay_discounts set min_days = tier.min_days, max_days = tier.max_days, percentage = tier.percentage,
      active = tier.active, validity_type = tier.validity_type, start_date = tier.start_date, end_date = tier.end_date
      where id = p_id;
  end if;
end;
$$;

revoke all on function public.admin_save_scheduled_parking_rate(uuid,text,public.parking_type,text,date,date,boolean,boolean,text),
  public.admin_save_long_stay_discount(uuid,integer,integer,text,boolean,boolean,text,date,date,text)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_save_scheduled_parking_rate(uuid,text,public.parking_type,text,date,date,boolean,boolean,text),
  public.admin_save_long_stay_discount(uuid,integer,integer,text,boolean,boolean,text,date,date,text) to authenticated;

create or replace function booking_private.booking_quote(
  p_type public.parking_type, p_start timestamptz, p_end timestamptz, p_spaces integer,
  p_departure boolean, p_return boolean, p_lock boolean
)
returns jsonb language plpgsql set search_path = '' as $$
declare
  rates public.booking_rates;
  days integer;
  daily numeric;
  standard numeric;
  parking numeric;
  discount numeric;
  departure numeric;
  return_charge numeric;
  total numeric;
  groups jsonb;
  single_discount jsonb;
  promotions jsonb;
  discounts jsonb;
  first_date date;
  last_date date;
begin
  if p_type is null or p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end)
    or p_end <= p_start or coalesce(p_spaces, 0) not between 1 and 100 then
    raise exception 'Invalid quote dates or vehicles' using errcode = '22023';
  end if;
  days := ceil(extract(epoch from (p_end - p_start)) / 86400)::integer;
  if p_lock then perform pg_advisory_xact_lock_shared(hashtextextended('booking-pricing', 0)); end if;
  select * into rates from public.booking_rates where id = 1;
  if not found then raise exception 'Configure booking rates first' using errcode = 'PR001'; end if;
  daily := case p_type when 'covered' then rates.covered else rates.uncovered end;
  standard := daily * days * p_spaces;
  first_date := (p_start at time zone 'Asia/Kuala_Lumpur')::date;
  last_date := ((p_start + (days - 1) * interval '24 hours') at time zone 'Asia/Kuala_Lumpur')::date;
  with eligible_rates as materialized (
    select r.* from public.scheduled_parking_rates r where r.is_active and r.parking_type = p_type
      and daterange(r.start_date, r.end_date, '[]') && daterange(first_date, last_date, '[]')
  ), eligible_discounts as materialized (
    select d.* from public.long_stay_discounts d where d.active and days >= d.min_days
      and (d.max_days is null or days <= d.max_days)
      and (d.validity_type = 'all_time' or daterange(d.start_date, d.end_date, '[]') && daterange(first_date, last_date, '[]'))
  ), change_dates as (
    select start_date as day from eligible_rates
    union select end_date + 1 from eligible_rates
    union select start_date from eligible_discounts where validity_type = 'date_range'
    union select end_date + 1 from eligible_discounts where validity_type = 'date_range'
  ), boundaries as (
    -- Each boundary is the first 24-hour period that starts on or after a rule change.
    select 0 as i union select days
    union select ceil(extract(epoch from ((day::timestamp at time zone 'Asia/Kuala_Lumpur') - p_start)) / 86400)::integer
      from change_dates where day > first_date and day <= last_date
  ), segments as (
    select i, lead(i) over (order by i) as next_i from boundaries
  ), periods as (
    select i, next_i - i as period_count, starts_at, local_date,
      ((p_start + (next_i - 1) * interval '24 hours') at time zone 'Asia/Kuala_Lumpur')::date as through_date,
      r.id as promotion_id, r.name as promotion,
      r.start_date as promotion_start, r.end_date as promotion_end,
      coalesce(r.daily_rate, daily) as rate, d.id as discount_id, d.min_days, d.max_days,
      d.start_date as discount_start, d.end_date as discount_end, coalesce(d.percentage, 0.00) as percentage
    from segments
    cross join lateral (select p_start + i * interval '24 hours' as starts_at) t
    cross join lateral (select (t.starts_at at time zone 'Asia/Kuala_Lumpur')::date as local_date) local
    left join eligible_rates r on local.local_date between r.start_date and r.end_date
    left join lateral (
      select d.* from eligible_discounts d where d.validity_type = 'all_time' or local.local_date between d.start_date and d.end_date
      order by d.min_days desc, (d.validity_type = 'date_range') desc limit 1
    ) d on true
    where next_i is not null
  ), runs as (
    -- Matching adjacent segments share the same run. A gap makes the run advance.
    select *, i + period_count - sum(period_count) over (partition by promotion_id, discount_id order by i) as run
    from periods
  ), grouped as (
    select min(i) as first_period, min(starts_at) as starts_at, min(local_date) as first_date, max(through_date) as last_date,
      sum(period_count) as days, promotion_id, promotion, promotion_start, promotion_end, rate, discount_id, min_days, max_days,
      discount_start, discount_end, percentage, sum(period_count) * p_spaces * rate as subtotal,
      round(sum(period_count) * p_spaces * rate * percentage / 100, 2) as discount
    from runs
    group by run, promotion_id, promotion, promotion_start, promotion_end, rate, discount_id, min_days, max_days,
      discount_start, discount_end, percentage
  )
  select jsonb_agg(jsonb_build_object('startsAt', to_char(starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'firstDate', g.first_date, 'lastDate', g.last_date, 'days', g.days,
      'promotionId', promotion_id, 'promotion', promotion, 'promotionStart', promotion_start, 'promotionEnd', promotion_end,
      'rate', rate::text, 'subtotal', subtotal::text, 'discountId', discount_id, 'minDays', min_days, 'maxDays', max_days,
      'discountStart', discount_start, 'discountEnd', discount_end, 'percentage', percentage::text,
      'discount', g.discount::text, 'charge', (subtotal - g.discount)::text) order by first_period),
    sum(subtotal), sum(g.discount),
    coalesce(jsonb_agg(distinct promotion_id order by promotion_id) filter (where promotion_id is not null), '[]'),
    coalesce(jsonb_agg(distinct discount_id order by discount_id) filter (where discount_id is not null), '[]')
  into groups, parking, discount, promotions, discounts from grouped g;
  if jsonb_array_length(discounts) = 1 then
    select value into single_discount from jsonb_array_elements(groups)
    where value->>'discountId' = discounts->>0 limit 1;
  end if;
  departure := case when p_departure then rates.departure else 0 end;
  return_charge := case when p_return then rates.return_shuttle else 0 end;
  total := parking - discount + departure + return_charge;
  if total >= 10000000000 then raise exception 'Booking total exceeds supported amount' using errcode = 'PR004'; end if;
  return jsonb_build_object('currency', 'MYR', 'billingMethod', 'rounded_24_hour', 'pricingVersion', 2,
    'parkingStart', to_char(p_start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'parkingEnd', to_char(p_end at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'type', p_type, 'days', days, 'spaces', p_spaces, 'daily', daily::text, 'parking', parking::text,
    'standardParking', standard::text, 'scheduledAdjustment', (parking - standard)::text,
    'parkingCharge', (parking - discount)::text, 'parkingSavings', (standard - parking + discount)::text,
    'parkingGroups', groups, 'promotionIds', promotions, 'discountIds', discounts,
    'discountId', single_discount->>'discountId', 'minDays', single_discount->'minDays',
    'maxDays', single_discount->'maxDays', 'percentage', coalesce(single_discount->>'percentage', '0.00'),
    'discount', discount::text, 'departure', case when p_departure then departure::text end,
    'returning', case when p_return then return_charge::text end, 'total', total::text);
end;
$$;

-- Preserve quoted shuttle fares and the existing vehicle revalidation. Compare only
-- parking here and keep both changes together in the existing approval workflow.
alter function booking_private.vehicle_confirmation_quote(uuid) rename to shuttle_confirmation_quote;
create function booking_private.vehicle_confirmation_quote(p_booking uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  saved jsonb;
  parking_quote jsonb;
  shuttle_quote jsonb := booking_private.shuttle_confirmation_quote(p_booking);
  revised jsonb;
  booking public.bookings;
  total numeric;
begin
  select s.quote into saved from public.booking_price_snapshots s
    where s.booking_id = p_booking order by s.revision desc limit 1;
  if saved is null then return shuttle_quote; end if;
  select * into booking from public.bookings where id = p_booking;
  if booking.status not in ('draft', 'pending_confirmation') then return shuttle_quote; end if;
  parking_quote := booking_private.booking_quote(booking.parking_type, booking.parking_start_at,
    booking.parking_end_at, (saved->>'spaces')::integer, false, false, false) - array['departure', 'returning', 'total'];
  if (saved->'pricingVersion' = parking_quote->'pricingVersion' and saved - array[
      'departure', 'returning', 'total', 'departureRouteId', 'returnRouteId', 'departureShuttle', 'returnShuttle'] = parking_quote)
    or (saved->'pricingVersion' is null
      and (saved->>'parking')::numeric = (parking_quote->>'parking')::numeric
      and (saved->>'discount')::numeric = (parking_quote->>'discount')::numeric) then
    return shuttle_quote;
  end if;
  revised := coalesce(shuttle_quote, saved);
  total := (revised->>'total')::numeric - (saved->>'parking')::numeric + (saved->>'discount')::numeric
    + (parking_quote->>'parkingCharge')::numeric;
  if total >= 10000000000 then raise exception 'Booking total exceeds supported amount' using errcode = 'PR004'; end if;
  return revised || parking_quote || jsonb_build_object('total', total::text);
end;
$$;
revoke all on function booking_private.vehicle_confirmation_quote(uuid) from public, anon, authenticated, service_role;

create or replace function booking_private.confirm_vehicle_booking(p_id uuid, p_version timestamptz, p_approved jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  booking public.bookings;
  prior public.booking_price_snapshots;
  revised jsonb;
begin
  perform booking_private.lock_vehicle_booking();
  select * into booking from public.bookings where id = p_id for update;
  if not found then raise exception 'Booking not found' using errcode = 'AV003'; end if;
  if booking.updated_at is distinct from p_version then raise exception 'Booking changed' using errcode = 'AV005'; end if;
  if booking.status not in ('draft','pending_confirmation') then raise exception 'Booking cannot be confirmed' using errcode = 'AV004'; end if;
  perform 1 from public.shuttle_jobs where booking_id = p_id order by id for update;
  perform pg_advisory_xact_lock_shared(hashtextextended('booking-pricing', 0));
  revised := booking_private.vehicle_confirmation_quote(p_id);
  if revised is distinct from p_approved then
    raise exception 'Review the revised booking quote with the customer before confirming' using errcode = 'PR002';
  end if;
  perform public.confirm_booking(p_id);
  if revised is not null then
    select * into prior from public.booking_price_snapshots where booking_id = p_id order by revision desc limit 1;
    perform booking_private.record_booking_quote(p_id, revised, prior);
  end if;
end;
$$;
