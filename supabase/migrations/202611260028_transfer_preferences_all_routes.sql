create or replace function booking_private.validate_shuttle_transfer(
  p_route uuid, p_direction public.shuttle_job_type, p_preference text
)
returns void language plpgsql stable set search_path = '' as $$
begin
  if p_preference is null or p_preference not in (
    'together', case p_direction when 'departure' then 'airport_dropoff_first' else 'car_collection_first' end
  ) then
    raise exception 'Choose a valid transfer arrangement for this shuttle' using errcode = 'TR001';
  end if;
end;
$$;

drop trigger guard_airport_transfer_route on public.shuttle_routes;
drop function booking_private.guard_airport_transfer_route();
alter table public.shuttle_routes drop column airport_transfer_options;
