-- Local qualification draft: pin the already-bound receipt identity helper.
-- The migration runner supplies the transaction; no grants or bodies change.
do $migration$
declare
  helper_oid oid := to_regprocedure('private.chat_receipt_uid()');
  uid_oid oid := to_regprocedure('auth.uid()');
  before_acl aclitem[];
  before_body text;
  before_source text;
begin
  if current_user <> 'postgres' or helper_oid is null or uid_oid is null then
    raise exception 'receipt helper context changed';
  end if;
  select p.proacl, p.prosqlbody::text, p.prosrc
    into before_acl, before_body, before_source
  from pg_proc p join pg_language l on l.oid=p.prolang
  where p.oid=helper_oid and p.proowner='postgres'::regrole and not p.prosecdef
    and p.provolatile='s' and p.prokind='f' and p.pronargs=0
    and p.prorettype='uuid'::regtype and l.lanname='sql' and p.proconfig is null;
  if not found or before_body is null then raise exception 'receipt helper definition changed'; end if;
  if not exists (select 1 from pg_depend d where d.classid='pg_proc'::regclass
      and d.objid=helper_oid and d.refclassid='pg_proc'::regclass and d.refobjid=uid_oid)
    or has_schema_privilege('chat_receipt_writer','auth','USAGE')
    or not has_function_privilege('chat_receipt_writer',helper_oid,'EXECUTE')
    or has_function_privilege('anon',helper_oid,'EXECUTE')
    or has_function_privilege('authenticated',helper_oid,'EXECUTE')
    or has_function_privilege('service_role',helper_oid,'EXECUTE') then
    raise exception 'receipt helper binding or privileges changed';
  end if;

  alter function private.chat_receipt_uid() set search_path = pg_catalog;

  if not exists (select 1 from pg_proc p where p.oid=helper_oid
      and p.proowner='postgres'::regrole and not p.prosecdef
      and p.provolatile='s' and p.proconfig=array['search_path=pg_catalog']
      and p.proacl is not distinct from before_acl and p.prosqlbody::text=before_body
      and p.prosrc=before_source)
    or not exists (select 1 from pg_depend d where d.classid='pg_proc'::regclass
      and d.objid=helper_oid and d.refclassid='pg_proc'::regclass and d.refobjid=uid_oid) then
    raise exception 'receipt helper identity or privilege preservation failed';
  end if;
end
$migration$;
