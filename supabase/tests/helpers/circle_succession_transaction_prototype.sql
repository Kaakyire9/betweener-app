-- Disposable test fixture only. Never apply to staging or production.
-- Access to historical authority requires an independently reviewed snapshot.
create or replace function private.circle_test_succession_snapshot(p_circle uuid)
returns jsonb language sql stable set search_path = pg_catalog, public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'membership_id', m.id, 'profile_id', m.profile_id, 'user_id', m.user_id,
    'role', m.role, 'status', m.status, 'joined_at', m.joined_at,
    'profile_user_id', p.user_id, 'profile_deleted_at', p.deleted_at,
    'roles', coalesce((select jsonb_agg(jsonb_build_object('role', r.role, 'user_id', r.user_id)
                           order by r.role, r.id)
                       from public.circle_roles r where r.circle_id = m.circle_id
                         and r.profile_id = m.profile_id), '[]'::jsonb)
  ) order by m.id), '[]'::jsonb)
  from public.circle_members m left join public.profiles p on p.id = m.profile_id
  where m.circle_id = p_circle;
$$;
revoke all on function private.circle_test_succession_snapshot(uuid) from public, anon, authenticated, service_role;

create or replace function private.circle_test_succeed_owner(
  p_circle uuid, p_owner uuid, p_owner_profile uuid, p_reviewed_snapshot jsonb
) returns text language plpgsql set search_path = pg_catalog, public, private as $$
declare
  c public.circles%rowtype;
  candidate record;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'prototype_requires_read_committed';
  end if;
  -- A deliberately broad local rehearsal lock, not a deployable locking strategy.
  -- It serializes new rows as well as updates, not merely existing candidate rows.
  lock table public.circles, public.circle_members, public.circle_roles, public.profiles
    in share row exclusive mode;
  select * into strict c from public.circles where id = p_circle;
  if c.created_by_user_id is distinct from p_owner
      or c.created_by_profile_id is distinct from p_owner_profile
      or c.is_official or c.status <> 'approved' or c.archived_at is not null then
    raise exception 'owner_or_circle_mismatch';
  end if;
  if p_reviewed_snapshot is null or p_reviewed_snapshot is distinct from
      private.circle_test_succession_snapshot(p_circle) then
    raise exception 'reviewed_snapshot_stale';
  end if;
  if exists (select 1 from public.circle_members m left join public.profiles p on p.id=m.profile_id
    where m.circle_id=p_circle and m.status='active' and m.profile_id<>p_owner_profile
      and (p.id is null or p.user_id is null or m.user_id is distinct from p.user_id
        or exists (select 1 from public.circle_roles r where r.circle_id=m.circle_id
          and r.profile_id=m.profile_id and (r.user_id is distinct from p.user_id
            or (r.role in ('host','admin')) is distinct from (m.role in ('host','admin')))))) then
    raise exception 'ambiguous_member_authority';
  end if;
  select m.profile_id, m.user_id into candidate
  from public.circle_members m join public.profiles p on p.id=m.profile_id
  where m.circle_id=p_circle and m.status='active' and p.deleted_at is null
    and m.profile_id<>p_owner_profile and m.user_id<>p_owner
  order by (m.role in ('host','admin')) desc, m.joined_at, m.profile_id limit 1;
  if candidate.profile_id is null then
    update public.circles set status='archived', archived_at=clock_timestamp(),
      created_by_user_id=null, created_by_profile_id=null where id=p_circle;
    return 'archived';
  end if;
  update public.circle_members set role='host' where circle_id=p_circle and profile_id=candidate.profile_id;
  update public.circles set created_by_user_id=candidate.user_id,
    created_by_profile_id=candidate.profile_id where id=p_circle;
  return 'transferred';
end;
$$;
revoke all on function private.circle_test_succeed_owner(uuid,uuid,uuid,jsonb) from public, anon, authenticated, service_role;
