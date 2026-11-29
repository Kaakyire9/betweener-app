-- Standalone hardening for the two phone_verifications trigger functions.
-- Their only legitimate callers are the installed table triggers. Preserve the
-- trigger behavior while removing direct client execution and constraining the
-- SECURITY DEFINER function to the trusted pg_catalog namespace.

begin;

do $guard$
declare
  bump_oid oid := to_regprocedure('public.bump_phone_verifications_updated_at()');
  verified_oid oid := to_regprocedure('public.phone_verifications_set_verified_flag()');
  observed_trigger_hashes text[];
  expected_trigger_hashes constant text[] := array[
    '68402d99ecb3fd81194d8a1785cba09a',
    '48f4cd02c0ed25c6867895682641cef6'
  ]::text[];
begin
  if bump_oid is null or verified_oid is null then
    raise exception 'PHONE_VERIFICATION_TRIGGER_FUNCTION_MISSING';
  end if;

  if not exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join pg_roles owner on owner.oid = p.proowner
    join pg_language language on language.oid = p.prolang
    where p.oid = bump_oid
      and n.nspname = 'public'
      and p.proname = 'bump_phone_verifications_updated_at'
      and owner.rolname = 'postgres'
      and language.lanname = 'plpgsql'
      and p.prorettype = 'trigger'::regtype
      and not p.prosecdef
      and p.provolatile = 'v'
      and p.proconfig is null
      and md5(replace(p.prosrc, chr(13), '')) = '301a884953d37769916294bb60562e05'
  ) then
    raise exception 'PHONE_VERIFICATION_TIMESTAMP_FUNCTION_DRIFT';
  end if;

  if not exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join pg_roles owner on owner.oid = p.proowner
    join pg_language language on language.oid = p.prolang
    where p.oid = verified_oid
      and n.nspname = 'public'
      and p.proname = 'phone_verifications_set_verified_flag'
      and owner.rolname = 'postgres'
      and language.lanname = 'plpgsql'
      and p.prorettype = 'trigger'::regtype
      and p.prosecdef
      and p.provolatile = 'v'
      and p.proconfig = array['search_path=public']::text[]
      and md5(replace(p.prosrc, chr(13), '')) = '931281cc2029fe41ffee15ed3fd4766d'
  ) then
    raise exception 'PHONE_VERIFICATION_VERIFIED_FLAG_FUNCTION_DRIFT';
  end if;

  select coalesce(
    array_agg(md5(pg_get_triggerdef(t.oid, true)) order by t.tgname),
    array[]::text[]
  )
  into observed_trigger_hashes
  from pg_trigger t
  join pg_class table_class on table_class.oid = t.tgrelid
  join pg_namespace table_namespace on table_namespace.oid = table_class.relnamespace
  where table_namespace.nspname = 'public'
    and table_class.relname = 'phone_verifications'
    and not t.tgisinternal
    and t.tgenabled = 'O'
    and t.tgfoid in (bump_oid, verified_oid);

  if observed_trigger_hashes is distinct from expected_trigger_hashes then
    raise exception 'PHONE_VERIFICATION_TRIGGER_WIRING_DRIFT: %', observed_trigger_hashes;
  end if;

  if not has_function_privilege('public', bump_oid, 'EXECUTE')
     or not has_function_privilege('anon', bump_oid, 'EXECUTE')
     or not has_function_privilege('authenticated', bump_oid, 'EXECUTE')
     or not has_function_privilege('service_role', bump_oid, 'EXECUTE')
     or not has_function_privilege('public', verified_oid, 'EXECUTE')
     or not has_function_privilege('anon', verified_oid, 'EXECUTE')
     or not has_function_privilege('authenticated', verified_oid, 'EXECUTE')
     or not has_function_privilege('service_role', verified_oid, 'EXECUTE') then
    raise exception 'PHONE_VERIFICATION_TRIGGER_FUNCTION_ACL_DRIFT';
  end if;
end
$guard$;

alter function public.bump_phone_verifications_updated_at()
  set search_path = pg_catalog;
alter function public.phone_verifications_set_verified_flag()
  set search_path = pg_catalog;

revoke all on function public.bump_phone_verifications_updated_at()
from public, anon, authenticated;
revoke all on function public.phone_verifications_set_verified_flag()
from public, anon, authenticated;

grant execute on function public.bump_phone_verifications_updated_at()
to service_role;
grant execute on function public.phone_verifications_set_verified_flag()
to service_role;

commit;
