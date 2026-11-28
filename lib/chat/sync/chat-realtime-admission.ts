import { getApplicationChatSession } from '@/lib/auth/application-chat-owner';

import { captureChatGenerationPermission, getChatGenerationAdmission } from './chat-generation-admission';

/** Legacy Realtime events carry no recovery proof, so only healthy Chat can consume them. */
export function captureOrdinaryChatRealtimeScope(ownerUserId: string) {
  const session = getApplicationChatSession().owner.snapshot();
  if (session?.userId !== ownerUserId || getChatGenerationAdmission(ownerUserId).phase !== 'NORMAL') return null;
  return captureChatGenerationPermission(ownerUserId, session.generation);
}
