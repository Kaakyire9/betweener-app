type Conversation = { id: string; matchedUser: { userId: string }; unreadCount: number };

/** Unknown is explicit; legacy summary values never supply a versioned badge. */
export function projectPrivateUnreadForList<T extends Conversation>(
  conversations: readonly T[], counts: ReadonlyMap<string, number>, enabled: boolean,
): (T & { unreadKnown?: boolean })[] {
  if (!enabled) return conversations as (T & { unreadKnown?: boolean })[];
  return conversations.map((conversation) => {
    const peer = conversation.matchedUser.userId || conversation.id;
    return { ...conversation, unreadKnown: counts.has(peer), unreadCount: counts.get(peer) ?? 0 };
  });
}
