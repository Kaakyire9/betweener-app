-- Catalog-only post-apply verification. This query reads no verification rows.
with functions as (
  select
    p.proname,
    p.prosecdef,
    p.proconfig,
    md5(replace(p.prosrc, chr(13), '')) as body_md5
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname in (
      'bump_phone_verifications_updated_at',
      'phone_verifications_set_verified_flag'
    )
    and pg_get_function_identity_arguments(p.oid) = ''
), checks(name, passed) as (
  values
    (
      'function_bodies_preserved',
      (select coalesce(array_agg(body_md5 order by proname), array[]::text[]) from functions)
        = array[
            '301a884953d37769916294bb60562e05',
            '931281cc2029fe41ffee15ed3fd4766d'
          ]::text[]
    ),
    (
      'security_modes_preserved',
      (select not prosecdef from functions where proname = 'bump_phone_verifications_updated_at')
      and (select prosecdef from functions where proname = 'phone_verifications_set_verified_flag')
    ),
    (
      'trusted_search_paths',
      (select proconfig = array['search_path=pg_catalog']::text[]
       from functions where proname = 'bump_phone_verifications_updated_at')
      and (select proconfig = array['search_path=pg_catalog']::text[]
           from functions where proname = 'phone_verifications_set_verified_flag')
    ),
    (
      'public_execute_removed',
      not has_function_privilege('public', 'public.bump_phone_verifications_updated_at()', 'EXECUTE')
      and not has_function_privilege('public', 'public.phone_verifications_set_verified_flag()', 'EXECUTE')
    ),
    (
      'anon_execute_removed',
      not has_function_privilege('anon', 'public.bump_phone_verifications_updated_at()', 'EXECUTE')
      and not has_function_privilege('anon', 'public.phone_verifications_set_verified_flag()', 'EXECUTE')
    ),
    (
      'authenticated_execute_removed',
      not has_function_privilege('authenticated', 'public.bump_phone_verifications_updated_at()', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.phone_verifications_set_verified_flag()', 'EXECUTE')
    ),
    (
      'service_trigger_flow_preserved',
      has_function_privilege('service_role', 'public.bump_phone_verifications_updated_at()', 'EXECUTE')
      and has_function_privilege('service_role', 'public.phone_verifications_set_verified_flag()', 'EXECUTE')
    ),
    (
      'trigger_wiring_preserved',
      (select coalesce(array_agg(md5(pg_get_triggerdef(t.oid, true)) order by t.tgname), array[]::text[])
       from pg_trigger t
       join pg_class table_class on table_class.oid = t.tgrelid
       join pg_namespace table_namespace on table_namespace.oid = table_class.relnamespace
       where table_namespace.nspname = 'public'
         and table_class.relname = 'phone_verifications'
         and not t.tgisinternal
         and t.tgenabled = 'O'
         and t.tgname in ('phone_verifications_set_verified_flag', 'set_timestamp_phone_verifications'))
        = array[
            '68402d99ecb3fd81194d8a1785cba09a',
            '48f4cd02c0ed25c6867895682641cef6'
          ]::text[]
    )
)
select name, passed
from checks
order by name;
