import type { ChatOutboxDispatch } from '@/lib/chat/outbox/chat-outbox-dispatch';
import type { Database } from '@/supabase/types/database';

/**
 * Kept as a fail-closed compatibility seam for any older local caller. View-once
 * media must be encrypted on the sender's device before it is uploaded.
 */
export const moderateEncryptAndSendViewOnceImage = async (_input: {
  senderId: string;
  receiverId: string;
  clientMessageId: string;
  attachmentId: string;
  localUri: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  replyToMessageId?: string | null;
}, _dispatch: ChatOutboxDispatch): Promise<Database['public']['Tables']['messages']['Row']> => {
  throw new Error('view_once_plaintext_disabled');
};
