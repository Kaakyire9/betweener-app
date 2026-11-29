-- Catalog-only verifier. This does not invoke the RPC or inspect profile rows.
do $verify$
declare
  function_oid oid := to_regprocedure('public.decrement_superlike(uuid)')::oid;
begin
  if function_oid is null then
    raise exception 'missing contained decrement_superlike RPC';
  end if;
  if has_function_privilege('anon', function_oid, 'EXECUTE') then
    raise exception 'anonymous role can still execute decrement_superlike';
  end if;
  if not has_function_privilege('authenticated', function_oid, 'EXECUTE')
    or not has_function_privilege('service_role', function_oid, 'EXECUTE') then
    raise exception 'supported decrement_superlike caller lost execution';
  end if;
  if not exists (
    select 1
    from pg_proc p
    join pg_roles owner_role on owner_role.oid = p.proowner
    where p.oid = function_oid
      and owner_role.rolname = 'postgres'
      and p.prosecdef
      and p.proconfig = array['search_path=public, pg_catalog']::text[]
      and encode(extensions.digest(replace(p.prosrc, E'\r\n', E'\n'), 'sha256'), 'hex')
        = '266657718a3f2a7e068c68948902eeee9f7e56ded5e25234bb21deb53a2746d2'
  ) then
    raise exception 'decrement_superlike ownership fence is not installed';
  end if;
end
$verify$;

select 'decrement_superlike_production_containment: PASS' as result;
