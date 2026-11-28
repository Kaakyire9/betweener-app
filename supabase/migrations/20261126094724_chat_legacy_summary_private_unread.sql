-- Local candidate: keep the DR2-guarded legacy summary signature while deriving
-- its owner-only unread count from the same private seen ledger as new clients.
-- Do not publish or mutate any public read receipt as a side effect.
begin;

do $migration$
declare
  exposed oid := 'public.rpc_get_chat_conversation_summaries(integer,integer)'::regprocedure;
  original oid := 'private.rpc_get_chat_conversation_summaries(integer,integer)'::regprocedure;
  args text := pg_get_function_arguments(exposed);
  result_type text := pg_get_function_result(exposed);
  projection text;
  count_columns integer;
begin
  if pg_get_function_result(original) <> result_type
    or pg_get_functiondef(exposed) not like '%private.chat_dr2_require_ordinary%'
    or result_type not like '%unread_count integer%' then
    raise exception 'chat_legacy_summary_unexpected_dr2_contract';
  end if;

  select string_agg(
    case when names.name = 'unread_count' then
      $column$least((select count(*) from public.messages message
        where message.sender_id = s.other_user_id and message.receiver_id = auth.uid()
          and not message.deleted_for_all and not message.is_read
          and not exists (select 1 from public.message_hides h
            where h.user_id = auth.uid() and h.message_id = message.id)
          and not exists (select 1 from private.chat_private_message_seen seen
            where seen.owner_user_id = auth.uid() and seen.message_id = message.id)), 2147483647)::integer as unread_count$column$
    else format('s.%I', names.name) end, ', ' order by names.ordinality),
    count(*) filter (where names.name = 'unread_count')
  into projection, count_columns
  from pg_proc p,
    unnest(p.proargnames, p.proargmodes) with ordinality as names(name, mode, ordinality)
  where p.oid = exposed and names.mode in ('o', 'b', 't');
  if count_columns <> 1 or projection is null then
    raise exception 'chat_legacy_summary_unexpected_columns';
  end if;

  execute format($ddl$
    create or replace function public.rpc_get_chat_conversation_summaries(%s)
    returns %s language plpgsql stable security definer set search_path = pg_catalog
    as $body$
    begin
      perform private.chat_dr2_require_ordinary();
      if auth.uid() is null then
        raise exception 'chat_summary_auth_required' using errcode = '42501';
      end if;
      return query select %s
        from private.rpc_get_chat_conversation_summaries($1, $2) s
        order by s.last_message_created_at desc nulls last, s.last_message_id desc nulls last;
    end;
    $body$
  $ddl$, args, result_type, projection);
end;
$migration$;

commit;
