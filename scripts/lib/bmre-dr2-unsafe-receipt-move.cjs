// Historical negative-control only. Do not apply this block: concurrent
// grants can be committed and then silently removed by its cleanup.
module.exports = `do $receipt_move$
declare
  v_writer oid := 'chat_receipt_writer'::regrole;
  v_postgres oid := 'postgres'::regrole;
  v_executor oid := current_user::regrole;
  v_function oid := to_regprocedure('public.rpc_ack_chat_receipts(uuid,uuid[],boolean)');
  v_memberships_before jsonb;
  v_memberships_after jsonb;
  v_schema_acl_before text;
  v_schema_acl_after text;
begin
  if v_function is null or not exists (
    select 1 from pg_catalog.pg_proc where oid = v_function and proowner = v_writer
  ) then
    raise exception 'CHAT_DR2_RECEIPT_OWNER_UNEXPECTED';
  end if;
  if exists (select 1 from pg_catalog.pg_auth_members
    where roleid = v_writer and member = v_postgres and grantor = v_executor) then
    raise exception 'CHAT_DR2_RECEIPT_MEMBERSHIP_ALREADY_EXISTS';
  end if;
  if has_schema_privilege(v_writer, 'private', 'CREATE') then
    raise exception 'CHAT_DR2_RECEIPT_PRIVATE_CREATE_ALREADY_EXISTS';
  end if;
  select coalesce(jsonb_agg(jsonb_build_array(member,grantor,admin_option,inherit_option,set_option)
    order by member,grantor), '[]'::jsonb) into v_memberships_before
    from pg_catalog.pg_auth_members where roleid = v_writer;
  select nspacl::text into v_schema_acl_before from pg_catalog.pg_namespace where nspname = 'private';
  grant chat_receipt_writer to postgres;
  grant create on schema private to chat_receipt_writer;
  alter function public.rpc_ack_chat_receipts(uuid,uuid[],boolean) set schema private;
  revoke create on schema private from chat_receipt_writer;
  revoke chat_receipt_writer from postgres;
  select coalesce(jsonb_agg(jsonb_build_array(member,grantor,admin_option,inherit_option,set_option)
    order by member,grantor), '[]'::jsonb) into v_memberships_after
    from pg_catalog.pg_auth_members where roleid = v_writer;
  select nspacl::text into v_schema_acl_after from pg_catalog.pg_namespace where nspname = 'private';
  if v_memberships_after is distinct from v_memberships_before
    or v_schema_acl_after is distinct from v_schema_acl_before then
    raise exception 'CHAT_DR2_RECEIPT_GRANTS_CHANGED';
  end if;
end;
$receipt_move$;`;
