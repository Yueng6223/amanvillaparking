-- Run in Supabase SQL Editor and download the results as CSV.
-- Catalog metadata only. No application rows or Auth users are read.

with scope as (
  select oid, nspname as name, nspacl, nspowner
  from pg_namespace where nspname in ('public', 'booking_private')
), relations as (
  select c.*, s.name::text || '.' || c.relname::text as path
  from pg_class c join scope s on s.oid = c.relnamespace
  where c.relkind in ('r', 'p', 'S', 'v', 'm')
    and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass
      and d.objid = c.oid and d.deptype = 'e')
), routines as (
  select p.*, s.name::text || '.' || p.proname::text || '(' || pg_get_function_identity_arguments(p.oid) || ')' as path
  from pg_proc p join scope s on s.oid = p.pronamespace
  where p.prokind in ('f', 'p')
    and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass
      and d.objid = p.oid and d.deptype = 'e')
), objects as (
  select 'schema' as kind, name as object, jsonb_build_object(
    'public_acl', coalesce((select jsonb_agg(privilege_type order by privilege_type)
      from aclexplode(coalesce(nspacl, acldefault('n', nspowner))) where grantee = 0), '[]'::jsonb),
    'anon_usage', has_schema_privilege('anon', oid, 'USAGE'),
    'authenticated_usage', has_schema_privilege('authenticated', oid, 'USAGE'),
    'anon_create', has_schema_privilege('anon', oid, 'CREATE'),
    'authenticated_create', has_schema_privilege('authenticated', oid, 'CREATE')) as definition
  from scope
  union all
  select 'extension', e.extname, jsonb_build_object('schema', n.nspname, 'version', e.extversion)
  from pg_extension e join pg_namespace n on n.oid = e.extnamespace
  where e.extname in ('pgcrypto', 'btree_gist')
  union all
  select 'enum', s.name::text || '.' || t.typname::text, jsonb_agg(e.enumlabel order by e.enumsortorder)
  from pg_type t join scope s on s.oid = t.typnamespace join pg_enum e on e.enumtypid = t.oid
  group by s.name, t.typname
  union all
  select case r.relkind when 'S' then 'sequence' when 'v' then 'view' when 'm' then 'materialized_view' else 'table' end,
    r.path, jsonb_build_object('kind', r.relkind, 'rls', r.relrowsecurity, 'force_rls', r.relforcerowsecurity,
      'definition', case when q.seqrelid is not null then to_jsonb(q) - 'seqrelid' - 'seqtypid'
        || jsonb_build_object('type', format_type(q.seqtypid, null))
        when r.relkind in ('v', 'm') then to_jsonb(pg_get_viewdef(r.oid, false)) end)
  from relations r left join pg_sequence q on q.seqrelid = r.oid
  union all
  select 'column', r.path::text || '.' || a.attname::text, jsonb_build_object(
    'type', format_type(a.atttypid, a.atttypmod), 'not_null', a.attnotnull,
    'identity', a.attidentity, 'generated', a.attgenerated,
    'default', pg_get_expr(d.adbin, d.adrelid, false),
    'collation', case when a.attcollation <> t.typcollation then a.attcollation::regcollation::text end)
  from relations r join pg_attribute a on a.attrelid = r.oid
  join pg_type t on t.oid = a.atttypid
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where r.relkind <> 'S' and a.attnum > 0 and not a.attisdropped
  union all
  select 'constraint', r.path::text || '.' || c.conname::text, jsonb_build_object(
    'definition', pg_get_constraintdef(c.oid, false), 'validated', c.convalidated)
  from relations r join pg_constraint c on c.conrelid = r.oid where c.contype <> 'n'
  union all
  select 'index', r.path::text || '.' || c.relname::text, jsonb_build_object(
    'definition', pg_get_indexdef(c.oid), 'valid', i.indisvalid, 'ready', i.indisready)
  from relations r join pg_index i on i.indrelid = r.oid join pg_class c on c.oid = i.indexrelid
  union all
  select 'trigger', r.path::text || '.' || t.tgname::text, jsonb_build_object(
    'definition', pg_get_triggerdef(t.oid, false), 'enabled', t.tgenabled)
  from relations r join pg_trigger t on t.tgrelid = r.oid where not t.tgisinternal
  union all
  select 'policy', r.path::text || '.' || p.polname::text, jsonb_build_object(
    'command', p.polcmd, 'permissive', p.polpermissive,
    'roles', (select jsonb_agg(case when id = 0 then 'PUBLIC' else pg_get_userbyid(id) end order by
      case when id = 0 then 'PUBLIC' else pg_get_userbyid(id) end) from unnest(p.polroles) as ids(id)),
    'using', pg_get_expr(p.polqual, p.polrelid, false),
    'with_check', pg_get_expr(p.polwithcheck, p.polrelid, false))
  from relations r join pg_policy p on p.polrelid = r.oid
  union all
  select 'routine', path, jsonb_build_object('definition', pg_get_functiondef(oid))
  from routines
  union all
  select 'routine_access', path, jsonb_build_object(
    'public_execute', exists (select 1 from aclexplode(coalesce(proacl, acldefault('f', proowner)))
      where grantee = 0 and privilege_type = 'EXECUTE'),
    'anon_execute', has_function_privilege('anon', oid, 'EXECUTE'),
    'authenticated_execute', has_function_privilege('authenticated', oid, 'EXECUTE'),
    'service_role_execute', has_function_privilege('service_role', oid, 'EXECUTE'))
  from routines
  union all
  select 'relation_access', r.path, jsonb_object_agg(role_name, coalesce(allowed, '[]'::jsonb))
  from relations r
  cross join (values ('anon'), ('authenticated'), ('service_role'), ('PUBLIC')) as roles(role_name)
  cross join lateral (
    select jsonb_agg(privilege order by privilege) as allowed
    from unnest(case when r.relkind = 'S' then array['SELECT','UPDATE','USAGE']
      else array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] end) as privileges(privilege)
    where case when role_name = 'PUBLIC' then exists (
      select 1 from aclexplode(coalesce(r.relacl, acldefault(
        case when r.relkind = 'S' then 's' else 'r' end::"char", r.relowner)))
      where grantee = 0 and privilege_type = privilege)
      when r.relkind = 'S' then has_sequence_privilege(role_name, r.oid, privilege)
      else has_table_privilege(role_name, r.oid, privilege) end
  ) access
  group by r.path
  union all
  select 'column_grant', r.path::text || '.' || a.attname::text, jsonb_agg(jsonb_build_object(
    'grantee', case when g.grantee = 0 then 'PUBLIC' else pg_get_userbyid(g.grantee) end,
    'privilege', g.privilege_type, 'grantable', g.is_grantable)
    order by g.grantee, g.privilege_type, g.is_grantable)
  from relations r join pg_attribute a on a.attrelid = r.oid
  cross join lateral aclexplode(a.attacl) g
  where a.attnum > 0 and not a.attisdropped
  group by r.path, a.attname
)
select kind, object, definition from objects order by kind, object;
