begin;

-- Production-only containment for three trigger functions. Clients mutate the
-- underlying tables through their existing policies; PostgreSQL invokes these
-- functions through the exact reviewed triggers below. Refuse to alter grants
-- if the production definitions, ACLs, or bindings have drifted.
do $guard$
declare
  target record;
  function_oid oid;
  actual_execute_grantees text[];
  binding_count integer;
begin
  for target in
    select *
    from (values
      ('public.trg_refresh_profile_visibility_entitlements_from_boosts()',
        '9a49ec160175d1fbfa7538455fe0b111ea457eb7159c5eb7437854ded0c31bf4',
        'vibes_v4_refresh_visibility_from_boosts',
        'profile_boosts'),
      ('public.trg_refresh_profile_visibility_entitlements_from_profiles()',
        '81d89b026684da6ee3adc691a236b5d27954762c90653f02c83f3afa309c507a',
        'vibes_v4_refresh_visibility_from_profiles',
        'profiles'),
      ('public.trg_refresh_profile_visibility_entitlements_from_subscriptions()',
        'b7e98d18b2c2eaa6d46255d02f1fe7bc44986764bd558ac28ff9a08a065a860a',
        'vibes_v4_refresh_visibility_from_subscriptions',
        'subscriptions')
    ) expected(signature, normalized_body_sha256, trigger_name, table_name)
  loop
    function_oid := to_regprocedure(target.signature)::oid;
    if function_oid is null then
      raise exception 'profile visibility trigger containment refused: missing %', target.signature;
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
          = target.normalized_body_sha256
    ) then
      raise exception 'profile visibility trigger containment refused: definition metadata drifted for %',
        target.signature;
    end if;

    select array_agg(coalesce(grantee_role.rolname, 'PUBLIC')
      order by coalesce(grantee_role.rolname, 'PUBLIC'))
      into actual_execute_grantees
    from pg_proc p
    cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
    left join pg_roles grantee_role on grantee_role.oid = acl.grantee
    where p.oid = function_oid
      and acl.privilege_type = 'EXECUTE';

    if actual_execute_grantees is distinct from
      array['anon','authenticated','postgres','service_role']::text[] then
      raise exception 'profile visibility trigger containment refused: ACL drifted for %', target.signature;
    end if;

    select count(*)
      into binding_count
    from pg_trigger trigger_row
    join pg_class table_row on table_row.oid = trigger_row.tgrelid
    join pg_namespace table_schema on table_schema.oid = table_row.relnamespace
    where trigger_row.tgfoid = function_oid
      and not trigger_row.tgisinternal;

    if binding_count <> 1 or not exists (
      select 1
      from pg_trigger trigger_row
      join pg_class table_row on table_row.oid = trigger_row.tgrelid
      join pg_namespace table_schema on table_schema.oid = table_row.relnamespace
      where trigger_row.tgfoid = function_oid
        and not trigger_row.tgisinternal
        and trigger_row.tgname = target.trigger_name
        and table_schema.nspname = 'public'
        and table_row.relname = target.table_name
        and trigger_row.tgenabled = 'O'
        and trigger_row.tgtype = 29
        and trigger_row.tgattr::text = ''
        and trigger_row.tgqual is null
    ) then
      raise exception 'profile visibility trigger containment refused: trigger binding drifted for %',
        target.signature;
    end if;
  end loop;
end
$guard$;

revoke execute on function
  public.trg_refresh_profile_visibility_entitlements_from_boosts(),
  public.trg_refresh_profile_visibility_entitlements_from_profiles(),
  public.trg_refresh_profile_visibility_entitlements_from_subscriptions()
from public, anon, authenticated;

commit;
