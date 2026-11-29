-- Remove direct access that survived the DR2 transport migration because the
-- original EXECUTE grants were issued by the function owner. PostgreSQL
-- revokes only grants made by the selected grantor, so run the correction
-- through a transaction-local identity that inherits the owner role.
do $receipt_acl_containment$
declare
  v_writer oid := 'chat_receipt_writer'::regrole;
  v_executor text := current_user;
  v_prior_role text := current_setting('role');
  v_function oid := to_regprocedure(
    'private.rpc_ack_chat_receipts(uuid,uuid[],boolean)'
  );
  v_owner oid;
  v_source text;
  v_config text[];
  v_security_definer boolean;
begin
  if v_function is null then
    raise exception 'CHAT_RECEIPT_INNER_FUNCTION_MISSING';
  end if;

  select proowner, prosrc, proconfig, prosecdef
  into v_owner, v_source, v_config, v_security_definer
  from pg_catalog.pg_proc
  where oid = v_function;

  if v_owner is distinct from v_writer then
    raise exception 'CHAT_RECEIPT_INNER_OWNER_UNEXPECTED';
  end if;

  if exists (
    select 1
    from pg_catalog.pg_roles
    where rolname = 'bmre_receipt_acl_revoke_v1'
  ) then
    raise exception 'CHAT_RECEIPT_ACL_REVOKE_ROLE_EXISTS';
  end if;

  execute 'create role bmre_receipt_acl_revoke_v1 nologin inherit';
  execute 'grant chat_receipt_writer to bmre_receipt_acl_revoke_v1 with inherit true, set true';
  execute format(
    'grant bmre_receipt_acl_revoke_v1 to %I with inherit false, set true',
    v_executor
  );
  execute 'grant usage on schema private to bmre_receipt_acl_revoke_v1';
  execute 'set local role bmre_receipt_acl_revoke_v1';

  execute 'revoke execute on function private.rpc_ack_chat_receipts(uuid,uuid[],boolean) from public, anon, authenticated, service_role';
  execute 'grant execute on function private.rpc_ack_chat_receipts(uuid,uuid[],boolean) to postgres';

  if v_prior_role = 'none' then
    execute 'set local role none';
  else
    execute format('set local role %I', v_prior_role);
  end if;

  execute 'revoke usage on schema private from bmre_receipt_acl_revoke_v1';
  execute 'revoke chat_receipt_writer from bmre_receipt_acl_revoke_v1';
  execute format(
    'revoke bmre_receipt_acl_revoke_v1 from %I',
    v_executor
  );
  execute 'drop role bmre_receipt_acl_revoke_v1';

  if has_function_privilege(
    'anon',
    v_function,
    'EXECUTE'
  ) or has_function_privilege(
    'authenticated',
    v_function,
    'EXECUTE'
  ) or has_function_privilege(
    'service_role',
    v_function,
    'EXECUTE'
  ) or not has_function_privilege(
    'postgres',
    v_function,
    'EXECUTE'
  ) then
    raise exception 'CHAT_RECEIPT_INNER_EXECUTE_ACL_UNEXPECTED';
  end if;

  if exists (
    select 1
    from pg_catalog.pg_proc
    where oid = v_function
      and (
        proowner is distinct from v_owner
        or prosrc is distinct from v_source
        or proconfig is distinct from v_config
        or prosecdef is distinct from v_security_definer
      )
  ) then
    raise exception 'CHAT_RECEIPT_INNER_FUNCTION_CHANGED';
  end if;
end;
$receipt_acl_containment$;
