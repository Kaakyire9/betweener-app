-- DRAFT: local qualification only. Do not deploy or add to the migration directory.
-- The mutation is intentionally narrow, and aborts if the known source or
-- staging role structure has drifted. The transaction rolls back on error.
do $preflight$
declare f record;
begin
  if current_user <> 'postgres' then raise exception 'receipt repair must run as postgres'; end if;
  if to_regprocedure('private.chat_receipt_uid()') is not null then raise exception 'receipt helper already exists'; end if;
  for f in select * from (values
    ('private.enforce_chat_client_message_write_v1()', 'c836b26d90457d387ed2457de738910c', 'postgres', false),
    ('private.guard_canonical_chat_receipts()', 'c3238dfa5d5fb27d2a72f927ddc8c7e4', 'postgres', false),
    ('public.normalize_message_receipt_update()', '90c07c82497f1319acc780893daff103', 'postgres', false),
    ('public.rpc_ack_chat_receipts(uuid,uuid[],boolean)', '8743569a655b4f6690ac3d012493e94e', 'chat_receipt_writer', true)
  ) as expected(signature, body_md5, owner_name, is_definer)
  loop
    if not exists (select 1 from pg_proc p where p.oid = to_regprocedure(f.signature)
      and md5(p.prosrc) = f.body_md5 and pg_get_userbyid(p.proowner) = f.owner_name
      and p.prosecdef = f.is_definer) then
      raise exception 'receipt repair source, owner or security mode drift: %', f.signature;
    end if;
  end loop;
  if has_schema_privilege('chat_receipt_writer','auth','USAGE') then
    raise exception 'receipt writer auth schema status changed';
  end if;
  if pg_has_role('authenticated','chat_receipt_writer','MEMBER') or
     pg_has_role('service_role','chat_receipt_writer','MEMBER') then
    raise exception 'unexpected receipt writer membership';
  end if;
  if (select count(*) from pg_auth_members where roleid='chat_receipt_writer'::regrole and member='postgres'::regrole) <> 1
     or not exists (select 1 from pg_auth_members where roleid='chat_receipt_writer'::regrole
       and member='postgres'::regrole and grantor='supabase_admin'::regrole
       and admin_option and not inherit_option and not set_option) then
    raise exception 'receipt writer operator membership changed';
  end if;

  if not exists (select 1 from pg_roles where rolname='chat_receipt_writer' and not rolcanlogin and not rolsuper and not rolbypassrls and not rolinherit) then
    raise exception 'receipt writer role attributes changed';
  end if;
  if not has_schema_privilege('chat_receipt_writer','private','USAGE') or not has_function_privilege('chat_receipt_writer','auth.uid()','EXECUTE') then
    raise exception 'receipt writer prerequisite permissions changed';
  end if;
  if exists (select 1 from pg_proc p where p.oid in (
    'private.enforce_chat_client_message_write_v1()'::regprocedure,
    'private.guard_canonical_chat_receipts()'::regprocedure,
    'public.normalize_message_receipt_update()'::regprocedure,
    'public.rpc_ack_chat_receipts(uuid,uuid[],boolean)'::regprocedure)
    and (p.provolatile <> 'v' or p.proparallel <> 'u' or p.proleakproof
      or p.proconfig is distinct from array[case when p.oid='public.normalize_message_receipt_update()'::regprocedure
        then 'search_path=public, pg_catalog' else 'search_path=pg_catalog' end])) then
    raise exception 'receipt function attributes or search path changed';
  end if;
end
$preflight$;

create temp table receipt_repair_previous_attributes on commit drop as
select oid, proowner, prosecdef, proacl, proconfig, provolatile, proparallel, proleakproof
from pg_proc where oid in (
  'private.enforce_chat_client_message_write_v1()'::regprocedure,
  'private.guard_canonical_chat_receipts()'::regprocedure,
  'public.normalize_message_receipt_update()'::regprocedure,
  'public.rpc_ack_chat_receipts(uuid,uuid[],boolean)'::regprocedure);
create function private.chat_receipt_uid() returns uuid language sql stable security invoker return auth.uid();
revoke all on function private.chat_receipt_uid() from public, anon, authenticated, service_role;
grant execute on function private.chat_receipt_uid() to chat_receipt_writer;
do $outer$
declare
  fn text;
  original text;
  modified text;
  initializer text := E'\n  if current_user = ''chat_receipt_writer'' then\n    receipt_actor := private.chat_receipt_uid();\n  else\n    receipt_actor := auth.uid();\n  end if;\n';
