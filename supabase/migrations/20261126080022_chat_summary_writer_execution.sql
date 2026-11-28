begin;

-- These SECURITY DEFINER helpers are internal to the message, hide and
-- reaction trigger chain.  Do not revoke the authenticated read/receipt APIs
-- or the service role's existing grant.  Trigger functions run as their owner.
revoke execute on function
  public.upsert_chat_conversation_summary_from_message(uuid, uuid, uuid, integer),
  public.refresh_chat_conversation_summary(uuid, uuid),
  public.refresh_chat_conversation_summary_unchecked(uuid, uuid)
from public, anon, authenticated;

commit;
