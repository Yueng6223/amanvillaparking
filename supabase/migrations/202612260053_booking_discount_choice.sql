begin;
set local lock_timeout = '5s';

-- An alternative can share the same minimum stay as an automatic tier.
-- Existing tiers and all public quotes retain their automatic behaviour.
alter table public.long_stay_discounts add column manual_only boolean not null default false;
drop index public.long_stay_discount_all_time_threshold_idx;
create unique index long_stay_discount_all_time_threshold_idx on public.long_stay_discounts (min_days)
  where active and not manual_only and validity_type='all_time';
alter table public.long_stay_discounts drop constraint scheduled_discount_no_overlap,
  add constraint scheduled_discount_no_overlap exclude using gist (
    min_days with =, daterange(start_date, end_date, '[]') with &&
  ) where (active and not manual_only and validity_type='date_range');

drop function public.admin_save_long_stay_discount(uuid,integer,integer,text,boolean,boolean,text,date,date,text,text);
create function public.admin_save_long_stay_discount(
  p_id uuid, p_min integer, p_max integer, p_percentage text, p_active boolean, p_delete boolean,
  p_validity text default 'all_time', p_start date default null, p_end date default null, p_command text default 'save',
  p_mode text default 'percentage', p_manual_only boolean default null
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
    tier.discount_mode := p_mode;
    tier.manual_only := coalesce(p_manual_only, tier.manual_only, false);
    tier.percentage := case when p_mode='free_every_10' then 0 else booking_private.parse_myr(p_percentage, true) end;
    tier.active := p_active;
    tier.validity_type := p_validity;
    tier.start_date := p_start;
    tier.end_date := p_end;
  else
    raise exception 'Invalid discount action' using errcode = 'PR004';
  end if;
  if tier.min_days is null or tier.min_days < 1 or tier.max_days < tier.min_days
    or tier.discount_mode is null or tier.discount_mode not in ('percentage','free_every_10')
    or (tier.discount_mode='free_every_10' and tier.min_days<>10)
    or tier.percentage is null or tier.percentage > 100 or tier.active is null
    or tier.validity_type is null or tier.validity_type not in ('all_time', 'date_range')
    or (tier.validity_type = 'all_time' and (tier.start_date is not null or tier.end_date is not null))
    or (tier.validity_type = 'date_range' and (tier.start_date is null or tier.end_date is null
      or tier.start_date > tier.end_date or not isfinite(tier.start_date) or not isfinite(tier.end_date))) then
    raise exception 'Invalid discount tier' using errcode = 'PR004';
  end if;
  if tier.active and not tier.manual_only and exists (select 1 from public.long_stay_discounts d
    where d.id is distinct from p_id and d.active and not d.manual_only and d.min_days = tier.min_days and d.validity_type = tier.validity_type
      and (d.validity_type = 'all_time' or daterange(d.start_date, d.end_date, '[]') && daterange(tier.start_date, tier.end_date, '[]'))) then
    raise exception 'An enabled % day tier already covers this validity', tier.min_days using errcode = 'PR007';
  end if;
  if p_id is null then
    insert into public.long_stay_discounts (min_days, max_days, percentage, discount_mode, manual_only, active, validity_type, start_date, end_date)
      values (tier.min_days, tier.max_days, tier.percentage, tier.discount_mode, tier.manual_only, tier.active, tier.validity_type, tier.start_date, tier.end_date);
  else
    update public.long_stay_discounts set min_days = tier.min_days, max_days = tier.max_days, percentage = tier.percentage,
      discount_mode = tier.discount_mode, manual_only = tier.manual_only, active = tier.active, validity_type = tier.validity_type, start_date = tier.start_date, end_date = tier.end_date
      where id = p_id;
  end if;
end;
$$;

revoke all on function public.admin_save_long_stay_discount(uuid,integer,integer,text,boolean,boolean,text,date,date,text,text,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_save_long_stay_discount(uuid,integer,integer,text,boolean,boolean,text,date,date,text,text,boolean)
  to authenticated;

-- Period indexes start at zero. Count milestones within each rate segment
-- without restarting the 10-day cycle when a rate or validity window changes.
-- Preserve existing percentage quotes byte-for-byte for pending comparisons.
create function booking_private.discounted_quote(
  p_type public.parking_type, p_start timestamptz, p_end timestamptz, p_spaces integer,
  p_departure boolean, p_return boolean, p_lock boolean, p_choice text, p_basis jsonb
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
  daily := coalesce((p_basis->>'daily')::numeric, case p_type when 'covered' then rates.covered else rates.uncovered end);
  standard := daily * days * p_spaces;
  first_date := (p_start at time zone 'Asia/Kuala_Lumpur')::date;
  last_date := ((p_start + (days - 1) * interval '24 hours') at time zone 'Asia/Kuala_Lumpur')::date;
  with eligible_rates as materialized (
    -- For a discount-only edit, keep the saved rates even if pricing settings changed.
    select r.id,r.name,r.start_date,r.end_date,r.daily_rate,r.start_date as first_day,r.end_date as last_day
      from public.scheduled_parking_rates r where p_basis is null and r.is_active and r.parking_type = p_type
      and daterange(r.start_date, r.end_date, '[]') && daterange(first_date, last_date, '[]')
    union all
    select (g->>'promotionId')::uuid,g->>'promotion',(g->>'promotionStart')::date,(g->>'promotionEnd')::date,
      (g->>'rate')::numeric,(g->>'firstDate')::date,(g->>'lastDate')::date
      from jsonb_array_elements(p_basis->'parkingGroups') g
  ), eligible_discounts as materialized (
    select d.* from public.long_stay_discounts d where d.active
      and ((p_choice = 'auto' and not d.manual_only) or d.id::text = p_choice)
      and days >= d.min_days
      and (d.max_days is null or days <= d.max_days)
      and (d.validity_type = 'all_time' or daterange(d.start_date, d.end_date, '[]') && daterange(first_date, last_date, '[]'))
  ), change_dates as (
    select first_day as day from eligible_rates
    union select last_day + 1 from eligible_rates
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
      coalesce(r.daily_rate, daily) as rate, d.id as discount_id, d.discount_mode, d.min_days, d.max_days,
      d.start_date as discount_start, d.end_date as discount_end, coalesce(d.percentage, 0.00) as percentage
    from segments
    cross join lateral (select p_start + i * interval '24 hours' as starts_at) t
    cross join lateral (select (t.starts_at at time zone 'Asia/Kuala_Lumpur')::date as local_date) local
    left join eligible_rates r on local.local_date between r.first_day and r.last_day
    left join lateral (
      select d.* from eligible_discounts d where d.validity_type = 'all_time' or local.local_date between d.start_date and d.end_date
      order by d.min_days desc, (d.validity_type = 'date_range') desc limit 1
    ) d on true
    where next_i is not null
  ), runs as (
    -- Matching adjacent segments share the same run. A gap makes the run advance.
    select *, i + period_count - sum(period_count) over (partition by promotion_id, promotion, rate, discount_id order by i) as run
    from periods
  ), grouped as (
    select min(i) as first_period, min(starts_at) as starts_at, min(local_date) as first_date, max(through_date) as last_date,
      sum(period_count) as days, promotion_id, promotion, promotion_start, promotion_end, rate, discount_id, min_days, max_days,
      discount_start, discount_end, percentage, sum(period_count) * p_spaces * rate as subtotal,
      case when discount_mode='free_every_10' then max(i+period_count)/10 - min(i)/10 end as free_days,
      case when discount_mode='free_every_10' then (max(i+period_count)/10 - min(i)/10) * p_spaces::numeric * rate
           else round(sum(period_count) * p_spaces * rate * percentage / 100, 2) end as discount
    from runs
    group by run, promotion_id, promotion, promotion_start, promotion_end, rate, discount_id, min_days, max_days,
      discount_start, discount_end, percentage, discount_mode
  )
  select jsonb_agg(jsonb_build_object('startsAt', to_char(starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'firstDate', g.first_date, 'lastDate', g.last_date, 'days', g.days,
      'promotionId', promotion_id, 'promotion', promotion, 'promotionStart', promotion_start, 'promotionEnd', promotion_end,
      'rate', rate::text, 'subtotal', subtotal::text, 'discountId', discount_id, 'minDays', min_days, 'maxDays', max_days,
      'discountStart', discount_start, 'discountEnd', discount_end, 'percentage', percentage::text,
      'discount', g.discount::text, 'charge', (subtotal - g.discount)::text)
      || case when free_days is null then '{}'::jsonb else jsonb_build_object('freeDays',free_days) end
      order by first_period),
    sum(subtotal), sum(g.discount),
    coalesce(jsonb_agg(distinct promotion_id order by promotion_id) filter (where promotion_id is not null), '[]'),
    coalesce(jsonb_agg(distinct discount_id order by discount_id) filter (where discount_id is not null), '[]')
  into groups, parking, discount, promotions, discounts from grouped g;
  if p_choice not in ('auto','none') and (jsonb_array_length(discounts) <> 1 or discount <= 0) then
    raise exception 'Discount is unavailable or does not apply to this stay' using errcode='BD001';
  end if;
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


-- Keep the public booking path and signature unchanged. A client cannot
-- supply a discount ID or a saved price through a guest quote.
create or replace function booking_private.booking_quote(
  p_type public.parking_type, p_start timestamptz, p_end timestamptz, p_spaces integer,
  p_departure boolean, p_return boolean, p_lock boolean
)
returns jsonb language sql set search_path = '' as $$
  select booking_private.discounted_quote(p_type,p_start,p_end,p_spaces,p_departure,p_return,p_lock,'auto',null);
$$;

-- Replace only parking fields. Never use a client-provided rate, amount or shuttle price.
-- Persist the selection in the audited quote revision, including an explicit opt-out.
create function booking_private.with_parking_discount(
  p_quote jsonb, p_choice text, p_start timestamptz, p_end timestamptz, p_lock boolean
)
returns jsonb language plpgsql set search_path = '' as $$
declare
  parking jsonb;
  total numeric;
begin
  if p_quote is null or p_quote->>'pricingVersion' is distinct from '2'
     or jsonb_typeof(p_quote->'parkingGroups') is distinct from 'array'
     or jsonb_array_length(p_quote->'parkingGroups') = 0 then
    raise exception 'A detailed parking quote is needed' using errcode='BD002';
  end if;
  parking := booking_private.discounted_quote((p_quote->>'type')::public.parking_type,
    p_start,p_end,(p_quote->>'spaces')::integer,false,false,p_lock,p_choice,p_quote);
  if (parking->>'parking')::numeric is distinct from (p_quote->>'parking')::numeric
    or (parking->>'days')::integer is distinct from (p_quote->>'days')::integer then
    raise exception 'Parking rate breakdown changed' using errcode='BD002';
  end if;
  total := (parking->>'parkingCharge')::numeric + coalesce((p_quote->>'departure')::numeric,0)
    + coalesce((p_quote->>'returning')::numeric,0);
  if total >= 10000000000 then raise exception 'Booking total too large' using errcode='PR004'; end if;
  return (p_quote - 'discountChoice') || (parking - array['departure','returning'])
    || jsonb_build_object('total',total::text)
    || case when p_choice='auto' then '{}'::jsonb else jsonb_build_object('discountChoice',p_choice) end;
end;
$$;

alter function booking_private.admin_vehicle_revision(uuid,jsonb,boolean) rename to revision_before_discount_choice;
create function booking_private.admin_vehicle_revision(p_id uuid,p_data jsonb,p_lock boolean)
returns jsonb language plpgsql set search_path = '' as $$
declare
  saved jsonb;
  revised jsonb;
  previous_choice text;
  choice text;
  b public.bookings;
begin
  revised := booking_private.revision_before_discount_choice(p_id,p_data,p_lock);
  if p_id is null then return revised; end if;
  select quote into saved from public.booking_price_snapshots where booking_id=p_id order by revision desc limit 1;
  previous_choice := coalesce(saved->>'discountChoice','auto');
  choice := coalesce(p_data->>'discountChoice',previous_choice);
  if choice = previous_choice and (revised is null or choice='auto') then return revised; end if;
  select * into strict b from public.bookings where id=p_id;
  if b.status not in ('draft','pending_confirmation','confirmed') or
     (b.legacy_booking_id is not null and (b.status <> 'confirmed' or exists (
       select 1 from public.shuttle_jobs where booking_id=p_id and legacy_review_state in ('historical','unverified')
     ))) then
    raise exception 'Protected booking' using errcode='BD002';
  end if;
  if choice <> previous_choice and b.total_amount_myr is not null and
    (b.payment_total_reason is distinct from 'Automatic booking quote'
      or b.total_amount_myr is distinct from (saved->>'total')::numeric) then
    raise exception 'Manually adjusted total' using errcode='BD003';
  end if;
  if p_lock and choice <> previous_choice and p_data->'discountApproved' is distinct from 'true'::jsonb then
    raise exception 'Approve the revised quote' using errcode='PR002';
  end if;
  return booking_private.with_parking_discount(coalesce(revised,saved),choice,
    (p_data->>'start')::timestamptz,(p_data->>'end')::timestamptz,p_lock);
end;
$$;

-- Confirmation rebuilds the quote from current parking and shuttle data.
-- Carry an explicit selection through both the preview and the locked confirmation.
alter function booking_private.confirmation_with_vehicle_counts(uuid,jsonb) rename to confirmation_before_discount_choice;
create function booking_private.confirmation_with_vehicle_counts(p_booking uuid,p_counts jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  saved jsonb;
  revised jsonb;
  b public.bookings;
begin
  revised := booking_private.confirmation_before_discount_choice(p_booking,p_counts);
  select quote into saved from public.booking_price_snapshots where booking_id=p_booking order by revision desc limit 1;
  if saved->>'discountChoice' is null then return revised; end if;
  select * into strict b from public.bookings where id=p_booking;
  revised := booking_private.with_parking_discount(coalesce(revised,saved),saved->>'discountChoice',
    b.parking_start_at,b.parking_end_at,false);
  return case when revised is distinct from saved or revised ? 'capacityReview' then revised else null end;
end;
$$;

revoke all on function
  booking_private.discounted_quote(public.parking_type,timestamptz,timestamptz,integer,boolean,boolean,boolean,text,jsonb),
  booking_private.with_parking_discount(jsonb,text,timestamptz,timestamptz,boolean),
  booking_private.admin_vehicle_revision(uuid,jsonb,boolean),
  booking_private.confirmation_with_vehicle_counts(uuid,jsonb)
from public,anon,authenticated,service_role;
commit;
