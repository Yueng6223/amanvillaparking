begin;

set local lock_timeout = '5s';
lock table public.bookings, booking_private.booking_reference_claims in share row exclusive mode;

delete from booking_private.booking_reference_claims claim
where not exists (
  select 1 from public.bookings booking where booking.id = claim.booking_id
);

-- New bookings claim their references before the booking row is inserted.
-- Deleting a booking releases its current number and any aliases immediately.
alter table booking_private.booking_reference_claims
  add constraint booking_reference_claims_booking_fk
  foreign key (booking_id) references public.bookings (id)
  on delete cascade deferrable initially deferred;

commit;
