-- Catalog-only verifier. This does not invoke a function or inspect app rows.
do $verify$
declare
  signature text;
  function_oid oid;
begin
  foreach signature in array array[
    'public.upsert_chat_conversation_summary_from_message(uuid,uuid,uuid,integer)',
    'public.refresh_chat_conversation_summary(uuid,uuid)',
    'public.refresh_chat_conversation_summary_unchecked(uuid,uuid)',
    'public.trg_refresh_chat_conversation_summary_from_messages()',
    'public.trg_refresh_chat_conversation_summary_from_hides()',
    'public.trg_refresh_chat_conversation_summary_from_reactions()'
  ] loop
    function_oid := to_regprocedure(signature)::oid;
    if function_oid is null then
      raise exception 'missing contained function %', signature;
    end if;
    if has_function_privilege('anon', function_oid, 'EXECUTE')
      or has_function_privilege('authenticated', function_oid, 'EXECUTE') then
      raise exception 'client role can still execute %', signature;
    end if;
    if not has_function_privilege('service_role', function_oid, 'EXECUTE') then
      raise exception 'service role lost execution on %', signature;
    end if;
  end loop;

  if (select count(*)
      from pg_trigger trigger_row
      where not trigger_row.tgisinternal
        and trigger_row.tgenabled = 'O'
        and (trigger_row.tgrelid, trigger_row.tgfoid, trigger_row.tgname) in (
          ('public.messages'::regclass,
            'public.trg_refresh_chat_conversation_summary_from_messages()'::regprocedure,
            'refresh_chat_conversation_summary_from_messages'),
          ('public.message_hides'::regclass,
            'public.trg_refresh_chat_conversation_summary_from_hides()'::regprocedure,
            'refresh_chat_conversation_summary_from_hides'),
          ('public.message_reactions'::regclass,
            'public.trg_refresh_chat_conversation_summary_from_reactions()'::regprocedure,
            'refresh_chat_conversation_summary_from_reactions')
        )) <> 3 then
    raise exception 'expected Chat summary trigger bindings are not all enabled';
  end if;

  foreach signature in array array[
    'public.rpc_get_chat_conversation_summaries(integer,integer)',
    'public.rpc_mark_chat_thread_read(uuid)',
    'public.rpc_mark_message_read(uuid)',
    'public.rpc_mark_messages_read(uuid[])'
  ] loop
    function_oid := to_regprocedure(signature)::oid;
    if function_oid is null or not has_function_privilege('authenticated', function_oid, 'EXECUTE') then
      raise exception 'authenticated Chat client API was not preserved: %', signature;
    end if;
  end loop;
end
$verify$;

select 'chat_summary_writer_production_containment: PASS' as result;
