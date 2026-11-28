-- Synthetic data, cloned schema, rolled back. This does not attest historical data.
\set ON_ERROR_STOP on
begin;
insert into public.circles(id,name,status,visibility_scope,created_by_profile_id,created_by_user_id)
values
 ('eb000000-0000-4000-8000-000000000011','Transfer fixture','approved','global','e0120000-0000-4000-8000-000000000001','e0110000-0000-4000-8000-000000000001'),
 ('eb000000-0000-4000-8000-000000000012','Archive fixture','approved','global','e0120000-0000-4000-8000-000000000001','e0110000-0000-4000-8000-000000000001');
insert into public.circle_members(circle_id,profile_id,user_id,role,status,joined_at) values
 ('eb000000-0000-4000-8000-000000000011','e0120000-0000-4000-8000-000000000002','e0110000-0000-4000-8000-000000000002','member','active','2020-01-01Z'),
 ('eb000000-0000-4000-8000-000000000011','e0120000-0000-4000-8000-000000000003','e0110000-0000-4000-8000-000000000003','admin','active','2022-01-01Z'),
 ('eb000000-0000-4000-8000-000000000011','e0120000-0000-4000-8000-000000000004','e0110000-0000-4000-8000-000000000004','host','active','2021-01-01Z');
do $$
declare
  owner_id constant uuid := 'e0110000-0000-4000-8000-000000000001';
  owner_profile constant uuid := 'e0120000-0000-4000-8000-000000000001';
  v_circle_id constant uuid := 'eb000000-0000-4000-8000-000000000011';
  archive_id constant uuid := 'eb000000-0000-4000-8000-000000000012';
  reviewed jsonb;
begin
  if has_function_privilege('authenticated','private.circle_test_succeed_owner(uuid,uuid,uuid,jsonb)','EXECUTE')
    or has_function_privilege('service_role','private.circle_test_succeed_owner(uuid,uuid,uuid,jsonb)','EXECUTE') then
    raise exception 'prototype function is callable by app roles';
  end if;
  reviewed := private.circle_test_succession_snapshot(v_circle_id);
  update public.circle_members m set joined_at='2019-01-01Z' where m.circle_id=v_circle_id and m.profile_id='e0120000-0000-4000-8000-000000000003';
  begin
    perform private.circle_test_succeed_owner(v_circle_id,owner_id,owner_profile,reviewed);
    raise exception 'expected stale review failure';
  exception when raise_exception then if sqlerrm <> 'reviewed_snapshot_stale' then raise; end if; end;
  insert into public.circle_roles(circle_id,profile_id,user_id,role)
    values(v_circle_id,'e0120000-0000-4000-8000-000000000002','e0110000-0000-4000-8000-000000000002','host');
  begin
    perform private.circle_test_succeed_owner(v_circle_id,owner_id,owner_profile,private.circle_test_succession_snapshot(v_circle_id));
    raise exception 'expected ambiguous authority failure';
  exception when raise_exception then if sqlerrm <> 'ambiguous_member_authority' then raise; end if; end;
  delete from public.circle_roles r where r.circle_id=v_circle_id and r.profile_id='e0120000-0000-4000-8000-000000000002';
  begin
    perform private.circle_test_succeed_owner(v_circle_id,'e0110000-0000-4000-8000-000000000002',owner_profile,private.circle_test_succession_snapshot(v_circle_id));
    raise exception 'expected mismatched owner failure';
  exception when raise_exception then if sqlerrm <> 'owner_or_circle_mismatch' then raise; end if; end;
  reviewed := private.circle_test_succession_snapshot(v_circle_id);
  begin
    perform private.circle_test_succeed_owner(v_circle_id,owner_id,owner_profile,reviewed);
    raise exception 'simulated failure after transfer';
  exception when raise_exception then if sqlerrm <> 'simulated failure after transfer' then raise; end if; end;
  if not exists(select 1 from public.circles where id=v_circle_id and created_by_user_id=owner_id) then
    raise exception 'transfer did not roll back';
  end if;
  if private.circle_test_succeed_owner(v_circle_id,owner_id,owner_profile,reviewed) <> 'transferred' then
    raise exception 'priority transfer was not returned';
  end if;
  if not exists(select 1 from public.circles where id=v_circle_id and created_by_profile_id='e0120000-0000-4000-8000-000000000003')
    or not public.is_circle_host(v_circle_id, 'e0120000-0000-4000-8000-000000000003') then
    raise exception 'priority transfer failed';
  end if;
  if private.circle_test_succeed_owner(archive_id,owner_id,owner_profile,private.circle_test_succession_snapshot(archive_id)) <> 'archived' then
    raise exception 'archive was not returned';
  end if;
  if not exists(select 1 from public.circles where id=archive_id and status='archived' and archived_at is not null
      and created_by_user_id is null and created_by_profile_id is null) then
    raise exception 'archive failed';
  end if;
end;
$$;
rollback;