begin
  foreach fn in array array[
    'private.enforce_chat_client_message_write_v1()',
    'private.guard_canonical_chat_receipts()',
    'public.normalize_message_receipt_update()'
  ] loop
    original := pg_get_functiondef(fn::regprocedure);
    if fn = 'private.guard_canonical_chat_receipts()' then
      -- Keep the helper out of the SQL expression parsed for other roles.
      -- Even a short-circuited reference requires schema/function lookup.
      modified := replace(original,
        E'    and (current_user <> ''chat_receipt_writer'' or auth.uid() is distinct from old.receiver_id',
        E'    and current_user <> ''chat_receipt_writer'' then\n    raise exception ''chat_receipt_write_forbidden'' using errcode = ''42501'';\n  end if;\n\n  if current_user = ''chat_receipt_writer'' then\n  if (new.recipient_delivered_at, new.recipient_read_at)\n    is distinct from (old.recipient_delivered_at, old.recipient_read_at)\n    and (private.chat_receipt_uid() is distinct from old.receiver_id');
      modified := replace(modified,
        E'    raise exception ''chat_receipt_write_forbidden'' using errcode = ''42501'';\n  end if;\n  return new;\nend;',
        E'    raise exception ''chat_receipt_write_forbidden'' using errcode = ''42501'';\n  end if;\n  end if;\n  return new;\nend;');
    else
      modified := replace(original, 'auth.uid()', 'receipt_actor');
    end if;
    if modified = original then raise exception 'missing auth.uid() in %', fn; end if;
    if fn <> 'private.guard_canonical_chat_receipts()' then
      modified := replace(modified, E'\ndeclare\n', E'\ndeclare\n  receipt_actor uuid;\n');
      modified := replace(modified, 'actor uuid := receipt_actor;', 'actor uuid;');
      modified := replace(modified, E'\nbegin\n', E'\nbegin\n' || initializer || case when fn='private.enforce_chat_client_message_write_v1()' then E'\n  actor := receipt_actor;\n' else '' end);
    end if;
    if position('private.chat_receipt_uid()' in modified)=0 then raise exception 'initialization failed in %', fn; end if;
    execute modified;
  end loop;
end
$outer$;
do $outer$
declare original text; modified text;
begin
  if current_user <> 'postgres' then raise exception 'migration must run as postgres'; end if;
  if exists (select 1 from pg_auth_members where roleid = 'chat_receipt_writer'::regrole
    and member = 'postgres'::regrole and grantor = 'postgres'::regrole) then
    raise exception 'unexpected existing postgres-granted membership';
  end if;
  grant chat_receipt_writer to postgres with admin false, inherit true, set true granted by postgres;
  original := pg_get_functiondef('public.rpc_ack_chat_receipts(uuid,uuid[],boolean)'::regprocedure);
  modified := replace(original, 'auth.uid()', 'private.chat_receipt_uid()');
  if modified=original then raise exception 'receipt RPC auth reference not found'; end if;
  execute modified;
  revoke chat_receipt_writer from postgres granted by postgres;
end
$outer$;

do $postflight$
begin
  if exists (select 1 from receipt_repair_previous_attributes a join pg_proc p on p.oid=a.oid
    where (p.proowner,p.prosecdef,p.proacl,p.proconfig,p.provolatile,p.proparallel,p.proleakproof)
      is distinct from (a.proowner,a.prosecdef,a.proacl,a.proconfig,a.provolatile,a.proparallel,a.proleakproof)) then
    raise exception 'receipt function permissions or attributes changed';
  end if;
  if (select count(*) from pg_auth_members where roleid='chat_receipt_writer'::regrole and member='postgres'::regrole) <> 1
     or not exists (select 1 from pg_auth_members where roleid='chat_receipt_writer'::regrole
       and member='postgres'::regrole and grantor='supabase_admin'::regrole
       and admin_option and not inherit_option and not set_option) then
    raise exception 'receipt writer membership was not restored';
  end if;
  if pg_has_role('postgres','chat_receipt_writer','USAGE') or pg_has_role('postgres','chat_receipt_writer','SET')
     or has_schema_privilege('chat_receipt_writer','auth','USAGE') then
    raise exception 'receipt writer role access changed';
  end if;
  if not exists (select 1 from pg_proc where oid='private.chat_receipt_uid()'::regprocedure
      and proowner='postgres'::regrole and not prosecdef)
    or not has_function_privilege('chat_receipt_writer','private.chat_receipt_uid()','EXECUTE')
    or has_function_privilege('anon','private.chat_receipt_uid()','EXECUTE')
    or has_function_privilege('authenticated','private.chat_receipt_uid()','EXECUTE')
    or has_function_privilege('service_role','private.chat_receipt_uid()','EXECUTE') then
    raise exception 'receipt helper privilege boundary failed';
  end if;
end
$postflight$;
