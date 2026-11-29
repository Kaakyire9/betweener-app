begin;

-- Production-only containment for internal Chat summary writers.  These
-- functions are reached through the three database triggers verified below;
-- clients use the separate read and receipt RPCs.  Refuse to change grants if
-- the production definitions, owners, search paths, ACLs or trigger bindings
-- have drifted from the reviewed 28 November 2026 catalog.
do $guard$
declare
  target record;
  function_oid oid;
  actual_execute_grantees text[];
  actual_trigger jsonb;
begin
  for target in
    select *
    from (values
      ('public.upsert_chat_conversation_summary_from_message(uuid,uuid,uuid,integer)',
        '1971a940e96f1072748297f654c75d5d0be6dd5c63100ce35a270af4fbf254f5'),
      ('public.refresh_chat_conversation_summary(uuid,uuid)',
        '0c6d22bd7975a22c09e265c99fc202da9b5859fab1feb8c27a85b6c2f264e014'),
      ('public.refresh_chat_conversation_summary_unchecked(uuid,uuid)',
        '3d0fa4c06a5a2e8b8a55e47d0bb536ea91b89f8e9595b1f52e48fab2a6fe5f7a'),
      ('public.trg_refresh_chat_conversation_summary_from_messages()',
        'c785f2838edeb7bf5e62e0927d1ad93740de39a2fa3fa0a0bab77ce8043ce5fc'),
      ('public.trg_refresh_chat_conversation_summary_from_hides()',
        'c7f99b059d4b372270360c02e56110dfea2b1d8b6e3961690b29dbead51ac6b1'),
      ('public.trg_refresh_chat_conversation_summary_from_reactions()',
        '7d76ee3245cda48b048c900117f53f2fa7dfc17d3df8f88bbd712b50d42c9644')
    ) expected(signature, normalized_body_sha256)
  loop
    function_oid := to_regprocedure(target.signature)::oid;
    if function_oid is null then
      raise exception 'chat summary containment refused: missing %', target.signature;
    end if;

    if not exists (
      select 1
      from pg_proc p
      join pg_roles owner_role on owner_role.oid = p.proowner
      where p.oid = function_oid
        and owner_role.rolname = 'postgres'
        and p.prosecdef
        and p.proconfig = array['search_path=public, pg_catalog']::text[]
        and encode(extensions.digest(replace(p.prosrc, E'\r\n', E'\n'), 'sha256'), 'hex')
          = target.normalized_body_sha256
    ) then
      raise exception 'chat summary containment refused: definition metadata drifted for %', target.signature;
    end if;

    select array_agg(coalesce(grantee_role.rolname, 'PUBLIC') order by coalesce(grantee_role.rolname, 'PUBLIC'))
      into actual_execute_grantees
    from pg_proc p
    cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
    left join pg_roles grantee_role on grantee_role.oid = acl.grantee
    where p.oid = function_oid
      and acl.privilege_type = 'EXECUTE';

    if actual_execute_grantees is distinct from
      array['anon', 'authenticated', 'postgres', 'service_role']::text[] then
      raise exception 'chat summary containment refused: ACL drifted for %', target.signature;
    end if;
  end loop;

  for target in
    select *
    from (values
      ('public.trg_refresh_chat_conversation_summary_from_messages()',
        'public.messages', 'refresh_chat_conversation_summary_from_messages', 29),
      ('public.trg_refresh_chat_conversation_summary_from_hides()',
        'public.message_hides', 'refresh_chat_conversation_summary_from_hides', 13),
      ('public.trg_refresh_chat_conversation_summary_from_reactions()',
        'public.message_reactions', 'refresh_chat_conversation_summary_from_reactions', 29)
    ) expected(signature, table_name, trigger_name, trigger_type)
  loop
    select jsonb_build_object(
      'enabled', trigger_row.tgenabled,
      'type', trigger_row.tgtype,
      'column_attributes', trigger_row.tgattr::text,
      'has_when_clause', trigger_row.tgqual is not null
    )
      into actual_trigger
    from pg_trigger trigger_row
    where trigger_row.tgrelid = target.table_name::regclass
      and trigger_row.tgfoid = target.signature::regprocedure
      and trigger_row.tgname = target.trigger_name
      and not trigger_row.tgisinternal;

    if actual_trigger is distinct from jsonb_build_object(
      'enabled', 'O',
      'type', target.trigger_type,
      'column_attributes', '',
      'has_when_clause', false
    ) then
      raise exception 'chat summary containment refused: trigger drifted for %', target.trigger_name;
    end if;
  end loop;
end
$guard$;

revoke execute on function
  public.upsert_chat_conversation_summary_from_message(uuid, uuid, uuid, integer),
  public.refresh_chat_conversation_summary(uuid, uuid),
  public.refresh_chat_conversation_summary_unchecked(uuid, uuid),
  public.trg_refresh_chat_conversation_summary_from_messages(),
  public.trg_refresh_chat_conversation_summary_from_hides(),
  public.trg_refresh_chat_conversation_summary_from_reactions()
from public, anon, authenticated;

commit;
