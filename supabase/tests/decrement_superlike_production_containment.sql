-- Synthetic data only, in a disposable schema-only database.
\set ON_ERROR_STOP on
begin;

update public.profiles
set superlikes_left = 3
where id in (
  'e0120000-0000-4000-8000-000000000003',
  'e0120000-0000-4000-8000-000000000004'
);

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000003', true);
do $$
declare
  own_count integer;
  before_other integer;
  after_other integer;
begin
  own_count := public.decrement_superlike('e0120000-0000-4000-8000-000000000003');
  if own_count <> 2 then
    raise exception 'installed-client self decrement returned %', own_count;
  end if;
  if coalesce(current_setting('app.server_managed_update', true), '') <> '' then
    raise exception 'server-managed update capability leaked after successful decrement';
  end if;

  select superlikes_left into before_other from public.profiles
  where id = 'e0120000-0000-4000-8000-000000000004';
  begin
    perform public.decrement_superlike('e0120000-0000-4000-8000-000000000004');
    raise exception 'cross-profile decrement succeeded';
  exception when insufficient_privilege then null;
  end;
  select superlikes_left into after_other from public.profiles
  where id = 'e0120000-0000-4000-8000-000000000004';
  if after_other is distinct from before_other then
    raise exception 'denied cross-profile call changed the target count';
  end if;
  if coalesce(current_setting('app.server_managed_update', true), '') <> '' then
    raise exception 'server-managed update capability leaked after denied decrement';
  end if;
end;
$$;

set local role service_role;
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
begin
  if public.decrement_superlike('e0120000-0000-4000-8000-000000000004') <> 2 then
    raise exception 'service override did not preserve its supported call';
  end if;
end;
$$;

set local role anon;
select set_config('request.jwt.claim.role', 'anon', true);
do $$
begin
  begin
    perform public.decrement_superlike('e0120000-0000-4000-8000-000000000003');
    raise exception 'anonymous decrement succeeded';
  exception when insufficient_privilege then null;
  end;
end;
$$;

reset role;
select set_config('request.jwt.claim.role', 'service_role', true);
update public.profiles set superlikes_left = 0
where id = 'e0120000-0000-4000-8000-000000000003';
set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000003', true);
do $$
begin
  begin
    perform public.decrement_superlike('e0120000-0000-4000-8000-000000000003');
    raise exception 'zero balance did not preserve NO_SUPERLIKES';
  exception when others then
    if sqlerrm <> 'NO_SUPERLIKES' then raise; end if;
  end;
end;
$$;

select 'decrement_superlike_production_containment: PASS';
rollback;
