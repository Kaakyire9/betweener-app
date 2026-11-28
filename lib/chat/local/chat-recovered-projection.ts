import { normalizeCanonicalReceipt, getCanonicalReceiptStatus } from '@/lib/chat/canonical-receipts';
import type {
  ChatHistoricalRecoveryEntry,
  ChatMessageRow,
  ChatRecoveredConversation,
  ChatRecoveredFeed,
  ChatRecoverySnapshotCheckpoint,
} from '@/lib/chat/local/chat-schema';

export type RecoveredChatSnapshotReady = Omit<ChatRecoverySnapshotCheckpoint, 'pageAck'> & ChatRecoveredFeed;
export type RecoveredChatConversationChange = ChatRecoveredConversation | { peerId: string; removed: true };
export type RecoveredChatMutationPage = {
  entries: ChatHistoricalRecoveryEntry[];
  conversations: RecoveredChatConversationChange[];
  nextCursor: string;
  hasMore: boolean;
};

type RecoveredMessage = {
  id: string;
  senderId: string;
  receiverId: string;
  body: string | null;
  messageType: ChatMessageRow['message_type'];
  createdAt: string;
  editedAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
  privateSeen: boolean;
  reactions: { userId: string; emoji: string }[];
  mediaRequiresReauthorization: boolean;
};

export function readRecoveredChatMessage(ownerUserId: string, messageJson: string): ChatMessageRow {
  const row = JSON.parse(messageJson) as RecoveredMessage;
  if (row.senderId === row.receiverId || ![row.senderId, row.receiverId].includes(ownerUserId)) {
    throw new Error('chat_recovered_projection_invalid_owner');
  }
  const outgoing = row.senderId === ownerUserId;
  const receipt = normalizeCanonicalReceipt({ deliveredAt: row.deliveredAt ?? undefined, readAt: row.readAt ?? undefined });
  return {
    id: row.id,
    local_id: null,
    owner_user_id: ownerUserId,
    thread_id: outgoing ? row.receiverId : row.senderId,
    sender_user_id: row.senderId,
    receiver_user_id: row.receiverId,
    body: row.body,
    message_type: row.messageType,
    status: outgoing ? getCanonicalReceiptStatus(receipt) : row.privateSeen ? 'read' : 'sent',
    direction: outgoing ? 'outgoing' : 'incoming',
    created_at: row.createdAt,
    server_created_at: row.createdAt,
    edited_at: row.editedAt,
    deleted_at: null,
    reply_to_message_id: null,
    is_view_once: 0,
    local_only: 0,
    error_code: null,
    metadata_json: JSON.stringify({
      reactions: row.reactions, mediaRequiresReauthorization: row.mediaRequiresReauthorization,
    }),
    remote_updated_at: row.editedAt ?? row.createdAt,
    local_updated_at: row.editedAt ?? row.createdAt,
    recipient_delivered_at: receipt?.deliveredAt ?? null,
    recipient_read_at: receipt?.readAt ?? null,
  };
}
