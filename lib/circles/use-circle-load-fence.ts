import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import { getApplicationChatSession } from '@/lib/auth/application-chat-owner';

/** Fence work belonging to one mounted Circles screen and one Chat session incarnation. */
export function useCircleLoadFence(identity: string, expectedOwnerId: string | null) {
  const owner = getApplicationChatSession().owner;
  const sequence = useRef({ load: 0, snapshot: 0 });
  const mounted = useRef(false);
  const currentIdentity = useRef(identity);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; sequence.current.load += 1; sequence.current.snapshot += 1; };
  }, []);
  useLayoutEffect(() => {
    if (currentIdentity.current !== identity) {
      currentIdentity.current = identity;
      sequence.current.load += 1;
      sequence.current.snapshot += 1;
    }
  }, [identity]);
  const subscribe = useCallback((notify: () => void) => owner.subscribe(() => {
    sequence.current.load += 1;
    sequence.current.snapshot += 1;
    notify();
  }), [owner]);
  const getGeneration = useCallback(() => {
    const session = owner.snapshot();
    if (session) return `active:${session.generation}`;
    const lifecycle = owner.lifecycle?.() ?? 'unknown';
    return lifecycle === 'suspended' && owner.offlineOwnerId
      ? `suspended:${owner.offlineOwnerId() ?? 'cold'}` : lifecycle;
  }, [owner]);
  const generation = useSyncExternalStore(subscribe, getGeneration, getGeneration);
  const begin = useCallback((lane: 'load' | 'snapshot' = 'load') => {
    const request = ++sequence.current[lane];
    const capturedIdentity = currentIdentity.current;
    const capturedSession = owner.snapshot();
    return () => {
      const session = owner.snapshot();
      const lifecycle = session ? 'active' : owner.lifecycle?.() ?? 'unknown';
      const suspendedOwner = owner.offlineOwnerId?.();
      return mounted.current && request === sequence.current[lane] && capturedIdentity === currentIdentity.current &&
        lifecycle !== 'retired' && lifecycle !== 'unknown' &&
        (lifecycle !== 'suspended' || (owner.offlineOwnerId != null &&
          (suspendedOwner === null || suspendedOwner === expectedOwnerId))) &&
        (!session || session.userId === expectedOwnerId) &&
        (capturedSession?.userId ?? null) === (session?.userId ?? null) &&
        (capturedSession?.generation ?? null) === (session?.generation ?? null);
    };
  }, [expectedOwnerId, owner]);
  const retireSnapshot = useCallback(() => { sequence.current.snapshot += 1; }, []);

  const session = owner.snapshot();
  const suspendedOwner = owner.offlineOwnerId?.();
  const canDisplay = session ? session.userId === expectedOwnerId : generation === 'initial' || (
    generation.startsWith('suspended:') && (suspendedOwner === null || suspendedOwner === expectedOwnerId)
  );
  return useMemo(() => ({ begin, generation, canDisplay, retireSnapshot }), [begin, canDisplay, generation, retireSnapshot]);
}
