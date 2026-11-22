alter type public.payment_method add value if not exists 'e_wallet';
alter type public.payment_method add value if not exists 'other';

alter table public.bookings
  add column total_amount_myr numeric(12,2) check (total_amount_myr >= 0),
  add column payment_total_reason text;

alter table public.payments
  add column payment_date date,
  add column kind text not null default 'payment' check (kind in ('payment', 'deposit', 'refund', 'reversal')),
  add column reverses_payment_id uuid references public.payments(id) on delete restrict,
  add column recorded_by uuid references public.user_profiles(id) on delete restrict,
  add constraint payments_reversal_link check ((kind = 'reversal') = (reverses_payment_id is not null));

update public.payments set payment_date = (created_at at time zone 'Asia/Kuala_Lumpur')::date;
alter table public.payments alter column payment_date set not null,
  alter column payment_date set default ((now() at time zone 'Asia/Kuala_Lumpur')::date);

create unique index payments_one_reversal_idx on public.payments (reverses_payment_id) where kind = 'reversal';
create index payments_payment_date_idx on public.payments (payment_date desc, id);
create index audit_logs_payments_booking_idx on public.audit_logs (booking_id, created_at desc)
  where table_name = 'payments';

drop policy "admins manage payments" on public.payments;
create policy "admins read payments" on public.payments for select to authenticated using (public.is_admin());
revoke insert, update, delete, truncate on public.payments from public, anon, authenticated;

alter policy "customers insert own bookings" on public.bookings with check (
  public.current_profile_role() = 'customer' and customer_profile_id = auth.uid()
  and status = 'draft' and submission_key is null and submission_digest is null
  and guest_name is null and guest_phone is null and guest_email is null
  and terms_accepted_at is null and terms_version is null and created_by_staff is null
  and checked_in_at is null and checked_out_at is null and rejected_at is null
  and total_amount_myr is null and payment_total_reason is null
);

create trigger payments_audit after insert or update on public.payments
  for each row execute function booking_private.audit_booking_change();

create function booking_private.parse_myr(p_value text, p_allow_zero boolean)
returns numeric language plpgsql immutable set search_path = '' as $$
declare v_amount numeric;
begin
  if p_value is null or p_value !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$' then
    raise exception 'Invalid MYR amount' using errcode = 'PM001';
  end if;
  v_amount := p_value::numeric(12,2);
  if not p_allow_zero and v_amount = 0 then raise exception 'Amount must be positive' using errcode = 'PM001'; end if;
  return v_amount;
end;
$$;

-- Verified reversals neutralize the original entry for calculations. Both rows stay in the ledger.
create function booking_private.payment_totals(p_booking uuid)
returns table (received numeric, refunded numeric)
language sql stable set search_path = '' as $$
  select coalesce(sum(p.amount) filter (where p.kind in ('payment', 'deposit')), 0)::numeric(30,2),
    coalesce(sum(p.amount) filter (where p.kind = 'refund'), 0)::numeric(30,2)
  from public.payments p
  where p.booking_id = p_booking and p.verification_status = 'verified' and p.kind <> 'reversal'
    and not exists (select 1 from public.payments r where r.reverses_payment_id = p.id and r.kind = 'reversal'
      and r.verification_status = 'verified');
$$;

create function booking_private.financial_state(p_due numeric, p_received numeric, p_refunded numeric)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_received = p_refunded and p_refunded > 0 then 'refunded'
    when p_due is not null and p_received - p_refunded >= p_due then 'paid'
    when p_received > p_refunded then 'partially_paid'
    else 'pending' end;
$$;

create or replace function booking_private.payment_status(p_id uuid)
returns text language sql stable set search_path = '' as $$
  select booking_private.financial_state(b.total_amount_myr, t.received, t.refunded)
  from public.bookings b cross join lateral booking_private.payment_totals(b.id) t where b.id = p_id;
$$;

-- The booking row serializes all competing changes to the same financial ledger.
create function booking_private.lock_payment_booking(p_booking uuid)
returns public.bookings language plpgsql set search_path = '' as $$
declare v_booking public.bookings;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  select * into v_booking from public.bookings b where b.id = p_booking for update;
  if not found then raise exception 'Booking not found' using errcode = 'PM002'; end if;
  return v_booking;
end;
$$;

