alter type public.payment_method add value if not exists 'legacy_import';

alter table public.legacy_import_batches
  add column cutoff_at timestamptz,
  add column report jsonb;

alter table public.payments alter column payment_date drop not null;
alter table public.payments add constraint payment_date_required_except_legacy
  check (payment_date is not null or method::text = 'legacy_import');

alter table public.bookings drop constraint bookings_customer_contact;
alter table public.bookings add constraint bookings_customer_contact check (
  customer_profile_id is not null or (guest_name is not null and
    (guest_phone is not null or legacy_booking_id is not null and legacy_batch_id is not null)
    and (created_by_staff is not null or (terms_accepted_at is not null and terms_version is not null)))
);

-- Fill unconfigured promotion periods without displacing existing pricing rules.
insert into public.scheduled_parking_rates (name, parking_type, daily_rate, start_date, end_date)
select name, kind::public.parking_type, fee, starts, ends
from (values
  ('October 2026 opening promotion', 'covered', 8, date '2026-10-01', date '2026-10-31'),
  ('October 2026 opening promotion', 'uncovered', 5, date '2026-10-01', date '2026-10-31'),
  ('December 2026 promotion', 'covered', 10, date '2026-12-01', date '2026-12-31'),
  ('December 2026 promotion', 'uncovered', 7, date '2026-12-01', date '2026-12-31')
) r(name, kind, fee, starts, ends)
where not exists (select 1 from public.scheduled_parking_rates existing
  where existing.parking_type::text = r.kind and existing.is_active
    and daterange(existing.start_date, existing.end_date, '[]') && daterange(r.starts, r.ends, '[]'));

-- Import prices freeze the owner's historical schedule, even if rates later change.
-- Period boundaries and snapshot fields match the existing 24-hour price engine.
create function booking_private.legacy_history_parking(
  p_kind public.parking_type, p_start timestamptz, p_end timestamptz, p_bays integer, p_discount uuid
)
returns jsonb language sql stable set search_path = '' as $$
  with duration as (
    select ceil(extract(epoch from (p_end - p_start)) / 86400)::integer as days,
      (case p_kind when 'covered' then 10.00 else 8.00 end) as standard
  ), daily as (
    select (p_start + i * interval '24 hours') at time zone 'Asia/Kuala_Lumpur' as starts,
      d.days, d.standard
    from duration d cross join lateral generate_series(0, d.days - 1) i
  ), priced as (
    select a.*,
      case when starts::date between date '2026-10-01' and date '2026-10-31'
        then case p_kind when 'covered' then 8.00 else 5.00 end
        when starts::date between date '2026-12-01' and date '2026-12-31'
        then case p_kind when 'covered' then 10.00 else 7.00 end else standard end as rate,
      case when starts::date between date '2026-10-01' and date '2026-10-31' then 'October 2026 opening promotion'
        when starts::date between date '2026-12-01' and date '2026-12-31' then 'December 2026 promotion' end as promotion,
      d.id as discount_id, d.min_days, d.max_days, d.start_date, d.end_date, coalesce(d.percentage, 0) as percentage
    from daily a left join public.long_stay_discounts d on d.id = p_discount
      and d.active and a.days >= d.min_days and (d.max_days is null or a.days <= d.max_days)
      and (d.validity_type = 'all_time' or a.starts::date between d.start_date and d.end_date)
  ), runs as (
    select *, starts::date - (row_number() over (partition by promotion, discount_id order by starts))::integer as run
    from priced
  ), groups as (
    select min(starts) as starts, max(starts) as last, count(*)::integer as days, rate, promotion, discount_id,
      min_days, max_days, start_date, end_date, percentage, count(*) * rate * p_bays as subtotal,
      round(count(*) * rate * p_bays * percentage / 100, 2) as discount
    from runs group by run, rate, promotion, discount_id, min_days, max_days, start_date, end_date, percentage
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
        'charge', (subtotal-discount)::text) order by starts) as groups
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

create function booking_private.legacy_history_fleet_group(p_trips jsonb)
returns boolean language plpgsql stable set search_path = '' as $$
begin
  perform booking_private.vehicle_reservation_plan(p_trips,null);
  return true;
exception when sqlstate 'PR006' then return false;
end;
$$;

-- A reimport can retain its original legacy alias after rollback. The retired
-- primary reference stays claimed and the sequence still assigns a new one.
create function booking_private.retired_legacy_alias(p_alias text)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from booking_private.booking_reference_claims c
    join public.audit_logs a on a.booking_id=c.booking_id
    where c.reference=p_alias and a.action='delete' and a.table_name='bookings'
      and a.old_data->>'legacy_booking_id'=p_alias
      and not exists(select 1 from public.bookings b where b.id=c.booking_id)
  );
$$;

