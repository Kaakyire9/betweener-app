-- Synthetic data only, in a disposable schema-only database.
\set ON_ERROR_STOP on
begin;

do $$
declare signature text;
begin
  foreach signature in array array[
    'public.trg_refresh_profile_visibility_entitlements_from_boosts()',
    'public.trg_refresh_profile_visibility_entitlements_from_profiles()',
    'public.trg_refresh_profile_visibility_entitlements_from_subscriptions()'
  ] loop
    if has_function_privilege('anon', signature, 'EXECUTE')
      or has_function_privilege('authenticated', signature, 'EXECUTE') then
      raise exception 'client can execute trigger function %', signature;
    end if;
    if not has_function_privilege('service_role', signature, 'EXECUTE') then
      raise exception 'service role grant lost for %', signature;
    end if;
  end loop;
end;
$$;

-- A normal authenticated profile update must still reach the SECURITY DEFINER
-- trigger even though the client cannot call the trigger function directly.
update public.profile_visibility_entitlements
set refreshed_at = '2000-01-01 00:00:00+00'
where profile_id = 'e0120000-0000-4000-8000-000000000003';

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000003', true);
update public.profiles
set full_name = full_name || ' trigger flow'
where user_id = 'e0110000-0000-4000-8000-000000000003';
reset role;

do $$
begin
  if not exists (
    select 1 from public.profile_visibility_entitlements
    where profile_id = 'e0120000-0000-4000-8000-000000000003'
      and refreshed_at > '2000-01-01 00:00:00+00'
  ) then
    raise exception 'authenticated profile update did not refresh visibility entitlement';
  end if;
end;
$$;

-- Service-owned subscription and boost writes must retain their trigger-driven
-- entitlement updates.
set local role service_role;
insert into public.subscriptions(id, user_id, type, ends_at)
values (
  'e0160000-0000-4000-8000-000000000001',
  'e0110000-0000-4000-8000-000000000003',
  'GOLD', now() + interval '1 day'
);
insert into public.profile_boosts(id, user_id, ends_at, boost_type)
values (
  'e0170000-0000-4000-8000-000000000001',
  'e0120000-0000-4000-8000-000000000003',
  now() + interval '1 day', 'smart'
);
reset role;

do $$
begin
  if not exists (
    select 1 from public.profile_visibility_entitlements
    where profile_id = 'e0120000-0000-4000-8000-000000000003'
      and premium_plan = 'GOLD'
      and premium_rank = 2
      and has_active_boost
      and boost_type = 'smart'
  ) then
    raise exception 'service subscription/boost triggers did not refresh entitlement';
  end if;
end;
$$;

set local role authenticated;
do $$
begin
  begin
    perform public.trg_refresh_profile_visibility_entitlements_from_profiles();
    raise exception 'authenticated direct trigger-function call succeeded';
  exception when insufficient_privilege then null;
  end;
end;
$$;
reset role;

set local role anon;
do $$
begin
  begin
    perform public.trg_refresh_profile_visibility_entitlements_from_boosts();
    raise exception 'anonymous direct trigger-function call succeeded';
  exception when insufficient_privilege then null;
  end;
end;
$$;
reset role;

select 'profile_visibility_trigger_function_production_containment: PASS';
rollback;
