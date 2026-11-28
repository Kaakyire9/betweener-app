import { getJwtSessionBinding } from './session-token.ts';

export interface NativeSessionSnapshot { authenticated: true; userId: string; generation: string }
export type NativeSessionLifecycle = 'initial' | 'active' | 'suspended' | 'retired';
export interface NativeSessionOwner {
  snapshot(): NativeSessionSnapshot | null;
  lifecycle?(): NativeSessionLifecycle;
  offlineOwnerId?(): string | null;
  subscribe(listener: () => void): () => void;
  accessToken(expected: NativeSessionSnapshot): string;
}
type Session = { user: { id: string }; access_token: string };

/** Local lifecycle fence fed only by AuthProvider, never an admission authority. */
export function createNativeSessionOwner(now = Date.now, { recoverableSuspension = false } = {}) {
  let epoch = 0, token = '', sessionId = '', expires = 0;
  let lifecycle: NativeSessionLifecycle = 'initial';
  let lastOwnerId: string | null = null;
  let current: NativeSessionSnapshot | null = null;
  const retiredSessions = new Set<string>();
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of [...listeners]) { try { listener(); } catch { /* Other privacy owners must still retire. */ } } };
  const invalidate = () => { if (sessionId) retiredSessions.add(sessionId); ++epoch; token = ''; sessionId = ''; expires = 0; current = null; lastOwnerId = null; lifecycle = 'retired'; notify(); };
  const suspend = () => {
    if (!current) {
      if (lifecycle === 'initial') { lifecycle = 'suspended'; notify(); }
      return;
    }
    ++epoch;
    token = '';
    expires = 0;
    current = null;
    lifecycle = 'suspended';
    notify();
  };
  const snapshot = () => current && expires > now() + 30_000 ? current : null;
  const owner: NativeSessionOwner = {
    snapshot,
    lifecycle: () => lifecycle === 'active' && !snapshot() ? 'suspended' : lifecycle,
    offlineOwnerId: () => lastOwnerId,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    accessToken(expected) {
      const live = snapshot();
      if (!live || live.userId !== expected.userId || live.generation !== expected.generation) {
        throw new Error(recoverableSuspension ? 'chat_unauthenticated' : 'connect_unauthenticated');
      }
      return token;
    },
  };
  return { owner, invalidate,
    isRetiredSession(sessionId: string) { return retiredSessions.has(sessionId); },
    accept(session: Session | null) {
      const binding = getJwtSessionBinding(session?.access_token);
      if (!session && recoverableSuspension) {
        suspend();
        return;
      }
      if (!session || !binding || binding.userId !== session.user.id) {
        invalidate();
        return;
      }
      if (retiredSessions.has(binding.sessionId)) {
        if (!recoverableSuspension) invalidate();
        return;
      }
      if (binding.expiresAt <= now() + 30_000) {
        if (!recoverableSuspension) {
          invalidate();
          return;
        }
        const suspendedOwnerChanged = !current && lifecycle === 'suspended' && lastOwnerId !== binding.userId;
        if (sessionId && sessionId !== binding.sessionId) retiredSessions.add(sessionId);
        sessionId = binding.sessionId;
        lastOwnerId = binding.userId;
        suspend();
        if (suspendedOwnerChanged) notify();
        return;
      }
      const changed = !snapshot() || current?.userId !== binding.userId || sessionId !== binding.sessionId;
      if (sessionId && sessionId !== binding.sessionId) retiredSessions.add(sessionId);
      token = session.access_token; expires = binding.expiresAt; sessionId = binding.sessionId; lastOwnerId = binding.userId;
      lifecycle = 'active';
      if (changed) { current = Object.freeze({ authenticated: true, userId: binding.userId, generation: `auth-epoch-${++epoch}` }); notify(); }
    },
  };
}
