-- Catalog-only evidence on the disposable staging-shaped baseline.
\set ON_ERROR_STOP on
begin;
set local search_path = public, extensions, pg_catalog;
select plan(5);

select ok(
  (select relrowsecurity from pg_class where oid = 'public.push_tokens'::regclass),
  'baseline push registration already has row-level security'
);

select ok(
  has_table_privilege('authenticated', 'public.push_tokens', 'INSERT')
  and has_table_privilege('authenticated', 'public.push_tokens', 'UPDATE'),
  'baseline authenticated role inherits direct table writes'
);

select is(
  (select count(*) from unnest(array[
    'app_environment', 'application_id', 'expo_project_id', 'installation_id',
    'provenance_status', 'verified_at', 'quarantined_at', 'quarantine_reason'
  ]) as fields(name)
  where has_column_privilege('authenticated', 'public.push_tokens', name, 'INSERT')
    and has_column_privilege('authenticated', 'public.push_tokens', name, 'UPDATE')),
  8::bigint,
  'all eight authoritative provenance columns are directly writable under baseline grants'
);

select is(
  (select count(distinct polcmd)
   from pg_policy
   where polrelid = 'public.push_tokens'::regclass
     and polpermissive
     and polcmd in ('a', 'w')
     and pg_get_expr(polwithcheck, polrelid) = '(auth.uid() = user_id)'
     and (polcmd = 'a' or pg_get_expr(polqual, polrelid) = '(auth.uid() = user_id)')),
  2::bigint,
  'baseline permissive write policies constrain row ownership only'
);

select ok(
  has_function_privilege('authenticated', 'public.upsert_push_token_v2(uuid,text,text,text,text,text,text,uuid,uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.upsert_push_token(uuid,text,text,text,text)', 'EXECUTE'),
  'staging baseline already admits v2 and denies the legacy registration RPC'
);

select * from finish();
rollback;
