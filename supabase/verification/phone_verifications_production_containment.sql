-- Catalog-only post-apply verification. This query reads no verification rows.
with checks(name, passed) as (
  values
    (
      'rls_enabled',
      coalesce((
        select class.relrowsecurity
        from pg_class class
        join pg_namespace namespace on namespace.oid = class.relnamespace
        where namespace.nspname = 'public'
          and class.relname = 'phone_verifications'
      ), false)
    ),
    (
      'owner_policy_only',
      (select coalesce(array_agg(policyname::text order by policyname), array[]::text[])
       from pg_policies
       where schemaname = 'public' and tablename = 'phone_verifications')
        = array['phone_verifications_select_owner']::text[]
    ),
    ('anon_table_access_removed',
      not has_table_privilege('anon', 'public.phone_verifications', 'SELECT')
      and not has_table_privilege('anon', 'public.phone_verifications', 'INSERT')
      and not has_table_privilege('anon', 'public.phone_verifications', 'UPDATE')
      and not has_table_privilege('anon', 'public.phone_verifications', 'DELETE')
      and not has_table_privilege('anon', 'public.phone_verifications', 'TRUNCATE')),
    ('authenticated_writes_removed',
      not has_table_privilege('authenticated', 'public.phone_verifications', 'INSERT')
      and not has_table_privilege('authenticated', 'public.phone_verifications', 'UPDATE')
      and not has_table_privilege('authenticated', 'public.phone_verifications', 'DELETE')
      and not has_table_privilege('authenticated', 'public.phone_verifications', 'TRUNCATE')),
    ('authenticated_sensitive_columns_denied',
      not has_column_privilege('authenticated', 'public.phone_verifications', 'verification_sid', 'SELECT')
      and not has_column_privilege('authenticated', 'public.phone_verifications', 'request_ip', 'SELECT')
      and not has_column_privilege('authenticated', 'public.phone_verifications', 'request_user_agent', 'SELECT')),
    ('authenticated_owner_projection_preserved',
      has_column_privilege('authenticated', 'public.phone_verifications', 'user_id', 'SELECT')
      and has_column_privilege('authenticated', 'public.phone_verifications', 'phone_number', 'SELECT')
      and has_column_privilege('authenticated', 'public.phone_verifications', 'status', 'SELECT')
      and has_column_privilege('authenticated', 'public.phone_verifications', 'is_verified', 'SELECT')
      and has_column_privilege('authenticated', 'public.phone_verifications', 'verified_at', 'SELECT')),
    ('service_flow_preserved',
      has_table_privilege('service_role', 'public.phone_verifications', 'SELECT,INSERT,UPDATE,DELETE')),
    ('maintenance_rpc_service_only',
      has_function_privilege('service_role', 'public.cleanup_phone_verifications_orphans()', 'EXECUTE')
      and not has_function_privilege('anon', 'public.cleanup_phone_verifications_orphans()', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.cleanup_phone_verifications_orphans()', 'EXECUTE')),
    ('supported_compatibility_rpcs_preserved',
      has_function_privilege('authenticated', 'public.rpc_get_phone_verification_status()', 'EXECUTE')
      and has_function_privilege('authenticated', 'public.rpc_link_phone_verification(text)', 'EXECUTE')
      and not has_function_privilege('anon', 'public.rpc_get_phone_verification_status()', 'EXECUTE')
      and not has_function_privilege('anon', 'public.rpc_link_phone_verification(text)', 'EXECUTE'))
)
select name, passed
from checks
order by name;
