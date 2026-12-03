-- Keep legacy public-read suppression compatible with the deliberately
-- confined receipt writer. The canonical receipt guard already binds that
-- writer to the authenticated recipient through private.chat_receipt_uid().
begin;

do $preflight$
declare
  v_function oid := to_regprocedure(
    'private.chat_withhold_unverified_legacy_read()'
  );
begin
  if current_user <> 'postgres' then
    raise exception 'CHAT_LEGACY_READ_PRIVACY_REPAIR_EXECUTOR_UNEXPECTED';
  end if;

  if v_function is null or not exists (
    select 1
    from pg_catalog.pg_proc p
    where p.oid = v_function
      and p.proowner = 'postgres'::regrole
      and not p.prosecdef
      and p.provolatile = 'v'
      and p.proconfig = array['search_path=pg_catalog']
      and md5(p.prosrc) = '3bac3d4098b6ce0d1c770849d6011ed1'
  ) then
    raise exception 'CHAT_LEGACY_READ_PRIVACY_SOURCE_DRIFT';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_trigger t
    where t.tgname = 'chat_m14_withhold_unverified_legacy_read'
      and t.tgrelid = 'public.messages'::regclass
      and t.tgfoid = v_function
      and not t.tgisinternal
  ) then
    raise exception 'CHAT_LEGACY_READ_PRIVACY_TRIGGER_DRIFT';
  end if;

  if to_regprocedure('private.chat_receipt_uid()') is null
    or not has_function_privilege(
      'chat_receipt_writer',
      'private.chat_receipt_uid()',
      'execute'
    )
    or has_schema_privilege('chat_receipt_writer', 'auth', 'usage') then
    raise exception 'CHAT_LEGACY_READ_PRIVACY_ACTOR_BOUNDARY_DRIFT';
  end if;
end;
$preflight$;

create or replace function private.chat_withhold_unverified_legacy_read()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  receipt_actor uuid;
begin
  if current_user = 'chat_receipt_writer' then
    receipt_actor := private.chat_receipt_uid();
  else
    receipt_actor := auth.uid();
  end if;

  if receipt_actor = old.receiver_id
    and current_user <> 'chat_receipt_writer'
    and (new.is_read, new.read_at) is distinct from (old.is_read, old.read_at) then
    new.is_read := old.is_read;
    new.read_at := old.read_at;
    new.delivered_at := old.delivered_at;
    if new is not distinct from old then
      return null;
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.chat_withhold_unverified_legacy_read()
  from public, anon, authenticated, service_role;

do $postflight$
declare
  v_function oid := 'private.chat_withhold_unverified_legacy_read()'::regprocedure;
begin
  if exists (
    select 1
    from pg_catalog.pg_proc p
    where p.oid = v_function
      and (
        p.proowner <> 'postgres'::regrole
        or p.prosecdef
        or p.provolatile <> 'v'
        or p.proconfig <> array['search_path=pg_catalog']
        or position(
          'receipt_actor := private.chat_receipt_uid()'
          in p.prosrc
        ) = 0
        or position(
          'current_user <> ''chat_receipt_writer'''
          in p.prosrc
        ) = 0
      )
  ) then
    raise exception 'CHAT_LEGACY_READ_PRIVACY_REPAIR_POSTCONDITION_FAILED';
  end if;

  if has_function_privilege('anon', v_function, 'execute')
    or has_function_privilege('authenticated', v_function, 'execute')
    or has_function_privilege('service_role', v_function, 'execute')
    or has_schema_privilege('chat_receipt_writer', 'auth', 'usage')
    or not exists (
      select 1
      from pg_catalog.pg_trigger t
      where t.tgname = 'chat_m14_withhold_unverified_legacy_read'
        and t.tgrelid = 'public.messages'::regclass
        and t.tgfoid = v_function
        and not t.tgisinternal
    ) then
    raise exception 'CHAT_LEGACY_READ_PRIVACY_REPAIR_ACL_OR_TRIGGER_FAILED';
  end if;
end;
$postflight$;

commit;
