-- Disposable schema-only database; synthetic users are seeded by the runner.
-- This regression documents why existing role and join data cannot be trusted
-- to award Circle ownership. It does not attempt a hosted exploit.
\set ON_ERROR_STOP on
begin;
insert into public.circles(id, name, status, created_by_profile_id, created_by_user_id)
values ('eb000000-0000-4000-8000-000000000001', 'Synthetic circle', 'approved',
        'e0120000-0000-4000-8000-000000000001', 'e0110000-0000-4000-8000-000000000001');
insert into public.circle_members(circle_id, profile_id, user_id, role, status, joined_at)
values ('eb000000-0000-4000-8000-000000000001', 'e0120000-0000-4000-8000-000000000002',
        'e0110000-0000-4000-8000-000000000002', 'member', 'active', '2026-01-01Z');

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000002', true);
update public.circle_members set role='admin', joined_at='2000-01-01Z'
where circle_id='eb000000-0000-4000-8000-000000000001'
  and profile_id='e0120000-0000-4000-8000-000000000002';
reset role;
do $$
begin
  if not exists (select 1 from public.circle_members
    where circle_id='eb000000-0000-4000-8000-000000000001'
      and profile_id='e0120000-0000-4000-8000-000000000002'
      and role='admin' and joined_at='2000-01-01Z') then
    raise exception 'expected legacy self-edit was blocked in this catalog; re-evaluate the finding';
  end if;
end;
$$;
rollback;
