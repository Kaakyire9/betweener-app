import type { ChatOutboxDispatch } from './outbox/chat-outbox-dispatch.ts';

/** A foreground push supplies IDs. Only the current session's Chat rows supply content. */
export async function readAuthorizedChatPushPreview(
  dispatch: ChatOutboxDispatch,
  messageId: string,
  reactionId: string | null,
) {
  if (!dispatch.isCurrent() || dispatch.recovered) return null;
  const { client, ownerUserId } = dispatch;
  const { data: message, error } = await client.from('messages')
    .select('id,sender_id,receiver_id,text,message_type,media_kind,is_view_once,deleted_for_all,deleted_at')
    .eq('id', messageId).maybeSingle();
  if (!dispatch.isCurrent() || error || !message || message.id !== messageId ||
    message.deleted_for_all || message.deleted_at) return null;

  const peerUserId = message.receiver_id === ownerUserId ? message.sender_id
    : reactionId && message.sender_id === ownerUserId ? message.receiver_id : null;
  if (!peerUserId || peerUserId === ownerUserId) return null;

  const [hidden, reaction] = await Promise.all([
    client.from('message_hides').select('id').eq('user_id', ownerUserId).eq('message_id', messageId).maybeSingle(),
    reactionId ? client.from('message_reactions').select('id,emoji,user_id,message_id')
      .eq('id', reactionId).eq('user_id', peerUserId).eq('message_id', messageId).maybeSingle() : null,
  ]);
  if (!dispatch.isCurrent() || hidden.error || hidden.data) return null;
  if (reactionId && (!reaction || reaction.error || reaction.data?.id !== reactionId ||
    reaction.data.user_id !== peerUserId || reaction.data.message_id !== messageId)) return null;
  return { message, peerUserId, reactionEmoji: reaction?.data?.emoji ?? null };
}
