import { getApplicationChatSession } from '@/lib/auth/application-chat-owner';
import { createSessionBoundDataClient } from '@/lib/supabase';
import { captureChatGenerationPermission, getRecoveredChatGeneration } from '@/lib/chat/sync/chat-generation-admission';

const beginOwnerDispatch = (ownerUserId: string, requireVerifiedGeneration: boolean) => {
  const owner = getApplicationChatSession().owner;
  const session = owner.snapshot();
  if (!session || session.userId !== ownerUserId) return null;

  const permitted = requireVerifiedGeneration
    ? captureChatGenerationPermission(ownerUserId, session.generation)
    : () => true;
  if (!permitted) return null;
  const recovered = requireVerifiedGeneration ? getRecoveredChatGeneration(ownerUserId) : null;

  const isCurrent = () => permitted() && owner.snapshot()?.generation === session.generation;
  const accessToken = () => {
    if (!permitted()) throw new Error('chat_generation_not_verified');
    return owner.accessToken(session);
  };
  let client: ReturnType<typeof createSessionBoundDataClient> | undefined;

  return {
    ownerUserId,
    sessionGeneration: session.generation,
    recovered,
    isCurrent,
    accessToken,
    assertActive: () => { accessToken(); },
    get client() {
      accessToken();
      return client ??= createSessionBoundDataClient(accessToken);
    },
  };
};

// Discovery must work before Chat is admitted. Its callers only read recovery metadata.
export const beginChatGenerationProbe = (ownerUserId: string) => beginOwnerDispatch(ownerUserId, false);
export type ChatOwnerProbe = NonNullable<ReturnType<typeof beginChatGenerationProbe>>;

export const beginChatOutboxDispatch = (ownerUserId: string) => beginOwnerDispatch(ownerUserId, true);
export type ChatOutboxDispatch = NonNullable<ReturnType<typeof beginChatOutboxDispatch>>;

/** Bind transport authorization to an additional caller lifecycle fence. */
export const bindChatOutboxDispatchToScope = (dispatch: ChatOutboxDispatch): ChatOutboxDispatch => {
  const accessToken = () => {
    if (!dispatch.isCurrent()) throw new Error('chat_dispatch_scope_retired');
    return dispatch.accessToken();
  };
  let client: ReturnType<typeof createSessionBoundDataClient> | undefined;
  return {
    ownerUserId: dispatch.ownerUserId,
    sessionGeneration: dispatch.sessionGeneration,
    recovered: dispatch.recovered,
    isCurrent: () => dispatch.isCurrent(),
    accessToken,
    assertActive: () => { accessToken(); },
    get client() {
      accessToken();
      return client ??= createSessionBoundDataClient(accessToken);
    },
  };
};
