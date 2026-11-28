import type { MessageType } from '@/components/chat/types';
import { DURABLE_CHAT_OUTBOX_MAX_ATTEMPTS } from '@/constants/chat';
import { createChatAttachmentId } from '@/lib/chat/attachment-lifecycle';
import { ChatRepository, type ChatPendingOutboxRow } from '@/lib/chat/local/chat-db';
import { chatMessageToLocalRow, safeJsonStringify } from '@/lib/chat/message-mappers';

const buildTextOutboxRow = ({
  ownerUserId,
  threadId,
  message,
}: {
  ownerUserId: string;
  threadId: string;
  message: MessageType;
}): ChatPendingOutboxRow => {
  const now = new Date().toISOString();
  const localMessageId = message.clientMessageId ?? message.id;
  return {
    id: localMessageId,
    local_message_id: localMessageId,
    thread_id: threadId,
    owner_user_id: ownerUserId,
    payload_json: safeJsonStringify({
      kind: 'chat_text_send',
      senderId: ownerUserId,
      receiverId: threadId,
      text: message.providerMedia
        ? ''
        : message.type === 'image'
        ? message.storagePath ? '' : message.imageUrl ?? message.text
        : message.type === 'video'
        ? message.storagePath ? '' : message.videoUrl ?? message.text
        : message.text,
      messageType: message.providerMedia ? 'provider_expression' : message.type,
      clientMessageId: localMessageId,
      replyToMessageId: message.replyToId ?? null,
      storagePath: message.storagePath ?? null,
      providerMedia: message.providerMedia ?? null,
      metadataJson: safeJsonStringify(message),
    }) ?? '{}',
    attempt_count: 0,
    max_attempts: DURABLE_CHAT_OUTBOX_MAX_ATTEMPTS,
    next_retry_at: null,
    status: 'queued',
    error_code: null,
    error_message: null,
    created_at: now,
    updated_at: now,
  };
};

export const enqueueLocalTextMessage = async ({
  ownerUserId,
  threadId,
  message,
}: {
  ownerUserId: string;
  threadId: string;
  message: MessageType;
}) => {
  const queuedMessage: MessageType = { ...message, status: 'queued', sendErrorCode: undefined };
  await ChatRepository.enqueueMessageWithOutbox(
    ownerUserId,
    threadId,
    chatMessageToLocalRow(ownerUserId, threadId, queuedMessage),
    buildTextOutboxRow({ ownerUserId, threadId, message: queuedMessage }),
  );
  return queuedMessage;
};

export const buildVoiceOutboxRow = ({
  ownerUserId,
  threadId,
  message,
  localUri,
  fileName,
  contentType,
  durationSeconds,
  waveform,
}: {
  ownerUserId: string;
  threadId: string;
  message: MessageType;
  localUri: string;
  fileName: string;
  contentType: string;
  durationSeconds: number;
  waveform: number[];
}): ChatPendingOutboxRow => {
  const now = new Date().toISOString();
  const localMessageId = message.clientMessageId ?? message.id;
  return {
    id: localMessageId,
    local_message_id: localMessageId,
    thread_id: threadId,
    owner_user_id: ownerUserId,
    payload_json: safeJsonStringify({
      kind: 'chat_voice_send',
      senderId: ownerUserId,
      receiverId: threadId,
      clientMessageId: localMessageId,
      localUri,
      fileName,
      contentType,
      attachmentId: createChatAttachmentId(),
      durationSeconds,
      waveform,
      replyToMessageId: message.replyToId ?? null,
    }) ?? '{}',
    attempt_count: 0,
    max_attempts: DURABLE_CHAT_OUTBOX_MAX_ATTEMPTS,
    next_retry_at: null,
    status: 'queued',
    error_code: null,
    error_message: null,
    created_at: now,
    updated_at: now,
  };
};
