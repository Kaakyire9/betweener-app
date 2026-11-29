-- Standalone production containment for the legacy phone verification surface.
-- Edge verification routes use service_role; supported clients retain only the
-- owner-scoped status read and the two authenticated compatibility RPCs.

begin;

do $guard$
declare
  observed_policies text[];
  expected_policies constant text[] := array[
    'Admins can update phone verifications',
    'Admins can view all phone verifications',
    'Users can insert their own phone verifications',
    'Users can update their own phone verifications',
    'Users can view their own phone verifications',
    'phone_verifications_select_owner'
  ]::text[];
begin
  if to_regclass('public.phone_verifications') is null then
    raise exception 'PHONE_VERIFICATIONS_TABLE_MISSING';
  end if;

  if to_regprocedure('public.rpc_get_phone_verification_status()') is null
     or to_regprocedure('public.rpc_link_phone_verification(text)') is null
     or to_regprocedure('public.cleanup_phone_verifications_orphans()') is null then
    raise exception 'PHONE_VERIFICATIONS_API_DRIFT';
  end if;

  select coalesce(array_agg(policyname order by policyname), array[]::text[])
  into observed_policies
  from pg_policies
  where schemaname = 'public' and tablename = 'phone_verifications';

  if observed_policies is distinct from expected_policies then
    raise exception 'PHONE_VERIFICATIONS_POLICY_DRIFT: %', observed_policies;
  end if;
end
$guard$;

drop policy "Admins can update phone verifications" on public.phone_verifications;
drop policy "Admins can view all phone verifications" on public.phone_verifications;
drop policy "Users can insert their own phone verifications" on public.phone_verifications;
drop policy "Users can update their own phone verifications" on public.phone_verifications;
drop policy "Users can view their own phone verifications" on public.phone_verifications;
drop policy phone_verifications_select_owner on public.phone_verifications;

revoke all privileges on table public.phone_verifications from public, anon, authenticated;

grant select (
  user_id,
  phone_number,
  status,
  is_verified,
  verified_at
) on table public.phone_verifications to authenticated;

create policy phone_verifications_select_owner
on public.phone_verifications
for select
to authenticated
using (user_id = (select auth.uid()));

revoke all on function public.cleanup_phone_verifications_orphans()
from public, anon, authenticated;
grant execute on function public.cleanup_phone_verifications_orphans()
to service_role;

revoke all on function public.rpc_get_phone_verification_status()
from public, anon;
grant execute on function public.rpc_get_phone_verification_status()
to authenticated, service_role;

revoke all on function public.rpc_link_phone_verification(text)
from public, anon;
grant execute on function public.rpc_link_phone_verification(text)
to authenticated, service_role;

commit;