create function public.admin_preview_legacy_history(p_rows jsonb, p_cutoff timestamptz, p_reviewed_at timestamptz default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  reviewed timestamptz := coalesce(p_reviewed_at,statement_timestamp());
  outcomes jsonb;
  capacity integer;
  travel_buffer interval;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode='42501'; end if;
  if p_cutoff is null or not isfinite(p_cutoff) or p_cutoff>statement_timestamp()+interval '1 minute'
    or p_cutoff<date '2000-01-01' or not isfinite(reviewed) or reviewed>statement_timestamp()+interval '1 minute'
    or reviewed<statement_timestamp()-interval '30 minutes' then
    raise exception 'Choose a current or past cutoff and run the preview again' using errcode='LI001';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 1000
    or pg_column_size(p_rows)>10000000 then raise exception 'Upload between 1 and 1000 booking rows' using errcode='LI001'; end if;
  select count(*) into capacity from public.shuttle_vehicles v where v.is_active and exists (
    select 1 from public.shuttle_vehicle_capacity_profiles p where p.vehicle_id=v.id and p.is_active);
  select make_interval(mins=>coalesce(max(estimated_duration_minutes+buffer_minutes),0)) into travel_buffer
    from public.shuttle_routes where is_active;

  with source as materialized (
    select record, count(*) over (partition by nullif(regexp_replace(record->>'legacyId','^AVP-0*',''),'')) as duplicates
    from jsonb_array_elements(p_rows) record
  ), prepared as materialized (
    select case when duplicates > 1 and nullif(record->>'legacyId','') is not null then
        record || jsonb_build_object('decision','duplicate','errors','["Repeated booking ID in the register. Keep one authoritative row."]'::jsonb)
      else booking_private.legacy_history_row(record,p_cutoff) end as row
    from source
  ), future as materialized (
    select row->>'row' as source_row, (row->>'row') || ':' || (leg->>'direction') as trip_id, leg,
      (leg->>'pickup')::timestamptz as starts, (leg->>'ends')::timestamptz as ends
    from prepared cross join lateral jsonb_array_elements(row->'legs') leg
    where row->>'decision'='ready' and leg->>'status'='pending' and leg->>'pickup' is not null and leg->>'ends' is not null
  ), ordered_trips as (
    select *, max(ends+travel_buffer) over(order by starts,trip_id rows between unbounded preceding and 1 preceding) as previous_end
    from future
  ), membership as (
    select trip_id as member, sum((previous_end is null or starts>=previous_end)::int) over(order by starts,trip_id) as component
    from ordered_trips
  ), fleet_groups as materialized (
    select m.component,case when count(*)=1 then true
      when count(*)>8 or count(*) filter (where a.leg->>'passengers' is null)>0 then false
      else booking_private.legacy_history_fleet_group(jsonb_agg(jsonb_build_object(
        'key',a.trip_id,'start',a.starts,'end',a.ends,'origin',a.leg#>>'{configured,origin}',
        'destination',a.leg#>>'{configured,destination}','passengers',(a.leg->>'passengers')::int,
        'large',coalesce((a.leg->>'large')::int,0),'small',coalesce((a.leg->>'small')::int,0),
        'minVehicles',(a.leg->>'vehicleCount')::int) order by a.starts,a.trip_id)) end as feasible
    from membership m join future a on a.trip_id=m.member group by m.component
  ), collisions as (
    select a.source_row, a.leg->>'direction' as direction,
      not g.feasible or (select coalesce(sum((b.leg->>'vehicleCount')::int),0) from future b
        where b.starts<=a.starts and b.ends>a.starts)>capacity as fleet,
      exists (select 1 from future b where (b.source_row,b.leg->>'direction')<>(a.source_row,a.leg->>'direction')
        and (b.leg->>'pickup')::timestamptz < (a.leg->>'ends')::timestamptz and (b.leg->>'ends')::timestamptz > (a.leg->>'pickup')::timestamptz
        and (b.leg->>'driver'=a.leg->>'driver' or b.leg->>'vehicle'=a.leg->>'vehicle')) as resource
    from future a join membership m on m.member=a.trip_id join fleet_groups g on g.component=m.component
  ), reservations as materialized (
    select row->>'row' as source_row,(row->>'type')::public.parking_type as kind,(row->>'quantity')::int as bays,
      (row->>'start')::timestamptz as starts,(row->>'end')::timestamptz as ends
    from prepared where row->>'decision'='ready' and row->>'status' in ('parked','confirmed')
  ), parking_conflicts as (
    select p.kind,p.starts from (select distinct kind,starts from reservations) p
    cross join lateral booking_private.parking_timeline(p.kind,p.starts,p.starts+interval '1 microsecond',null,false) t
    where t.capacity is null or t.occupied+(select sum(r.bays) from reservations r where r.kind=p.kind
      and r.starts<=p.starts and r.ends>p.starts)>t.capacity
  ), revised as (
    select p.row || jsonb_build_object(
      'legs', coalesce((select jsonb_agg(case when c.fleet or c.resource then leg ||
          '{"conflict":true,"driver":null,"vehicle":null}'::jsonb else leg end order by leg->>'direction')
        from jsonb_array_elements(p.row->'legs') leg left join collisions c
        on c.source_row=p.row->>'row' and c.direction=leg->>'direction'), '[]'),
      'warnings', coalesce(p.row->'warnings','[]') ||
        case when exists(select 1 from collisions c where c.source_row=p.row->>'row' and (c.fleet or c.resource))
          then '["Review overlapping shuttle capacity or assignments in this batch."]'::jsonb else '[]'::jsonb end ||
        case when exists(select 1 from reservations r join parking_conflicts c on c.kind=r.kind and c.starts>=r.starts and c.starts<r.ends
          where r.source_row=p.row->>'row')
          then '["Parking capacity needs review across this batch."]'::jsonb else '[]'::jsonb end
    ) as row from prepared p
  )
  select jsonb_agg(row order by (row->>'row')::integer) into outcomes from revised;
  return jsonb_build_object('cutoff',p_cutoff,'reviewedAt',reviewed,'rows',outcomes,
    'checksum',encode(sha256(convert_to(jsonb_build_array(p_cutoff,reviewed,outcomes)::text,'UTF8')),'hex'));
end;
$$;

create function public.admin_apply_legacy_history(p_rows jsonb,p_cutoff timestamptz,p_reviewed_at timestamptz,p_checksum text,
  p_file text,p_allow_subset boolean,p_acknowledge boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  preview jsonb;
  outcomes jsonb;
  batch uuid;
  booking uuid;
  job uuid;
  item jsonb;
  leg jsonb;
  route jsonb;
  price jsonb;
  quote jsonb;
  current_status text;
  reviewed_at timestamptz := now();
  operator uuid := auth.uid();
  vehicle_count integer;
  imported integer;
  skipped integer;
  failed integer;
  paid numeric;
  status public.shuttle_job_status;
  actual_payment_date date;
  ready boolean;
  report jsonb;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode='42501'; end if;
  if coalesce(length(btrim(p_file)),0) not between 1 and 200 then raise exception 'Invalid source filename' using errcode='LI001'; end if;
  perform booking_private.lock_vehicle_booking();
  perform pg_advisory_xact_lock(hashtextextended('covered',0));
  perform pg_advisory_xact_lock(hashtextextended('uncovered',0));
  perform pg_advisory_xact_lock_shared(hashtextextended('booking-pricing',0));
  preview:=public.admin_preview_legacy_history(p_rows,p_cutoff,p_reviewed_at);
  if preview->>'checksum' is distinct from p_checksum then raise exception 'Preview changed. Run it again before importing.' using errcode='LI002'; end if;
  outcomes:=preview->'rows';
  select count(*) filter(where r->>'decision'='ready'), count(*) filter(where r->>'decision'='existing'),
    count(*) filter(where r->>'decision' not in ('ready','existing'))
  into imported,skipped,failed from jsonb_array_elements(outcomes) r;
  if failed>0 and p_allow_subset is not true then raise exception 'Correct or explicitly exclude blocked rows' using errcode='LI001'; end if;
  if p_acknowledge is not true and exists(select 1 from jsonb_array_elements(outcomes) r
    where r->>'decision'='ready' and jsonb_array_length(r->'warnings')>0) then
    raise exception 'Acknowledge import warnings' using errcode='LI001';
  end if;
  if imported=0 then return jsonb_build_object('inserted',0,'skipped',skipped,'failed',failed); end if;
  select jsonb_build_object('sourceCount',jsonb_array_length(outcomes),'inserted',imported,'skipped',skipped,'failed',failed,
    'review',count(*) filter(where jsonb_array_length(r->'warnings')>0 or r->>'decision' not in ('ready','existing')),
    'historicalValue',coalesce(sum((r#>>'{quote,total}')::numeric) filter(where r->>'status'='completed' and r->>'decision'='ready'),0),
    'historicalPaid',coalesce(sum((r->>'paid')::numeric) filter(where r->>'status'='completed' and r->>'decision'='ready'),0),
    'issues',coalesce(jsonb_agg(jsonb_build_object('row',r->'row','legacyId',r->'legacyId','decision',r->'decision',
      'errors',r->'errors','warnings',r->'warnings')) filter(where r->>'decision'<>'ready' or jsonb_array_length(r->'warnings')>0),'[]'))
  into report from jsonb_array_elements(outcomes) r;
  report:=report || jsonb_build_object('historicalRevenueByCheckout',coalesce((
    select jsonb_agg(to_jsonb(d) order by d.day) from (
      select ((r->>'end')::timestamptz at time zone 'Asia/Kuala_Lumpur')::date as day,
        count(*) as bookings, sum((r#>>'{quote,total}')::numeric) as value
      from jsonb_array_elements(outcomes) r where r->>'decision'='ready' and r->>'status'='completed'
      group by 1
    ) d
  ),'[]'));
  insert into public.legacy_import_batches(source_file,checksum,operator_id,booking_count,version,cutoff_at,report)
    values(btrim(p_file),p_checksum,operator,imported,40,p_cutoff,report) returning id into batch;

  for item in select value from jsonb_array_elements(outcomes) where value->>'decision'='ready' loop
    current_status:=item->>'status';
    quote:=nullif(item->'quote','null');
    paid:=(item->>'paid')::numeric;
    ready:=item->>'start' is not null and item->>'end' is not null and item->>'type' is not null
      and (item->>'end')::timestamptz>(item->>'start')::timestamptz;
    insert into public.bookings(guest_name,guest_phone,secondary_phone,status,parking_type,parking_start_at,parking_end_at,
      created_at,original_submission_at,created_by_staff,legacy_batch_id,legacy_booking_id,notes,total_amount_myr,payment_total_reason,
      checked_in_at,checked_out_at,cancelled_at)
    values(item->>'name',item->>'phone',item->>'secondaryPhone',
      (case when current_status='parked' then 'confirmed' else current_status end)::public.booking_status,
      case when ready then (item->>'type')::public.parking_type end,
      case when ready then (item->>'start')::timestamptz end,case when ready then (item->>'end')::timestamptz end,
      (item->>'submitted')::timestamptz,(item->>'submitted')::timestamptz,operator,batch,item->>'legacyId',nullif(item->>'notes',''),
      (quote->>'total')::numeric,case when quote is not null then case when current_status in ('parked','confirmed')
        then 'Automatic booking quote' else 'Legacy import pricing snapshot' end end,
      case when current_status in ('completed','parked') then (item->>'start')::timestamptz end,
      case when current_status='completed' then (item->>'end')::timestamptz end,
      case when current_status='cancelled' then p_cutoff end)
    returning id into booking;
    price:=jsonb_build_object('parking',quote->>'parking','departure',quote->>'departure','returning',quote->>'returning',
      'discount',quote->>'discount','agreed',quote->>'total');
    insert into public.legacy_booking_review(booking_id,source,flags,historical_price,price_verified_at,price_verified_by,payment_verified_at,payment_verified_by)
      values(booking, ((item->'source')-'raw') || jsonb_build_object('digest',item->>'digest','submitted',item->>'submitted',
        'quantity',item->'quantity','vehicleOriginal',item#>>'{source,corrected,vehicle}','phone',item#>>'{source,corrected,phone}',
        'legs',coalesce((select jsonb_agg(v || jsonb_build_object('passengerBasis',case when (v->>'estimated')::boolean then 'estimated' else 'recorded' end))
          from jsonb_array_elements(item->'legs') v),'[]'),
        'raw',jsonb_build_object('customer_notes',item->>'notes','phone_original',item#>>'{source,corrected,phone}',
          'agreed_price_myr',quote->>'total','original_register_values',item#>'{source,raw}')),
          array(select jsonb_array_elements_text(item->'warnings')),price,
          case when quote is not null then reviewed_at end,case when quote is not null then operator end,
          case when current_status='completed' or item->>'verifiedDeposit' is not null or coalesce((item->>'originalReceived')::numeric,0)=0 then reviewed_at end,
          case when current_status='completed' or item->>'verifiedDeposit' is not null or coalesce((item->>'originalReceived')::numeric,0)=0 then operator end);
    if quote is not null then insert into public.booking_price_snapshots(booking_id,revision,quote) values(booking,1,quote); end if;
    insert into public.booking_vehicles(booking_id,registration_number,model)
      select booking,item->'vehicles'->(n-1)->>'plate',item->'vehicles'->(n-1)->>'model'
      from generate_series(1,(item->>'quantity')::integer) n;

    for leg in select value from jsonb_array_elements(item->'legs') loop
      route:=leg->'configured';
      status:=case leg->>'status' when 'completed' then 'completed' when 'cancelled' then 'cancelled'
        when 'pending' then case when leg->>'driver' is not null then 'scheduled' else 'draft' end end;
      vehicle_count:=(leg->>'vehicleCount')::integer;
      insert into public.shuttle_jobs(booking_id,job_type,status,pickup_location,destination,requested_pickup_at,
        scheduled_pickup_at,expected_end_at,cancelled_at,flight_number,notes,requested_passengers,requested_large_suitcases,
        requested_small_suitcases,route_id,route_duration_minutes,route_buffer_minutes,legacy_review_state,assignment_conflict,confirmed_vehicle_count)
      values(booking,(leg->>'direction')::public.shuttle_job_type,status,
        coalesce(route->>'origin',case when leg->>'direction'='departure' then 'AmanVilla Parking' else
          case leg->>'route' when 'ERL' then 'ERL Salak Tinggi' when 'KLIA_T1' then 'KLIA T1' else 'KLIA T2' end end),
        coalesce(route->>'destination',case when leg->>'direction'='return' then 'AmanVilla Parking' else
          case leg->>'route' when 'ERL' then 'ERL Salak Tinggi' when 'KLIA_T1' then 'KLIA T1' else 'KLIA T2' end end),
        (leg->>'pickup')::timestamptz,
        case when status='scheduled' then (leg->>'pickup')::timestamptz end,
        case when status='scheduled' then (leg->>'ends')::timestamptz end,
        case when status='cancelled' then p_cutoff end,leg->>'flight',leg->>'notes',(leg->>'passengers')::int,
        (leg->>'large')::int,(leg->>'small')::int,(route->>'id')::uuid,(route->>'duration')::int,(route->>'buffer')::int,
        case when status in ('completed','cancelled') then 'historical' when (leg->>'unresolved')::boolean then 'unverified' else 'verified' end,
        case when (leg->>'conflict')::boolean then 'Legacy import: vehicle capacity or assignment conflict' end,
        case when status in ('draft','scheduled') and (leg->>'countVerified')::boolean then vehicle_count end)
      returning id into job;
      if status='scheduled' then insert into public.shuttle_assignments(job_id,driver_id,vehicle_id)
        values(job,(leg->>'driver')::uuid,(leg->>'vehicle')::uuid); end if;
    end loop;
    if paid>0 then
      actual_payment_date:=case when current_status<>'completed' then (item->>'depositDate')::date end;
      insert into public.payments(booking_id,kind,amount,method,payment_date,notes,recorded_by,verification_status,verified_by,verified_at)
      values(booking,case when current_status='completed' then 'payment' else 'deposit' end,paid,'legacy_import',actual_payment_date,
        case when current_status='completed' then 'Legacy Import: completed booking treated as paid. Actual payment date unknown.'
          else 'Legacy Import: administrator verified a historical deposit.' end,operator,'verified',operator,reviewed_at);
    end if;
  end loop;
  update public.legacy_import_batches h set report=h.report || jsonb_build_object('auditCount',(
    select count(*) from public.audit_logs a join public.bookings b on b.id=a.booking_id where b.legacy_batch_id=batch
  )) where h.id=batch;
  insert into public.audit_logs(actor_profile_id,table_name,record_id,action,new_data)
    values(operator,'legacy_import_batches',batch::text,'insert',report-'issues');
  return (report-'issues') || jsonb_build_object('batch',batch);
end;
$$;

create function booking_private.legacy_history_row(p_item jsonb, p_cutoff timestamptz)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  errors jsonb := coalesce(p_item->'errors','[]');
  warnings jsonb := coalesce(p_item->'warnings','[]');
  previous_source jsonb;
  outcome text;
  starts timestamptz := (p_item->>'start')::timestamptz;
  ends timestamptz := (p_item->>'end')::timestamptz;
  kind public.parking_type := (p_item->>'type')::public.parking_type;
  bays integer := coalesce((p_item->>'quantity')::integer,0);
  quote jsonb;
  legs jsonb := '[]';
  leg jsonb;
  route record;
  pickup timestamptz;
  direction text;
  phase text;
  count_vehicles integer;
  planned integer;
  fare numeric;
  verified_fare numeric;
  charge numeric;
  total numeric;
  deposit numeric := coalesce((p_item->>'verifiedDeposit')::numeric,0);
  paid numeric := 0;
  insufficient boolean;
  unresolved boolean;
  leg_quote jsonb;
  driver_matches uuid[];
  vehicle_matches uuid[];
  driver uuid;
  vehicle uuid;
begin
  select coalesce(m.source,'{}') into previous_source from public.bookings b
    left join public.legacy_booking_review m on m.booking_id=b.id
    where booking_private.legacy_reference_number(b.legacy_booking_id)=booking_private.legacy_reference_number(p_item->>'legacyId');
  if found then
    return p_item || jsonb_build_object('decision',case when previous_source->>'digest'=p_item->>'digest' then 'existing' else 'changed' end);
  end if;
  if coalesce(p_item->>'legacyId','') !~ '^AVP-[0-9]{1,14}$' or booking_private.legacy_reference_number(p_item->>'legacyId') is null
    or not coalesce(isfinite((p_item->>'submitted')::timestamptz),false) or coalesce(length(btrim(p_item->>'name')),0) not between 1 and 120 then
    errors := errors || '["Invalid booking ID, name or submission time."]';
  end if;
  if exists(select 1 from booking_private.booking_reference_claims where reference=p_item->>'legacyId')
    and not booking_private.retired_legacy_alias(p_item->>'legacyId') then
    errors:=errors || '["This legacy ID collides with a reserved primary booking number. Reconcile it before import."]';
  end if;
  if coalesce((p_item->>'cancelled')::boolean,false) then outcome := 'cancelled';
  elsif starts is null or ends is null or not isfinite(starts) or not isfinite(ends) or starts >= ends or kind is null or bays not between 1 and 100 then
    errors := errors || '["Valid parking dates, type and bay count are required."]';
  elsif ends - starts > interval '5 years' then errors := errors || '["Check the parking duration."]';
  elsif ends <= p_cutoff then outcome := 'completed';
  elsif starts <= p_cutoff then outcome := 'parked';
  else outcome := 'confirmed'; end if;
  if bays not between 0 and 100 or jsonb_typeof(p_item->'vehicles') is distinct from 'array' or jsonb_array_length(p_item->'vehicles') > bays
    or jsonb_typeof(p_item->'legs') is distinct from 'array' or jsonb_array_length(p_item->'legs') > 2
    or (select count(distinct value->>'direction') from jsonb_array_elements(p_item->'legs'))
      <> jsonb_array_length(p_item->'legs') then errors := errors || '["Invalid vehicle or shuttle records."]'; end if;
  if jsonb_array_length(errors)>0 then return p_item || jsonb_build_object('errors',errors,'decision','blocked','status',outcome); end if;
  if outcome <> 'cancelled' then
    quote := booking_private.legacy_history_parking(kind, starts, ends, bays, (p_item->>'discountId')::uuid);
    if p_item->>'discountId' is not null and quote->>'discountId' is null then
      errors := errors || '["The selected verified discount is ineligible for these parking dates and duration."]';
    end if;
    total := (quote->>'total')::numeric;
  end if;

  for leg in select value from jsonb_array_elements(p_item->'legs') loop
    direction := leg->>'direction';
    pickup := (leg->>'pickup')::timestamptz;
    count_vehicles := (leg->>'vehicleCount')::integer;
    verified_fare := (leg->>'verifiedFare')::numeric;
    planned := null;
    charge := null;
    driver := null;
    vehicle := null;
    insufficient := false;
    unresolved := false;
    leg_quote := null;
    if direction not in ('departure','return') or leg->>'route' not in ('ERL','KLIA_T1','KLIA_T2')
      or (pickup is not null and not isfinite(pickup))
      or (verified_fare is not null and (verified_fare<0 or verified_fare>=10000000000 or verified_fare<>round(verified_fare,2)))
      or (count_vehicles is not null and count_vehicles not between 1 and 100)
      or (leg->>'passengers')::integer not between 1 and 100
      or (leg->>'large')::integer not between 0 and 100 or (leg->>'small')::integer not between 0 and 100 then
      errors := errors || '["Invalid shuttle values."]'; continue;
    end if;
    phase := case when outcome = 'cancelled' then 'cancelled'
      when pickup <= p_cutoff or (pickup is null and outcome = 'completed') then 'completed' else 'pending' end;
    if outcome='completed' and phase='pending' then
      errors := errors || jsonb_build_array(direction || ': pickup is after the cutoff on a completed booking. Check the original time.');
    end if;
    select * into route from booking_private.legacy_route(leg->>'route',direction) order by id limit 1;
    if not found and phase = 'pending' then
      warnings := warnings || jsonb_build_array(direction || ': route configuration is missing.');
      unresolved := true;
    end if;
    if (leg->>'inferred')::boolean then warnings := warnings || jsonb_build_array(direction || ': pickup inferred from parking check-in.'); end if;
    if phase = 'completed' and pickup is null then warnings := warnings || jsonb_build_array(direction || ': historical pickup time is unknown.'); end if;
    if phase = 'pending' then
      if verified_fare is not null then errors := errors || jsonb_build_array(direction || ': remove the historical fare override for this future trip.'); end if;
      unresolved := unresolved or pickup is null or leg->>'passengers' is null or leg->>'large' is null
        or leg->>'small' is null or coalesce((leg->>'estimated')::boolean,false);
      if unresolved then warnings := warnings || jsonb_build_array(direction || ': verify pickup, route, passenger or luggage details.'); end if;
      if route.id is not null and pickup is not null and leg->>'passengers' is not null then
        begin
          planned := jsonb_array_length(booking_private.vehicle_reservation_plan(jsonb_build_array(jsonb_build_object(
            'key','legacy-preview','start',pickup,'end',pickup+make_interval(mins=>route.duration+route.buffer),
            'origin',route.origin,'destination',route.destination,'passengers',(leg->>'passengers')::integer,
            'large',coalesce((leg->>'large')::integer,0),'small',coalesce((leg->>'small')::integer,0),
            'minVehicles',count_vehicles)),null));
        exception when sqlstate 'PR006' then planned:=null;
        end;
        insufficient := planned is null;
        if insufficient then warnings := warnings || jsonb_build_array(direction || ': vehicle capacity or availability conflict.'); end if;
      end if;
      if nullif(leg->>'driverSource','') is not null or nullif(leg->>'vehicleSource','') is not null then
        if not unresolved and not insufficient and planned = 1 then
          select array_agg(d.id) into driver_matches from public.drivers d where d.is_active
            and lower(btrim(d.full_name))=lower(btrim(leg->>'driverSource'));
          select array_agg(v.id) into vehicle_matches from public.shuttle_vehicles v where v.is_active and
            regexp_replace(upper(v.registration_number),'[^A-Z0-9]','','g')=regexp_replace(upper(leg->>'vehicleSource'),'[^A-Z0-9]','','g');
          if cardinality(driver_matches)=1 and cardinality(vehicle_matches)=1
            and booking_private.resource_issue('vehicle',vehicle_matches[1],pickup,pickup+make_interval(mins=>route.duration+route.buffer),null) is null
            and exists (select 1 from public.shuttle_vehicle_capacity_profiles p where p.vehicle_id=vehicle_matches[1] and p.is_active
              and p.name='Standard' and p.passenger_capacity >= (leg->>'passengers')::integer
              and p.large_suitcase_capacity >= (leg->>'large')::integer and p.small_suitcase_capacity >= (leg->>'small')::integer)
            and not exists (select 1 from public.shuttle_assignments a where a.driver_id=driver_matches[1] and a.released_at is null
              and a.job_period && tstzrange(pickup,pickup+make_interval(mins=>route.duration+route.buffer),'[)')) then
            driver := driver_matches[1]; vehicle := vehicle_matches[1];
          end if;
        end if;
        if driver is null then warnings := warnings || jsonb_build_array(direction || ': original assignment needs review.'); end if;
      end if;
    end if;
    if phase <> 'cancelled' then
      fare := case when leg->>'route' <> 'ERL' then 30.00
        when (pickup at time zone 'Asia/Kuala_Lumpur')::date between date '2026-10-01' and date '2026-10-31' then 0.00
        else 6.00 end;
      if phase = 'completed' and pickup is null and leg->>'route' = 'ERL' and verified_fare is null then
        if (starts at time zone 'Asia/Kuala_Lumpur')::date between date '2026-10-01' and date '2026-10-31'
          and (ends at time zone 'Asia/Kuala_Lumpur')::date between date '2026-10-01' and date '2026-10-31' then fare:=0.00;
        elsif starts < '2026-11-01T00:00+08' and ends >= '2026-10-01T00:00+08' then
          errors := errors || jsonb_build_array(direction || ': enter the pickup date to verify the October ERL fare.');
        end if;
      end if;
      if phase = 'completed' and count_vehicles is null and fare > 0 and verified_fare is null then
        errors := errors || jsonb_build_array(direction || ': confirm the historical chargeable vehicle count.');
      elsif phase = 'pending' and planned is null then
        warnings := warnings || jsonb_build_array(direction || ': fare is provisional pending capacity review.');
      end if;
      count_vehicles := case when phase = 'completed' then count_vehicles else coalesce(planned,count_vehicles,1) end;
      charge := case when phase='completed' and verified_fare is not null then verified_fare else fare * coalesce(count_vehicles,1) end;
      total := total+charge;
      if verified_fare is null and count_vehicles is not null then
        leg_quote := jsonb_build_object('pricingMethod','per_required_vehicle','requiredVehicles',count_vehicles,'quotedVehicles',count_vehicles,
          'farePerVehicle',fare::text,'charge',charge::text,'passengers',(leg->>'passengers')::int,
          'largeSuitcases',(leg->>'large')::int,'smallSuitcases',(leg->>'small')::int);
      end if;
      if direction='departure' then
        quote := quote || jsonb_build_object('departure',charge::text,'departureShuttle',leg_quote,'departureRouteId',route.id);
      else quote := quote || jsonb_build_object('returning',charge::text,'returnShuttle',leg_quote,'returnRouteId',route.id); end if;
    end if;
    legs := legs || jsonb_build_array(leg || jsonb_build_object('status',phase,'configured',to_jsonb(route),
      'vehicleCount',count_vehicles,'charge',charge,'conflict',insufficient,'unresolved',unresolved,'driver',driver,'vehicle',vehicle,
      'countVerified',planned is not null and not unresolved,
      'ends',pickup+make_interval(mins=>route.duration+route.buffer)));
  end loop;
  if outcome in ('parked','confirmed') and exists (select 1 from booking_private.parking_timeline(kind, starts, ends, null, false) t
    where t.capacity is null or t.occupied+bays>t.capacity) then
    warnings := warnings || '["Parking capacity needs review."]';
  end if;
  if outcome='completed' then paid:=total;
  elsif outcome in ('parked','confirmed') then
    paid:=deposit;
    if p_item->>'depositDate' is not null and ((p_item->>'depositDate')::date > (p_cutoff at time zone 'Asia/Kuala_Lumpur')::date
      or p_item->>'verifiedDeposit' is null) then errors := errors || '["A verified deposit date must be on or before the cutoff and have an amount."]'; end if;
    if coalesce((p_item->>'originalReceived')::numeric,0)>0 and p_item->>'verifiedDeposit' is null then
      warnings := warnings || '["Original deposit needs verification."]';
    end if;
    if deposit>total then errors := errors || '["Verified deposit exceeds the booking value."]'; end if;
  elsif coalesce((p_item->>'originalReceived')::numeric,0)>0 then warnings := warnings || '["Check the original payment on this cancelled booking."]';
  end if;
  if total >= 10000000000 then errors := errors || '["Booking total exceeds the supported amount."]'; end if;
  return p_item || jsonb_build_object('errors',errors,'warnings',warnings,'status',outcome,
    'decision',case when jsonb_array_length(errors)=0 then 'ready' else 'blocked' end,
    'legs',legs,'quote',quote || jsonb_build_object('total',total::text),'paid',paid,'outstanding',greatest(total-paid,0));
exception when invalid_text_representation or datetime_field_overflow or numeric_value_out_of_range or invalid_parameter_value then
  return p_item || jsonb_build_object('decision','blocked','errors','["Invalid date, amount or source field."]'::jsonb);
end;
$$;

create function public.admin_legacy_import_history()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(to_jsonb(b) order by b.imported_at desc)
    from (select h.id,h.source_file,h.imported_at,h.cutoff_at,h.rolled_back_at,h.booking_count,h.version,h.report-'auditCount' as report,
      p.full_name as operator from public.legacy_import_batches h left join public.user_profiles p on p.id=h.operator_id
      order by h.imported_at desc limit 25) b),'[]');
end;
$$;

create function public.admin_rollback_legacy_history(p_batch uuid,p_confirm text)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  batch public.legacy_import_batches;
  booking_ids uuid[];
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode='42501'; end if;
  if p_confirm is distinct from p_batch::text then raise exception 'Type the batch ID to confirm rollback' using errcode='LI001'; end if;
  perform booking_private.lock_vehicle_booking();
  perform pg_advisory_xact_lock(hashtextextended('covered',0));
  perform pg_advisory_xact_lock(hashtextextended('uncovered',0));
  select * into batch from public.legacy_import_batches where id=p_batch for update;
  if not found or batch.rolled_back_at is not null then raise exception 'Batch is unavailable for rollback' using errcode='LI003'; end if;
  if batch.version<40 then return public.rollback_legacy_booking_import(p_batch,auth.uid()); end if;
  perform 1 from public.bookings where legacy_batch_id=p_batch order by id for update;
  select array_agg(id) into booking_ids from public.bookings where legacy_batch_id=p_batch;
  if coalesce(cardinality(booking_ids),0)<>batch.booking_count
    or (select count(*) from public.audit_logs a where a.booking_id=any(booking_ids))
      is distinct from (batch.report->>'auditCount')::bigint or exists (
    select 1 from public.audit_logs a where a.booking_id=any(booking_ids) and a.created_at>batch.imported_at
      and a.table_name in ('bookings','booking_vehicles','payments','shuttle_jobs','shuttle_assignments','shuttle_issues','legacy_booking_review')
  ) or exists (
    select 1 from public.booking_price_snapshots s where s.booking_id=any(booking_ids) and s.quoted_at>batch.imported_at
  ) then raise exception 'Rollback is blocked because records were modified, assigned, paid, or deleted after import' using errcode='LI003'; end if;

  delete from public.shuttle_assignments a using public.shuttle_jobs j where a.job_id=j.id and j.booking_id=any(booking_ids);
  delete from public.shuttle_jobs where booking_id=any(booking_ids);
  delete from public.payments where booking_id=any(booking_ids);
  delete from public.booking_price_snapshots where booking_id=any(booking_ids);
  delete from public.booking_vehicles where booking_id=any(booking_ids);
  delete from public.legacy_booking_review where booking_id=any(booking_ids);
  delete from public.bookings where id=any(booking_ids);
  update public.legacy_import_batches set rolled_back_at=now() where id=p_batch;
  insert into public.audit_logs(actor_profile_id,table_name,record_id,action,new_data)
    values(auth.uid(),'legacy_import_batches',p_batch::text,'update',jsonb_build_object('rolledBack',batch.booking_count));
  return batch.booking_count;
end;
$$;

create or replace function booking_private.payment_status(p_id uuid)
returns text language sql stable set search_path = '' as $$
  select case when h.version>=40 and b.status='confirmed' then 'open'
    when m.booking_id is not null and m.payment_verified_at is null then 'unknown'
    else booking_private.financial_state(b.total_amount_myr,t.received,t.refunded) end
  from public.bookings b cross join lateral booking_private.payment_totals(b.id) t
  left join public.legacy_booking_review m on m.booking_id=b.id
  left join public.legacy_import_batches h on h.id=b.legacy_batch_id where b.id=p_id;
$$;

create or replace function public.admin_booking_payments(p_booking uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  summary jsonb := booking_private.regular_admin_booking_payments(p_booking);
  state text := booking_private.payment_status(p_booking);
begin
  if state='unknown' then return summary || jsonb_build_object('state','unknown','balance',null,'credit',null); end if;
  if state='open' then return summary || jsonb_build_object('state','open'); end if;
  return summary;
end;
$$;

revoke all on function booking_private.legacy_history_parking(public.parking_type,timestamptz,timestamptz,integer,uuid),
  booking_private.legacy_history_row(jsonb,timestamptz), booking_private.legacy_history_fleet_group(jsonb),
  booking_private.retired_legacy_alias(text),
  public.admin_preview_legacy_history(jsonb,timestamptz,timestamptz),
  public.admin_apply_legacy_history(jsonb,timestamptz,timestamptz,text,text,boolean,boolean),
  public.admin_legacy_import_history(), public.admin_rollback_legacy_history(uuid,text)
from public, anon, authenticated, service_role;
grant execute on function public.admin_preview_legacy_history(jsonb,timestamptz,timestamptz),
  public.admin_apply_legacy_history(jsonb,timestamptz,timestamptz,text,text,boolean,boolean),
  public.admin_legacy_import_history(), public.admin_rollback_legacy_history(uuid,text) to authenticated;

-- Put imported upcoming review holds on Dispatch without allowing them to be assigned.
create or replace function public.admin_dispatch_staffing_queue(p_page integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;

  return (
    with matching as materialized (
      select j.id, coalesce(j.scheduled_pickup_at, j.requested_pickup_at,
        case when j.job_type = 'departure' then b.parking_start_at else b.parking_end_at end, j.created_at) as sort_at
      from public.shuttle_jobs j
      join public.bookings b on b.id = j.booking_id
      cross join lateral booking_private.dispatch_staffing(j.id,
        coalesce(j.requested_passengers, b.passenger_count), coalesce(j.requested_large_suitcases, b.large_suitcase_count)) s
      where (j.legacy_review_state is null or j.legacy_review_state = 'verified'
        or (j.legacy_review_state='unverified' and exists (
          select 1 from public.legacy_import_batches h where h.id=b.legacy_batch_id and h.version>=40)))
        and j.status in ('draft', 'scheduled', 'in_transit')
        and b.status not in ('cancelled', 'completed', 'no_show')
        and not booking_private.dispatch_is_past(j, b)
        and (s.fully_staffed is not true or j.assignment_conflict is not null)
    ), totals as (
      select count(*) as total from matching
    ), pagination as (
      select total, least(greatest(1, coalesce(p_page, 1)), greatest(1, (total + 39) / 40)) as page
      from totals
    ), result_page as (
      select id, sort_at from matching order by sort_at, id
      limit 40 offset (select (page - 1) * 40 from pagination)
    )
    select jsonb_build_object('total', total, 'page', page,
      'jobs', coalesce((select jsonb_agg(booking_private.dispatch_entry(id) order by sort_at, id) from result_page), '[]'::jsonb))
    from pagination
  );
end;
$$;

create or replace function public.admin_dispatch_board(p_from date, p_to date, p_filter text, p_page integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_start timestamptz; v_end timestamptz;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to) or p_from > p_to
    or (p_filter is not null and p_filter not in ('assigned', 'unassigned', 'partial', 'full', 'conflicts')) then
    raise exception 'Invalid dispatch filters' using errcode = 'DS001';
  end if;
  v_start := p_from::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_end := (p_to + 1)::timestamp at time zone 'Asia/Kuala_Lumpur';
  return (
    with candidates as (
      select j.id, j.assignment_conflict, booking_private.dispatch_is_past(j, b) as past,
        coalesce(j.scheduled_pickup_at, j.requested_pickup_at,
          case when j.job_type = 'departure' then b.parking_start_at else b.parking_end_at end, j.created_at) as sort_at,
        coalesce(j.requested_passengers, b.passenger_count) as passengers,
        coalesce(j.requested_large_suitcases, b.large_suitcase_count) as suitcases
      from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
      where (j.legacy_review_state is null or j.legacy_review_state = 'verified'
        or (j.legacy_review_state='unverified' and exists (
          select 1 from public.legacy_import_batches h where h.id=b.legacy_batch_id and h.version>=40)))
        and ((j.scheduled_pickup_at < v_end and j.expected_end_at > v_start)
        or (j.scheduled_pickup_at is null and
          coalesce(j.requested_pickup_at, case when j.job_type = 'departure' then b.parking_start_at else b.parking_end_at end, j.created_at) >= v_start
          and coalesce(j.requested_pickup_at, case when j.job_type = 'departure' then b.parking_start_at else b.parking_end_at end, j.created_at) < v_end))
    ), matching as (
      select c.id, c.sort_at from candidates c
      where p_filter is null or (not c.past and exists (
        select 1 from booking_private.dispatch_staffing(c.id, c.passengers, c.suitcases) s
        where case p_filter
          when 'assigned' then s.assignment_count > 0
          when 'unassigned' then s.assignment_count = 0
          when 'partial' then s.assignment_count > 0 and (not s.fully_staffed or c.assignment_conflict is not null)
          when 'full' then s.fully_staffed and c.assignment_conflict is null
          when 'conflicts' then s.conflicts or c.assignment_conflict is not null
          else false end
      ))
    ), page as (
      select * from matching order by sort_at, id limit 40
      offset ((greatest(1, least(1000000, coalesce(p_page, 1))) - 1) * 40)
    )
    select jsonb_build_object('total', (select count(*) from matching),
      'jobs', coalesce((select jsonb_agg(booking_private.dispatch_entry(page.id) order by sort_at, id) from page), '[]'::jsonb))
  );
end;
$$;

create or replace function public.admin_operations_dashboard(
  p_from date, p_to date, p_week date, p_day date, p_driver_start time, p_driver_end time
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_now timestamptz := statement_timestamp();
  v_today date := (v_now at time zone 'Asia/Kuala_Lumpur')::date;
  v_today_start timestamptz;
  v_tomorrow timestamptz;
  v_range_start timestamptz;
  v_range_end timestamptz;
  v_week_start timestamptz;
  v_week_end timestamptz;
  v_day_start timestamptz;
  v_day_end timestamptz;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_week is null or p_day is null
    or not isfinite(p_from) or not isfinite(p_to) or not isfinite(p_week) or not isfinite(p_day)
    or p_to < p_from or extract(isodow from p_week) <> 1
    or (p_driver_start is null) <> (p_driver_end is null)
    or p_driver_start = p_driver_end or p_driver_start = time '24:00' then
    raise exception 'Invalid dashboard dates or interval' using errcode = 'OP001';
  end if;
  v_today_start := v_today::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_tomorrow := (v_today + 1)::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_range_start := p_from::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_range_end := (p_to + 1)::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_week_start := p_week::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_week_end := (p_week + 7)::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_day_start := p_day::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_day_end := (p_day + 1)::timestamp at time zone 'Asia/Kuala_Lumpur';

  return (
    with windows as (
      select 'week' as kind, p_week as first_day, 7 as length
      union all select 'demand', v_today, 14
    ), days as (
      select w.kind, w.first_day + i.day_index as day,
        (w.first_day + i.day_index)::timestamp at time zone 'Asia/Kuala_Lumpur' as starts,
        (w.first_day + i.day_index + 1)::timestamp at time zone 'Asia/Kuala_Lumpur' as ends
      from windows w cross join lateral generate_series(0, w.length - 1) i(day_index)
    ), parking as materialized (
      select w.kind, k.parking_type, t.*
      from windows w cross join unnest(enum_range(null::public.parking_type)) k(parking_type)
      cross join lateral booking_private.parking_timeline(k.parking_type,
        w.first_day::timestamp at time zone 'Asia/Kuala_Lumpur',
        (w.first_day + w.length)::timestamp at time zone 'Asia/Kuala_Lumpur', null, true) t
    ), parking_days as (
      select d.kind, d.day, p.parking_type,
        max(p.occupied) as peak_occupied, max(p.pending) as peak_pending,
        bool_and(p.capacity is not null) as configured,
        min(p.capacity) as min_capacity, max(p.capacity) as max_capacity,
        round(max(case when p.capacity > 0 then 100 * p.occupied::numeric / p.capacity
          when p.occupied > 0 then 100 else 0 end), 1) as peak_percent,
        round(max(case when p.capacity > 0 then 100 * (p.occupied + p.pending)::numeric / p.capacity
          when p.occupied + p.pending > 0 then 100 else 0 end), 1) as demand_percent,
        bool_or(p.capacity is not null and p.occupied > p.capacity) as over_capacity
      from days d join parking p on p.kind = d.kind and p.starts_at < d.ends and p.ends_at > d.starts
      group by d.kind, d.day, p.parking_type
    ), parking_now as (
      select k.parking_type, t.occupied, t.capacity,
        case when t.capacity is not null then greatest(0, t.capacity - t.occupied) end as available
      from unnest(enum_range(null::public.parking_type)) k(parking_type)
      cross join lateral booking_private.parking_timeline(k.parking_type, v_now, v_now + interval '1 microsecond', null, false) t
    ), movements as materialized (
      select 'check_in' as kind, b.id, b.reference, b.parking_start_at as at, b.parking_type, b.customer_profile_id, b.guest_name
      from public.bookings b where b.status = 'confirmed' and (
        (b.parking_start_at >= v_today_start and b.parking_start_at < v_tomorrow)
        or (b.parking_start_at >= v_week_start and b.parking_start_at < v_week_end)
        or (b.parking_start_at >= v_day_start and b.parking_start_at < v_day_end))
      union all
      select 'check_out', b.id, b.reference, b.parking_end_at, b.parking_type, b.customer_profile_id, b.guest_name
      from public.bookings b where b.status = 'confirmed' and (
        (b.parking_end_at >= v_today_start and b.parking_end_at < v_tomorrow)
        or (b.parking_end_at >= v_week_start and b.parking_end_at < v_week_end)
        or (b.parking_end_at >= v_day_start and b.parking_end_at < v_day_end))
    ), dated_jobs as (
      select j.id, j.booking_id, j.job_type, j.status, j.pickup_location, j.destination, j.assignment_conflict,
        b.reference, b.status as booking_status, j.scheduled_pickup_at, j.expected_end_at, j.requested_pickup_at,
        booking_private.dispatch_is_past(j, b) as past, j.legacy_review_state,
        coalesce(j.scheduled_pickup_at, j.requested_pickup_at,
          case when j.job_type = 'departure' then b.parking_start_at else b.parking_end_at end, j.created_at) as starts,
        coalesce(j.requested_passengers, b.passenger_count) as passengers,
        coalesce(j.requested_large_suitcases, b.large_suitcase_count) as suitcases
      from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
      where j.status <> 'cancelled' and b.status not in ('cancelled', 'no_show')
        and (j.legacy_review_state is null or j.legacy_review_state = 'verified'
        or (j.legacy_review_state='unverified' and exists (
          select 1 from public.legacy_import_batches h where h.id=b.legacy_batch_id and h.version>=40)))
    ), jobs as materialized (
      select j.*, coalesce(j.expected_end_at, j.starts + interval '1 microsecond') as ends,
        j.status in ('draft', 'scheduled', 'in_transit') and j.booking_status <> 'completed' and not j.past as actionable,
        s.assignment_count, s.fully_staffed and j.assignment_conflict is null as fully_staffed,
        s.conflicts as resource_conflict,
        s.conflicts or j.assignment_conflict is not null as conflict
      from dated_jobs j
      cross join lateral booking_private.dispatch_staffing(j.id, j.passengers, j.suitcases) s
      where (j.starts < v_range_end and coalesce(j.expected_end_at, j.starts + interval '1 microsecond') > v_range_start)
        or (j.starts < v_week_end and coalesce(j.expected_end_at, j.starts + interval '1 microsecond') > v_week_start)
        or (j.starts < v_day_end and coalesce(j.expected_end_at, j.starts + interval '1 microsecond') > v_day_start)
    ), selected_jobs as materialized (
      select * from jobs j where j.starts < v_range_end and j.ends > v_range_start and j.actionable
    ), timeline as materialized (
      select a.id, a.job_id, a.driver_id, d.full_name as driver, b.reference,
        a.scheduled_pickup_at as starts, a.expected_end_at as ends,
        booking_private.resource_assignment_issue('driver', d.id, a) as driver_issue,
        booking_private.resource_assignment_issue('vehicle', a.vehicle_id, a) as vehicle_issue
      from public.shuttle_assignments a join public.drivers d on d.id = a.driver_id
      join public.shuttle_jobs j on j.id = a.job_id join public.bookings b on b.id = j.booking_id
      where a.released_at is null and a.driver_id is not null and a.scheduled_pickup_at < v_week_end and a.expected_end_at > v_week_start
        and j.status <> 'cancelled' and b.status not in ('cancelled', 'no_show')
    ), active_drivers as (
      select d.id from public.drivers d left join public.user_profiles p on p.id = d.profile_id
      where d.is_active and (d.profile_id is null or (p.is_active and p.role = 'driver'))
    ), availability_days as (
      select day from days where kind = 'week' union select p_day
    ), availability as materialized (
      select a.day, case when p_driver_start is not null then (
        select count(*) from active_drivers d
        where booking_private.resource_issue('driver', d.id,
          (a.day + p_driver_start) at time zone 'Asia/Kuala_Lumpur',
          (a.day + p_driver_end + case when p_driver_end < p_driver_start then interval '1 day' else interval '0' end)
            at time zone 'Asia/Kuala_Lumpur', null) is null
      ) end as available_drivers
      from availability_days a
    ), week as (
      select d.day, a.available_drivers,
        (select count(*) from movements m where m.kind = 'check_in' and m.at >= d.starts and m.at < d.ends) as check_ins,
        (select count(*) from movements m where m.kind = 'check_out' and m.at >= d.starts and m.at < d.ends) as check_outs,
        (select count(*) from jobs j where j.starts < d.ends and j.ends > d.starts) as jobs,
        (select count(*) from jobs j where j.starts < d.ends and j.ends > d.starts and j.actionable and not j.fully_staffed) as understaffed,
        (select count(distinct t.driver_id) from timeline t where t.starts < d.ends and t.ends > d.starts) as scheduled_drivers,
        (select count(*) from timeline t where t.starts < d.ends and t.ends > d.starts) as assignments,
        (select jsonb_agg(to_jsonb(p) - array['kind', 'day'] order by p.parking_type) from parking_days p where p.kind = 'week' and p.day = d.day) as parking
      from days d join availability a on a.day = d.day where d.kind = 'week'
    ), daily as (
      select m.kind, m.id, m.reference, m.at, null::timestamptz as ends,
        null::timestamptz as scheduled_at, null::timestamptz as requested_at,
        coalesce(m.guest_name, p.full_name) as detail, m.parking_type::text as extra,
        null::boolean as editable, null::boolean as fully_staffed, null::boolean as conflict, null::boolean as past
      from movements m left join public.user_profiles p on p.id = m.customer_profile_id
      where m.at >= v_day_start and m.at < v_day_end
      union all
      select 'shuttle', j.id, j.reference, j.starts, j.expected_end_at, j.scheduled_pickup_at, j.requested_pickup_at,
        j.pickup_location || ' to ' || j.destination, j.job_type::text,
        j.status in ('draft', 'scheduled') and j.actionable and j.legacy_review_state is distinct from 'unverified', j.fully_staffed, j.conflict and not j.past, j.past
      from jobs j where j.starts < v_day_end and j.ends > v_day_start
    )
    select jsonb_build_object(
      'today', v_today,
      'parking', (select jsonb_agg(to_jsonb(n) order by n.parking_type) from parking_now n),
      'kpis', jsonb_build_object(
        'occupied', (select coalesce(sum(occupied), 0) from parking_now),
        'check_ins', (select count(*) from movements m where m.kind = 'check_in' and m.at >= v_today_start and m.at < v_tomorrow),
        'check_outs', (select count(*) from movements m where m.kind = 'check_out' and m.at >= v_today_start and m.at < v_tomorrow),
        'pending_bookings', (select count(*) from public.bookings b where b.status = 'pending_confirmation'),
        'pending_payments', (select count(*) from public.payments p where p.verification_status = 'unverified'),
        'unassigned', (select count(*) from selected_jobs where assignment_count = 0),
        'partial', (select count(*) from selected_jobs where assignment_count > 0 and not fully_staffed),
        'conflicts', (select count(*) from selected_jobs where resource_conflict),
        'available_drivers', (select available_drivers from availability where day = p_day),
        'active_drivers', (select count(*) from active_drivers)
      ),
      'week', (select jsonb_agg(to_jsonb(w) order by w.day) from week w),
      'daily_count', (select count(*) from daily),
      'daily', coalesce((select jsonb_agg(to_jsonb(e) order by e.at, e.kind, e.id)
        from (select * from daily order by at, kind, id limit 60) e), '[]'::jsonb),
      'timeline', coalesce((select jsonb_agg(to_jsonb(t) order by t.driver, t.starts, t.id) from timeline t), '[]'::jsonb),
      'high_demand', coalesce((select jsonb_agg(to_jsonb(p) - 'kind' order by p.day, p.parking_type)
        from parking_days p where p.kind = 'demand' and p.configured and p.demand_percent >= 85), '[]'::jsonb)
    )
  );
end;
$$;


-- Unverified upcoming legacy shuttles are listed with a review hold.
create or replace function booking_private.dispatch_entry(p_job uuid)
returns jsonb language sql stable set search_path = '' as $$
  select base.entry || jsonb_build_object('transfer_preference', j.transfer_preference, 'past', state.past, 'legacy_review_state', j.legacy_review_state,
    'confirmed_vehicle_count', j.confirmed_vehicle_count,
    'editable', (base.entry->>'editable')::boolean and not state.past and j.legacy_review_state is distinct from 'unverified')
  from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
  cross join lateral (select booking_private.dispatch_entry_before_transfer(j.id) as entry offset 0) base
  cross join lateral (select booking_private.dispatch_is_past(j, b) as past) state
  where j.id = p_job;
$$;

create or replace function booking_private.admin_vehicle_revision(p_id uuid, p_data jsonb, p_lock boolean)
returns jsonb language plpgsql set search_path = '' as $$
declare
  booking public.bookings;
  saved jsonb;
  spaces integer;
begin
  select * into booking from public.bookings where id = p_id;
  if booking.legacy_booking_id is not null and (
    booking.status <> 'confirmed' or not exists (
      select 1 from public.legacy_import_batches where id=booking.legacy_batch_id and version>=40
    ) or exists (
      select 1 from public.shuttle_jobs where booking_id=p_id and legacy_review_state in ('historical','unverified')
    )
  ) then return null; end if;
  if booking.status in ('draft','pending_confirmation') then
    select quote into saved from public.booking_price_snapshots where booking_id = p_id order by revision desc limit 1;
    if saved->>'shuttlePricingPending' = 'true' then
      spaces := jsonb_array_length(p_data->'vehicles');
      if (booking.parking_type, booking.parking_start_at, booking.parking_end_at, (saved->>'spaces')::integer)
        is not distinct from ((p_data->>'type')::public.parking_type, (p_data->>'start')::timestamptz,
          (p_data->>'end')::timestamptz, spaces) then return null; end if;
      return booking_private.parking_request_quote((p_data->>'type')::public.parking_type,
        (p_data->>'start')::timestamptz, (p_data->>'end')::timestamptz, spaces, p_lock)
        || '{"shuttlePricingPending":true}'::jsonb;
    end if;
  end if;
  return booking_private.regular_vehicle_revision(p_id, p_data, p_lock);
end;
$$;

create or replace function public.admin_list_payments(p_from date, p_to date, p_method text, p_status text, p_booking text, p_page integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return (
    with matching as (
      select p.id, p.payment_date, p.created_at, b.reference as booking_reference
      from public.payments p join public.bookings b on b.id = p.booking_id
      where (p_from is null or p.payment_date >= p_from)
        and (p_to is null or p.payment_date <= p_to)
        and (p_method is null or p.method::text = p_method)
        and (p_status is null or p.verification_status::text = p_status)
        and (p_booking is null or b.id::text = p_booking or strpos(lower(coalesce(b.reference, '')), lower(p_booking)) > 0
          or strpos(lower(coalesce(b.previous_reference, '')), lower(p_booking)) > 0
          or strpos(lower(coalesce(b.legacy_booking_id, '')), lower(p_booking)) > 0
          or booking_private.matches_reference_alias(b.id, p_booking))
    ), page as (
      select * from matching order by payment_date desc nulls last, created_at desc, id
      limit 25 offset ((greatest(1, least(1000000, coalesce(p_page, 1))) - 1) * 25)
    )
    select jsonb_build_object('total', (select count(*) from matching),
      'records', coalesce((select jsonb_agg(
        booking_private.payment_record(p) || jsonb_build_object('booking_reference', page.booking_reference)
        order by page.payment_date desc nulls last, page.created_at desc, page.id
      ) from page join public.payments p on p.id = page.id), '[]'::jsonb))
  );
end;
$$;

create or replace function public.generate_booking_reference()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  candidate text;
  owns_alias boolean := false;
begin
  if new.reference is not null or new.previous_reference is not null then
    raise exception 'Booking references are assigned by the database' using errcode = '23514';
  end if;
  if new.legacy_booking_id is not null and (booking_private.legacy_reference_number(new.legacy_booking_id) is null
    or booking_private.legacy_reference_number(new.legacy_booking_id) > 9223372036854775807) then
    raise exception 'Invalid legacy booking reference' using errcode = '23514';
  end if;
  if new.legacy_booking_id ~ '^AVP-[0-9]{6,}$' then
    insert into booking_private.booking_reference_claims(reference, booking_id) values (new.legacy_booking_id, new.id)
    on conflict (reference) do nothing;
    owns_alias := found;
    if not owns_alias and not (
      exists(select 1 from public.legacy_import_batches where id=new.legacy_batch_id and version>=40)
      and booking_private.retired_legacy_alias(new.legacy_booking_id)
    ) then raise exception 'Legacy booking number is already reserved' using errcode='23505'; end if;
  end if;
  loop
    candidate := booking_private.format_booking_reference(nextval('public.booking_reference_seq'));
    if owns_alias and candidate = new.legacy_booking_id then exit; end if;
    insert into booking_private.booking_reference_claims(reference, booking_id) values (candidate, new.id)
    on conflict (reference) do nothing;
    exit when found;
  end loop;
  new.reference := candidate;
  return new;
end;
$$;