create function public.admin_set_booking_total(p_booking uuid, p_amount text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_booking public.bookings; v_amount numeric;
begin
  v_booking := booking_private.lock_payment_booking(p_booking);
  v_amount := booking_private.parse_myr(p_amount, true);
  if v_booking.total_amount_myr is not distinct from v_amount then return; end if;
  if coalesce(length(btrim(p_reason)), 0) > 500
    or (v_booking.total_amount_myr is not null and coalesce(length(btrim(p_reason)), 0) = 0) then
    raise exception 'Provide a reason for changing the booking total' using errcode = 'PM003';
  end if;
  update public.bookings set total_amount_myr = v_amount, payment_total_reason = nullif(btrim(p_reason), '')
  where id = p_booking;
end;
$$;

create function public.admin_record_payment(
  p_id uuid, p_booking uuid, p_kind text, p_amount text, p_method public.payment_method,
  p_date date, p_reference text, p_remarks text
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_amount numeric; v_existing public.payments; v_net numeric;
begin
  perform booking_private.lock_payment_booking(p_booking);
  v_amount := booking_private.parse_myr(p_amount, false);
  if p_id is null or p_kind is null or p_kind not in ('payment', 'deposit', 'refund')
    or p_method is null or p_method::text not in ('bank_transfer', 'cash', 'online_transfer', 'e_wallet', 'other')
    or p_date is null or p_date > (now() at time zone 'Asia/Kuala_Lumpur')::date
    or coalesce(length(btrim(p_reference)), 0) > 120 or coalesce(length(btrim(p_remarks)), 0) > 1000 then
    raise exception 'Invalid payment record' using errcode = 'PM003';
  end if;
  select * into v_existing from public.payments where id = p_id;
  if found then
    if v_existing.booking_id = p_booking and v_existing.kind = p_kind and v_existing.amount = v_amount
      and v_existing.method = p_method and v_existing.payment_date = p_date
      and v_existing.reference is not distinct from nullif(btrim(p_reference), '')
      and v_existing.notes is not distinct from nullif(btrim(p_remarks), '') then return p_id; end if;
    raise exception 'Payment request has already been used' using errcode = 'PM006';
  end if;
  if p_kind = 'refund' then
    select received - refunded into v_net from booking_private.payment_totals(p_booking);
    if v_amount > v_net then raise exception 'Refund exceeds the verified funds available' using errcode = 'PM004'; end if;
  end if;
  insert into public.payments (id, booking_id, kind, amount, method, payment_date, reference, notes, recorded_by)
  values (p_id, p_booking, p_kind, v_amount, p_method, p_date, nullif(btrim(p_reference), ''), nullif(btrim(p_remarks), ''), auth.uid());
  return p_id;
end;
$$;

create function public.admin_review_payment(p_booking uuid, p_id uuid, p_decision text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_payment public.payments; v_net numeric;
begin
  perform booking_private.lock_payment_booking(p_booking);
  select * into v_payment from public.payments where id = p_id and booking_id = p_booking;
  if not found then raise exception 'Payment not found' using errcode = 'PM002'; end if;
  if v_payment.verification_status <> 'unverified' or v_payment.kind = 'reversal' then
    raise exception 'This payment has already been reviewed' using errcode = 'PM005';
  end if;
  if p_decision is null or p_decision not in ('verified', 'rejected')
    or coalesce(length(btrim(p_reason)), 0) > 500
    or (p_decision = 'rejected' and coalesce(length(btrim(p_reason)), 0) = 0) then
    raise exception 'Invalid review' using errcode = 'PM003';
  end if;
  if p_decision = 'verified' and v_payment.kind = 'refund' then
    select received - refunded into v_net from booking_private.payment_totals(p_booking);
    if v_payment.amount > v_net then raise exception 'Refund exceeds the verified funds available' using errcode = 'PM004'; end if;
  end if;
  update public.payments set verification_status = p_decision::public.payment_verification_status,
    verified_by = case when p_decision = 'verified' then auth.uid() else null end,
    verified_at = case when p_decision = 'verified' then now() else null end
    where id = p_id;
  if p_decision = 'rejected' then
    -- Preserve the original remarks while recording who rejected it, when and why.
    insert into public.audit_logs (actor_profile_id, booking_id, table_name, record_id, action, new_data)
    values (auth.uid(), p_booking, 'payments', p_id::text, 'update', jsonb_build_object('review_reason', btrim(p_reason), 'decision', 'rejected'));
  end if;
end;
$$;

create function public.admin_reverse_payment(p_booking uuid, p_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_payment public.payments; v_net numeric;
begin
  perform booking_private.lock_payment_booking(p_booking);
  if coalesce(length(btrim(p_reason)), 0) not between 1 and 500 then
    raise exception 'Provide a reversal reason' using errcode = 'PM003';
  end if;
  select * into v_payment from public.payments where id = p_id and booking_id = p_booking;
  if not found then raise exception 'Payment not found' using errcode = 'PM002'; end if;
  if v_payment.verification_status <> 'verified' or v_payment.kind = 'reversal'
    or exists (select 1 from public.payments where reverses_payment_id = p_id) then
    raise exception 'This payment cannot be reversed' using errcode = 'PM005';
  end if;
  if v_payment.kind <> 'refund' then
    select received - refunded into v_net from booking_private.payment_totals(p_booking);
    if v_payment.amount > v_net then
      raise exception 'Reversal would leave verified refunds larger than verified receipts' using errcode = 'PM004';
    end if;
  end if;
  insert into public.payments (booking_id, kind, amount, method, reverses_payment_id, notes, recorded_by,
    verification_status, verified_by, verified_at)
  values (p_booking, 'reversal', v_payment.amount, v_payment.method, p_id, btrim(p_reason), auth.uid(),
    'verified', auth.uid(), now());
end;
$$;

create function booking_private.payment_record(p public.payments)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p.id, 'booking_id', p.booking_id, 'kind', p.kind, 'amount', p.amount::text,
    'method', p.method, 'payment_date', p.payment_date, 'reference', p.reference, 'remarks', p.notes,
    'verification_status', p.verification_status, 'verified_by', p.verified_by, 'verified_at', p.verified_at,
    'verifier_name', (select full_name from public.user_profiles where id = p.verified_by),
    'reverses_payment_id', p.reverses_payment_id,
    'is_reversed', exists (select 1 from public.payments r where r.reverses_payment_id = p.id and r.kind = 'reversal')
  );
$$;

create function public.admin_booking_payments(p_booking uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return (
    select jsonb_build_object(
      'total', b.total_amount_myr::text,
      'received', t.received::text, 'refunded', t.refunded::text, 'net', (t.received - t.refunded)::text,
      'balance', case when b.total_amount_myr is not null then greatest(0, b.total_amount_myr - t.received + t.refunded)::numeric(30,2)::text end,
      'credit', case when b.total_amount_myr is not null then greatest(0, t.received - t.refunded - b.total_amount_myr)::numeric(30,2)::text end,
      'state', booking_private.financial_state(b.total_amount_myr, t.received, t.refunded),
      'records', coalesce((select jsonb_agg(booking_private.payment_record(p) order by
        p.payment_date desc, p.created_at desc, p.id) from public.payments p where p.booking_id = b.id), '[]'::jsonb)
    )
    from public.bookings b cross join lateral booking_private.payment_totals(b.id) t where b.id = p_booking
  );
end;
$$;

create function public.admin_list_payments(p_from date, p_to date, p_method text, p_status text, p_booking text, p_page integer)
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
        and (p_booking is null or b.id::text = p_booking or strpos(lower(coalesce(b.reference, '')), lower(p_booking)) > 0)
    ), page as (
      select * from matching order by payment_date desc, created_at desc, id
      limit 25 offset ((greatest(1, least(1000000, coalesce(p_page, 1))) - 1) * 25)
    )
    select jsonb_build_object('total', (select count(*) from matching),
      'records', coalesce((select jsonb_agg(
        booking_private.payment_record(p) || jsonb_build_object('booking_reference', page.booking_reference)
        order by page.payment_date desc, page.created_at desc, page.id
      ) from page join public.payments p on p.id = page.id), '[]'::jsonb))
  );
end;
$$;

create function public.admin_outstanding_balances()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return (
    with outstanding as (
      select b.id, b.reference, b.created_at,
        coalesce(b.guest_name, p.full_name) as customer,
        (b.total_amount_myr - t.received + t.refunded)::numeric(30,2) as balance
      from public.bookings b
      left join public.user_profiles p on p.id = b.customer_profile_id
      cross join lateral booking_private.payment_totals(b.id) t
      where b.total_amount_myr > t.received - t.refunded
    ), recent as (
      select * from outstanding order by created_at desc, id limit 8
    )
    select jsonb_build_object(
      'total', coalesce((select sum(balance) from outstanding), 0)::numeric(30,2)::text,
      'count', (select count(*) from outstanding),
      'records', coalesce((select jsonb_agg(jsonb_build_object(
        'id', id, 'reference', reference, 'customer', customer, 'balance', balance::text
      ) order by created_at desc, id) from recent), '[]'::jsonb)
    )
  );
end;
$$;

revoke all on function public.admin_set_booking_total(uuid, text, text),
  public.admin_record_payment(uuid, uuid, text, text, public.payment_method, date, text, text),
  public.admin_review_payment(uuid, uuid, text, text), public.admin_reverse_payment(uuid, uuid, text),
  public.admin_booking_payments(uuid), public.admin_list_payments(date, date, text, text, text, integer),
  public.admin_outstanding_balances() from public, anon, authenticated;

grant execute on function public.admin_set_booking_total(uuid, text, text),
  public.admin_record_payment(uuid, uuid, text, text, public.payment_method, date, text, text),
  public.admin_review_payment(uuid, uuid, text, text), public.admin_reverse_payment(uuid, uuid, text),
  public.admin_booking_payments(uuid), public.admin_list_payments(date, date, text, text, text, integer),
  public.admin_outstanding_balances() to authenticated;
