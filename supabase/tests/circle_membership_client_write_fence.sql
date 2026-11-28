-- Synthetic fixtures; network-disabled schema-only local database.
\set ON_ERROR_STOP on
begin;
insert into public.circles(id, name, status, visibility_scope, created_by_profile_id, created_by_user_id)
values ('eb000000-0000-4000-8000-000000000002', 'Synthetic fence', 'approved', 'global',
        'e0120000-0000-4000-8000-000000000001', 'e0110000-0000-4000-8000-000000000001');
insert into public.circle_members(circle_id, profile_id, user_id, role, status, joined_at)
values ('eb000000-0000-4000-8000-000000000002', 'e0120000-0000-4000-8000-000000000002',
        'e0110000-0000-4000-8000-000000000002', 'member', 'active', '2026-01-01Z');
insert into public.circle_members(circle_id, profile_id, user_id, role, status, joined_at)
values ('eb000000-0000-4000-8000-000000000002', 'e0120000-0000-4000-8000-000000000004',
        'e0110000-0000-4000-8000-000000000004', 'member', 'pending', '2026-01-02Z');

do $$
declare signature text;
begin
  if has_table_privilege('authenticated', 'public.circle_members', 'INSERT')
    or has_table_privilege('authenticated', 'public.circle_members', 'UPDATE')
    or has_table_privilege('authenticated', 'public.circle_members', 'DELETE')
    or has_table_privilege('authenticated', 'public.circle_members', 'TRUNCATE')
    or not has_table_privilege('authenticated', 'public.circle_members', 'SELECT')
    or not has_table_privilege('service_role', 'public.circle_members', 'DELETE') then
    raise exception 'membership privilege boundary invalid';
  end if;
  foreach signature in array array[
    'public.rpc_join_circle(uuid,uuid)', 'public.rpc_leave_circle(uuid,uuid)',
    'public.rpc_approve_circle_member(uuid,uuid,uuid)',
    'public.rpc_set_circle_member_role(uuid,uuid,uuid,text)',
    'public.rpc_remove_circle_member(uuid,uuid,uuid)'
  ] loop
    if not has_function_privilege('authenticated', signature, 'EXECUTE')
      or not (select prosecdef and pg_get_userbyid(proowner) = 'postgres'
              from pg_proc where oid=signature::regprocedure) then
      raise exception 'expected definer RPC missing or not executable: %', signature;
    end if;
  end loop;
end;
$$;
set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000002', true);
do $$
begin
  begin
    update public.circle_members set role='admin', joined_at='2000-01-01Z'
     where circle_id='eb000000-0000-4000-8000-000000000002'
       and profile_id='e0120000-0000-4000-8000-000000000002';
    raise exception 'direct role and date edit unexpectedly succeeded';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.circle_members(circle_id, profile_id, role, status)
    values ('eb000000-0000-4000-8000-000000000002',
      'e0120000-0000-4000-8000-000000000002', 'admin', 'active');
    raise exception 'direct membership insert unexpectedly succeeded';
  exception when insufficient_privilege then null; end;
  begin
    delete from public.circle_members where circle_id='eb000000-0000-4000-8000-000000000002';
    raise exception 'direct membership delete unexpectedly succeeded';
  exception when insufficient_privilege then null; end;
  begin
    perform public.rpc_set_circle_member_role('eb000000-0000-4000-8000-000000000002',
      'e0120000-0000-4000-8000-000000000002', 'e0120000-0000-4000-8000-000000000002', 'host');
    raise exception 'ordinary member changed another member role';
  exception when raise_exception then
    if sqlerrm <> 'Only hosts can change roles' then raise; end if;
  end;
end;
$$;
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000003', true);
do $$
begin
  if public.rpc_join_circle('eb000000-0000-4000-8000-000000000002',
      'e0120000-0000-4000-8000-000000000003') <> 'active' then
    raise exception 'authorized join failed';
  end if;
end;
$$;
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000001', true);
do $$
begin
  if not public.rpc_approve_circle_member('eb000000-0000-4000-8000-000000000002',
    'e0120000-0000-4000-8000-000000000004', 'e0120000-0000-4000-8000-000000000001') then
    raise exception 'authorized approval failed';
  end if;
  if not public.rpc_set_circle_member_role('eb000000-0000-4000-8000-000000000002',
    'e0120000-0000-4000-8000-000000000003', 'e0120000-0000-4000-8000-000000000001', 'host') then
    raise exception 'authorized role assignment failed';
  end if;
  if not public.rpc_set_circle_member_role('eb000000-0000-4000-8000-000000000002',
    'e0120000-0000-4000-8000-000000000003', 'e0120000-0000-4000-8000-000000000001', 'member') then
    raise exception 'authorized role removal failed';
  end if;
  if not public.rpc_remove_circle_member('eb000000-0000-4000-8000-000000000002',
    'e0120000-0000-4000-8000-000000000002', 'e0120000-0000-4000-8000-000000000001') then
    raise exception 'authorized removal failed';
  end if;
end;
$$;
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000003', true);
do $$
begin
  if not public.rpc_leave_circle('eb000000-0000-4000-8000-000000000002',
      'e0120000-0000-4000-8000-000000000003') then
    raise exception 'authorized leave failed';
  end if;
end;
$$;
rollback;
