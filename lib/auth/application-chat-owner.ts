import { createNativeSessionOwner } from './native-session-owner.ts';

const name = Symbol.for('betweener.auth.chat-session');
const storage = globalThis as unknown as Record<
  symbol,
  ReturnType<typeof createNativeSessionOwner> | undefined
>;

/** Unrequested auth loss retires Chat work while a trusted SDK session can recover. */
export const getApplicationChatSession = () =>
  storage[name] ??
  (storage[name] = createNativeSessionOwner(Date.now, { recoverableSuspension: true }));
