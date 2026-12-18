begin;
set local lock_timeout = '5s';
alter table public.long_stay_discounts
  add column discount_mode text not null default 'percentage',
  add constraint valid_discount_mode check (discount_mode='percentage'
    or (discount_mode='free_every_10' and min_days=10 and percentage=0));

drop function public.admin_save_long_stay_discount(uuid,integer,integer,text,boolean,boolean,text,date,date,text);
create function public.admin_save_long_stay_discount(
  p_id uuid, p_min integer, p_max integer, p_percentage text, p_active boolean, p_delete boolean,
  p_validity text default 'all_time', p_start date default null, p_end date default null, p_command text default 'save',
  p_mode text default 'percentage'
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
  if tier.active and exists (select 1 from public.long_stay_discounts d
    where d.id is distinct from p_id and d.active and d.min_days = tier.min_days and d.validity_type = tier.validity_type
      and (d.validity_type = 'all_time' or daterange(d.start_date, d.end_date, '[]') && daterange(tier.start_date, tier.end_date, '[]'))) then
    raise exception 'An enabled % day tier already covers this validity', tier.min_days using errcode = 'PR007';
  end if;
  if p_id is null then
    insert into public.long_stay_discounts (min_days, max_days, percentage, discount_mode, active, validity_type, start_date, end_date)
      values (tier.min_days, tier.max_days, tier.percentage, tier.discount_mode, tier.active, tier.validity_type, tier.start_date, tier.end_date);
  else
    update public.long_stay_discounts set min_days = tier.min_days, max_days = tier.max_days, percentage = tier.percentage,
      discount_mode = tier.discount_mode, active = tier.active, validity_type = tier.validity_type, start_date = tier.start_date, end_date = tier.end_date
      where id = p_id;
  end if;
end;
$$;

revoke all on function public.admin_save_long_stay_discount(uuid,integer,integer,text,boolean,boolean,text,date,date,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_save_long_stay_discount(uuid,integer,integer,text,boolean,boolean,text,date,date,text,text)
  to authenticated;

-- Period indexes start at zero. Count milestones within each rate segment
-- without restarting the 10-day cycle when a rate or validity window changes.
-- Preserve existing percentage quotes byte-for-byte for pending comparisons.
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
      coalesce(r.daily_rate, daily) as rate, d.id as discount_id, d.discount_mode, d.min_days, d.max_days,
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
-- Historical imports keep their own rate schedule when an admin explicitly selects a discount.
create or replace function booking_private.legacy_history_parking(
  p_kind public.parking_type, p_start timestamptz, p_end timestamptz, p_bays integer, p_discount uuid
)
returns jsonb language sql stable set search_path = '' as $$
  with duration as (
    select ceil(extract(epoch from (p_end - p_start)) / 86400)::integer as days,
      (case p_kind when 'covered' then 10.00 else 8.00 end) as standard
  ), daily as (
    select (p_start + i * interval '24 hours') at time zone 'Asia/Kuala_Lumpur' as starts,
      i, d.days, d.standard
    from duration d cross join lateral generate_series(0, d.days - 1) i
  ), priced as (
    select a.*,
      case when starts::date between date '2026-10-01' and date '2026-10-31'
        then case p_kind when 'covered' then 8.00 else 5.00 end
        when starts::date between date '2026-12-01' and date '2026-12-31'
        then case p_kind when 'covered' then 10.00 else 7.00 end else standard end as rate,
      case when starts::date between date '2026-10-01' and date '2026-10-31' then 'October 2026 opening promotion'
        when starts::date between date '2026-12-01' and date '2026-12-31' then 'December 2026 promotion' end as promotion,
      d.id as discount_id, d.discount_mode, d.min_days, d.max_days, d.start_date, d.end_date, coalesce(d.percentage, 0) as percentage
    from daily a left join public.long_stay_discounts d on d.id = p_discount
      and d.active and a.days >= d.min_days and (d.max_days is null or a.days <= d.max_days)
      and (d.validity_type = 'all_time' or a.starts::date between d.start_date and d.end_date)
  ), runs as (
    select *, starts::date - (row_number() over (partition by promotion, discount_id order by starts))::integer as run
    from priced
  ), groups as (
    select min(starts) as starts, max(starts) as last, count(*)::integer as days, rate, promotion, discount_id,
      min_days, max_days, start_date, end_date, percentage, count(*) * rate * p_bays as subtotal,
      case when discount_mode='free_every_10' then count(*) filter (where (i+1)%10=0) end as free_days,
      case when discount_mode='free_every_10' then count(*) filter (where (i+1)%10=0) * rate * p_bays
           else round(count(*) * rate * p_bays * percentage / 100, 2) end as discount
    from runs group by run, rate, promotion, discount_id, min_days, max_days, start_date, end_date, percentage, discount_mode
  ), matched_groups as (
    select g.*, r.id as promotion_id, r.start_date as promotion_start, r.end_date as promotion_end
    from groups g left join lateral (
      select id, start_date, end_date from public.scheduled_parking_rates
      where is_active and parking_type = p_kind and daily_rate = g.rate
        and start_date = date_trunc('month', g.starts)::date
        and end_date = (date_trunc('month', g.starts) + interval '1 month' - interval '1 day')::date
      limit 1
    ) r on g.promotion is not null
  ), totals as (
    select sum(subtotal) as parking, sum(discount) as discount, bool_or(discount_id is not null) as used_discount,
      coalesce(jsonb_agg(distinct promotion_id) filter (where promotion_id is not null), '[]'::jsonb) as promotions,
      coalesce(jsonb_agg(distinct discount_id) filter (where discount_id is not null), '[]'::jsonb) as discounts,
      jsonb_agg(jsonb_build_object('startsAt', starts at time zone 'Asia/Kuala_Lumpur', 'firstDate', starts::date,
        'lastDate', last::date, 'days', days, 'rate', rate::text, 'promotion', promotion,
        'promotionId', promotion_id, 'promotionStart', promotion_start, 'promotionEnd', promotion_end, 'discountId', discount_id,
        'minDays', min_days, 'maxDays', max_days, 'discountStart', start_date, 'discountEnd', end_date,
        'percentage', percentage::text, 'subtotal', subtotal::text, 'discount', discount::text,
        'charge', (subtotal-discount)::text)
        || case when free_days is null then '{}'::jsonb else jsonb_build_object('freeDays',free_days) end
        order by starts) as groups
    from matched_groups
  )
  select jsonb_build_object('type',p_kind,'days',d.days,'spaces',p_bays,'currency','MYR','billingMethod','rounded_24_hour',
    'pricingVersion',2,'daily',d.standard::text,'standardParking',(d.standard*d.days*p_bays)::text,
    'scheduledAdjustment',(t.parking-d.standard*d.days*p_bays)::text,'parking',t.parking::text,
    'discount',t.discount::text,'discountId',case when t.used_discount then p_discount end,
    'parkingCharge',(t.parking-t.discount)::text,'parkingSavings',(d.standard*d.days*p_bays-t.parking+t.discount)::text,
    'parkingGroups',t.groups,'promotionIds',t.promotions,'discountIds',t.discounts,'total',(t.parking-t.discount)::text)
  from totals t cross join duration d;
$$;

commit;
