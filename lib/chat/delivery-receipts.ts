import type { ChatOutboxDispatch } from './outbox/chat-outbox-dispatch.ts';
import type { MessageType } from '../../components/chat/types.ts';
import { CANONICAL_RECEIPT_SELECT, isCanonicalReceiptColumnsUnavailable } from './canonical-receipts.ts';

const RECEIPT_PAGE_SIZE = 100;
const CANONICAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE_ENVELOPE_FIELDS = 'id,sender_id,receiver_id,text,created_at,message_type,reply_to_message_id,audio_path,storage_path,is_view_once,encrypted_media_path';
const ENVELOPE_FIELDS = `${BASE_ENVELOPE_FIELDS},media_items,media_kind,provider_media`;
type ReceiptEnvelopeIdentity = { id: string; sender_id: string; receiver_id: string };

export const isCanonicalReceiptMessageId = (id: string) => CANONICAL_ID.test(id);

export const selectWithCanonicalReceipts = async <Result extends {
  error: { code?: string; message?: string } | null;
}>(
  fields: string,
  run: (selectFields: string) => PromiseLike<Result>,
): Promise<Result> => {
  const result = await run(`${fields},${CANONICAL_RECEIPT_SELECT}`);
  return isCanonicalReceiptColumnsUnavailable(result.error) ? await run(fields) : result;
};

export const isVisibleReadReceiptCandidate = (
  message: MessageType | null | undefined,
  ownerUserId: string | null | undefined,
  peerUserId: string | null | undefined,
) => Boolean(
  ownerUserId && peerUserId && ownerUserId !== peerUserId &&
  message && message.senderId === peerUserId &&
  isCanonicalReceiptMessageId(message.id) &&
  message.type !== 'system' && !message.deletedForAll &&
  !message.canonicalReceipt?.readAt,
);

export type ChatReceiptSubmission =
  | { kind: 'submitted'; changed: number | null }
  | { kind: 'retry' }
  | { kind: 'rejected' }
  | { kind: 'blocked' }
  | { kind: 'retired' };

/** Unknown errors pause automatic retries until a lifecycle or session change. */
export const classifyChatReceiptError = (error: unknown): 'retry' | 'rejected' | 'blocked' => {
  if (!error || typeof error !== 'object') return 'blocked';
  const details = error as { code?: unknown; status?: unknown };
  const code = typeof details.code === 'string' ? details.code.toUpperCase() : '';
  const status = typeof details.status === 'number' ? details.status : null;
  if (status === 401 || status === 408 || status === 425 || status === 429 || (status !== null && status >= 500) ||
    code === 'PGRST301' || code === 'PGRST003' || /^(08|40|53)/.test(code) ||
    ['57P01', '57P02', '57P03'].includes(code) || error instanceof TypeError) return 'retry';
  if (/^(22|23)/.test(code) || ['42501', '42883', '0A000', 'PGRST202'].includes(code)) return 'rejected';
  return 'blocked';
};

/** A successful submission is not proof of a public read. In particular, the
 * integer result can count a delivery-only change or be zero for several reasons. */
export const submitChatReceipts = async (
  dispatch: ChatOutboxDispatch,
  peerUserId: string,
  messageIds: readonly string[],
  read = false,
): Promise<ChatReceiptSubmission> => {
  const ids = [...new Set(messageIds)].filter(isCanonicalReceiptMessageId);
  if (!dispatch.isCurrent()) return { kind: 'retired' };
  if (ids.length === 0) return { kind: 'rejected' };

  try {
    const args = { p_peer_user_id: peerUserId, p_message_ids: ids, p_read: read };
    const { data, error, status } = dispatch.recovered
      ? await dispatch.client.rpc('rpc_chat_recovered_ack_receipts' as never, {
          ...args,
          p_generation_id: dispatch.recovered.generationId,
          p_target_id: dispatch.recovered.targetId,
          p_permit: dispatch.recovered.permit,
        } as never)
      : await dispatch.client.rpc('rpc_ack_chat_receipts' as never, args as never);
    if (!dispatch.isCurrent()) return { kind: 'retired' };
    if (error) {
      // Authorization, invalid arguments, and unsupported contracts cannot
      // be repaired by a timer. A later session or deployment can retry them.
      return { kind: classifyChatReceiptError({ code: error.code, status }) };
    }
    return { kind: 'submitted', changed: typeof data === 'number' && Number.isSafeInteger(data) && data >= 0
      ? data : null };
  } catch (error) {
    return dispatch.isCurrent() ? { kind: classifyChatReceiptError(error) } : { kind: 'retired' };
  }
};

// Existing callers use this only for request completion, not receipt evidence.
export const acknowledgeChatReceipts = async (
  dispatch: ChatOutboxDispatch,
  peerUserId: string,
  messageIds: readonly string[],
  read = false,
): Promise<boolean> => (await submitChatReceipts(dispatch, peerUserId, messageIds, read)).kind === 'submitted';

/** A provider ticket or a Realtime signal only schedules this authenticated fetch. */
export const syncIncomingChatDelivery = async (
  dispatch: ChatOutboxDispatch,
  isActive: () => boolean,
  messageIds?: readonly string[],
) => {
  const isCurrent = () => isActive() && dispatch.isCurrent();
  let cursor: string | undefined;

  try {
    while (isCurrent()) {
      // Receipt means the recipient device received the persisted message envelope.
      // Attachment bytes can still be downloaded separately on demand.
      const fetchPage = (fields: string) => {
        let query = dispatch.client.from('messages')
          .select(fields)
          .eq('receiver_id', dispatch.ownerUserId)
          .eq('deleted_for_all', false)
          .is('recipient_delivered_at', null)
          .order('id')
          .limit(RECEIPT_PAGE_SIZE);
        if (messageIds) query = query.in('id', messageIds);
        return cursor ? query.gt('id', cursor) : query;
      };
      let { data, error } = await fetchPage(ENVELOPE_FIELDS);
      if (isCurrent() && error?.code === '42703' &&
        /\b(media_items|media_kind|provider_media)\b/i.test(error.message)) {
        ({ data, error } = await fetchPage(BASE_ENVELOPE_FIELDS));
      }
      if (error || !data || !isCurrent()) return false;
      const envelopes = data as unknown as ReceiptEnvelopeIdentity[];
      if (!envelopes.length) return true;

      const idsByPeer = new Map<string, string[]>();
      for (const row of envelopes) {
        if (row.receiver_id !== dispatch.ownerUserId || !isCanonicalReceiptMessageId(row.id)) continue;
        const ids = idsByPeer.get(row.sender_id) ?? [];
        ids.push(row.id);
        idsByPeer.set(row.sender_id, ids);
      }
      for (const [peerUserId, ids] of idsByPeer) {
        if (!isCurrent() || !await acknowledgeChatReceipts(dispatch, peerUserId, ids)) return false;
      }
      if (envelopes.length < RECEIPT_PAGE_SIZE) return true;
      cursor = envelopes[envelopes.length - 1].id;
    }
  } catch {
    // A lifecycle or connection change leaves canonical rows eligible for retry.
  }
  return false;
};
