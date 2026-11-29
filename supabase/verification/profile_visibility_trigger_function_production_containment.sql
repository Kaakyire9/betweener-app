-- Catalog-only verifier. This does not invoke a function or inspect app rows.
do $verify$
declare
  target record;
  function_oid oid;
  binding_count integer;
begin
  for target in
    select *
    from (values
      ('public.trg_refresh_profile_visibility_entitlements_from_boosts()',
        'vibes_v4_refresh_visibility_from_boosts', 'profile_boosts'),
      ('public.trg_refresh_profile_visibility_entitlements_from_profiles()',
        'vibes_v4_refresh_visibility_from_profiles', 'profiles'),
      ('public.trg_refresh_profile_visibility_entitlements_from_subscriptions()',
        'vibes_v4_refresh_visibility_from_subscriptions', 'subscriptions')
    ) expected(signature, trigger_name, table_name)
  loop
    function_oid := to_regprocedure(target.signature)::oid;
    if function_oid is null then
      raise exception 'missing contained trigger function %', target.signature;
    end if;
    if has_function_privilege('anon', function_oid, 'EXECUTE')
      or has_function_privilege('authenticated', function_oid, 'EXECUTE') then
      raise exception 'client role can still execute %', target.signature;
    end if;
    if not has_function_privilege('service_role', function_oid, 'EXECUTE') then
      raise exception 'service role lost execution on %', target.signature;
    end if;

    select count(*)
      into binding_count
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
      and trigger_row.tgqual is null;

    if binding_count <> 1 then
      raise exception 'exact enabled trigger binding was not preserved for %', target.signature;
    end if;
  end loop;
end
$verify$;

select 'profile_visibility_trigger_function_production_containment: PASS' as result;
