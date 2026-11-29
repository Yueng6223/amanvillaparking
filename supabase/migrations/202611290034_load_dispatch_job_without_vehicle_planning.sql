-- Assignment details can open while the optional fleet plan is loading.
create function public.admin_dispatch_job_core(p_job uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return (
    select booking_private.dispatch_entry(j.id) || jsonb_build_object(
      'dispatch_start', i.pickup_at, 'dispatch_end', i.end_at, 'legacy_review_state', j.legacy_review_state,
      'issues', coalesce((
        select jsonb_agg(to_jsonb(report) order by created_at desc, id)
        from (
          select x.id, x.kind, x.description, x.created_at, d.full_name as driver
          from public.shuttle_issues x join public.shuttle_assignments a on a.id = x.assignment_id
          left join public.drivers d on d.id = a.driver_id where a.job_id = j.id
          order by x.created_at desc, x.id limit 30
        ) report
      ), '[]'::jsonb))
    from public.shuttle_jobs j cross join lateral booking_private.dispatch_interval(j) i where j.id = p_job
  );
end;
$$;

revoke all on function public.admin_dispatch_job_core(uuid) from public, anon, authenticated, service_role;
grant execute on function public.admin_dispatch_job_core(uuid) to authenticated;
