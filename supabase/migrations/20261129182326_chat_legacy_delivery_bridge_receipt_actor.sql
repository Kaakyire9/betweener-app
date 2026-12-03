-- Repair the canonical-to-legacy delivery bridge without granting the
-- deliberately confined receipt writer access to the auth schema. The
-- canonical receipt guard already binds the writer to the authenticated
-- recipient through private.chat_receipt_uid(); use the same actor here.
begin;

do $preflight$
declare
  v_function oid := to_regprocedure(
    'private.chat_mirror_canonical_delivery_to_legacy()'
  );
begin
  if current_user <> 'postgres' then
    raise exception 'CHAT_LEGACY_DELIVERY_BRIDGE_REPAIR_EXECUTOR_UNEXPECTED';
  end if;

  if v_function is null or not exists (
    select 1
    from pg_catalog.pg_proc p
    where p.oid = v_function
      and p.proowner = 'postgres'::regrole
      and not p.prosecdef
      and p.provolatile = 'v'
      and p.proconfig = array['search_path=pg_catalog']
      and md5(p.prosrc) = '780d6838d73591873faf5610a1bc33cc'
  ) then
    raise exception 'CHAT_LEGACY_DELIVERY_BRIDGE_SOURCE_DRIFT';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_trigger t
    where t.tgname = 'chat_m13_mirror_canonical_delivery_to_legacy'
      and t.tgrelid = 'public.messages'::regclass
      and t.tgfoid = v_function
      and not t.tgisinternal
  ) then
    raise exception 'CHAT_LEGACY_DELIVERY_BRIDGE_TRIGGER_DRIFT';
  end if;

  if to_regprocedure('private.chat_receipt_uid()') is null
    or not has_function_privilege(
      'chat_receipt_writer',
      'private.chat_receipt_uid()',
      'execute'
    )
    or has_schema_privilege('chat_receipt_writer', 'auth', 'usage') then
    raise exception 'CHAT_LEGACY_DELIVERY_BRIDGE_ACTOR_BOUNDARY_DRIFT';
  end if;
end;
$preflight$;

create or replace function private.chat_mirror_canonical_delivery_to_legacy()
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

  if current_user = 'chat_receipt_writer'
    and receipt_actor = old.receiver_id
    and old.sender_id <> old.receiver_id
    and old.delivered_at is null
    and old.read_at is null
    and not coalesce(old.is_read, false)
    and old.recipient_delivered_at is null
    and new.recipient_delivered_at is not null then
    new.delivered_at := new.recipient_delivered_at;
  end if;
  return new;
end;
$$;

revoke all on function private.chat_mirror_canonical_delivery_to_legacy()
  from public, anon, authenticated, service_role;

do $postflight$
declare
  v_function oid := 'private.chat_mirror_canonical_delivery_to_legacy()'::regprocedure;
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
        or position('old.read_at is null' in p.prosrc) = 0
      )
  ) then
    raise exception 'CHAT_LEGACY_DELIVERY_BRIDGE_REPAIR_POSTCONDITION_FAILED';
  end if;

  if has_function_privilege('anon', v_function, 'execute')
    or has_function_privilege('authenticated', v_function, 'execute')
    or has_function_privilege('service_role', v_function, 'execute')
    or not exists (
      select 1
      from pg_catalog.pg_trigger t
      where t.tgname = 'chat_m13_mirror_canonical_delivery_to_legacy'
        and t.tgrelid = 'public.messages'::regclass
        and t.tgfoid = v_function
        and not t.tgisinternal
    ) then
    raise exception 'CHAT_LEGACY_DELIVERY_BRIDGE_REPAIR_ACL_OR_TRIGGER_FAILED';
  end if;
end;
$postflight$;

commit;
