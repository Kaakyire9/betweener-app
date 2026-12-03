import type { SupabaseClient } from '@supabase/supabase-js';

import { classifyChatReceiptError, isCanonicalReceiptMessageId } from './delivery-receipts.ts';

const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type BackgroundChatDeliveryIdentity = Readonly<{
  messageId: string;
  peerUserId: string;
}>;

export type BackgroundChatDeliveryResult =
  | 'acknowledged'
  | 'already_acknowledged'
  | 'ignored'
  | 'retry';

type SessionBinding = Readonly<{ userId: string; accessToken: string }>;

type BackgroundChatDeliveryDependencies = Readonly<{
  getSession: () => Promise<SessionBinding | null>;
  createClient: (accessToken: string) => Pick<SupabaseClient<any>, 'from' | 'rpc'>;
}>;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;

const parseJsonRecord = (value: unknown) => {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    return asRecord(JSON.parse(value));
  } catch {
    return null;
  }
};

/** Normalizes foreground Notification objects and native background-task payloads. */
export const extractBackgroundChatDeliveryIdentity = (
  payload: unknown,
): BackgroundChatDeliveryIdentity | null => {
  const root = asRecord(payload);
  if (!root || 'actionIdentifier' in root) return null;

  const responseNotification = asRecord(root.notification);
  const request = asRecord(responseNotification?.request);
  const content = asRecord(request?.content);
  const contentData = asRecord(content?.data);
  const rawData = asRecord(root.data);
  const data = contentData ?? parseJsonRecord(rawData?.dataString) ?? rawData ?? root;

  if (data.type !== 'message') return null;
  const messageId = typeof data.message_id === 'string' ? data.message_id.toLowerCase() : '';
  const peerUserId = typeof data.peer_user_id === 'string' ? data.peer_user_id.toLowerCase() : '';
  if (!isCanonicalReceiptMessageId(messageId) || !USER_ID.test(peerUserId)) return null;
  return { messageId, peerUserId };
};

/**
 * Acknowledges delivery only after the current authenticated recipient reads
 * the exact persisted envelope. The RPC remains the generation/maintenance
 * authority and `p_read=false` prevents a background push from publishing Read.
 */
export const acknowledgeBackgroundChatDelivery = async (
  identity: BackgroundChatDeliveryIdentity,
  dependencies: BackgroundChatDeliveryDependencies,
): Promise<BackgroundChatDeliveryResult> => {
  try {
    const session = await dependencies.getSession();
    if (!session || !USER_ID.test(session.userId) || !session.accessToken) return 'ignored';
    const client = dependencies.createClient(session.accessToken);
    const { data: message, error: messageError, status: messageStatus } = await client
      .from('messages')
      .select('id,sender_id,receiver_id,deleted_for_all,deleted_at,recipient_delivered_at')
      .eq('id', identity.messageId)
      .eq('receiver_id', session.userId)
      .maybeSingle();
    if (messageError) {
      return classifyChatReceiptError({ code: messageError.code, status: messageStatus }) === 'retry'
        ? 'retry'
        : 'ignored';
    }
    if (!message || message.id !== identity.messageId || message.receiver_id !== session.userId ||
      message.sender_id !== identity.peerUserId || message.deleted_for_all || message.deleted_at) return 'ignored';
    if (message.recipient_delivered_at) return 'already_acknowledged';

    // A session switch between the read and mutation retires this task. The
    // bound client still uses the original token, but no request is started.
    const current = await dependencies.getSession();
    if (!current || current.userId !== session.userId || current.accessToken !== session.accessToken) return 'ignored';

    const { data, error, status } = await client.rpc('rpc_ack_chat_receipts' as never, {
      p_peer_user_id: identity.peerUserId,
      p_message_ids: [identity.messageId],
      p_read: false,
    } as never);
    if (error) {
      return classifyChatReceiptError({ code: error.code, status }) === 'retry' ? 'retry' : 'ignored';
    }
    return typeof data === 'number' && data === 0 ? 'already_acknowledged' : 'acknowledged';
  } catch (error) {
    return classifyChatReceiptError(error) === 'retry' ? 'retry' : 'ignored';
  }
};

