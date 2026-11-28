import { act, renderHook } from '@testing-library/react-native';
import { describe, expect, it, jest } from '@jest/globals';
import { useEffect, useState } from 'react';

import { useCircleLoadFence } from '@/lib/circles/use-circle-load-fence';

type Session = { userId: string; generation: string } | null;
let session: Session = null;
let lifecycle: 'initial' | 'active' | 'suspended' | 'retired' = 'initial';
let offlineOwner: string | null = null;
let lifecycleAvailable = true;
const listeners = new Set<() => void>();
const owner = {
  snapshot: () => session,
  lifecycle: () => lifecycleAvailable ? (session ? 'active' : lifecycle) : undefined,
  offlineOwnerId: () => offlineOwner,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};

jest.mock('@/lib/auth/application-chat-owner', () => ({
  getApplicationChatSession: () => ({ owner }),
}));

const setSession = (next: Session, state: typeof lifecycle = next ? 'active' : 'suspended') => {
  session = next;
  lifecycle = state;
  if (next) offlineOwner = next.userId;
  else if (state === 'retired') offlineOwner = null;
  for (const listener of listeners) listener();
};

describe('Circles load lifecycle', () => {
  it('retires a suspended load and exposes the recovered generation for reload', async () => {
    session = { userId: 'a', generation: 'one' };
    const hook = await renderHook(() => useCircleLoadFence('a:profile:scope', 'a'));
    const first = hook.result.current.begin();
    expect(first()).toBe(true);
    await act(() => setSession(null));
    expect(first()).toBe(false);
    const offline = hook.result.current.begin();
    expect(offline()).toBe(true);
    await act(() => setSession({ userId: 'a', generation: 'two' }));
    expect(offline()).toBe(false);
    expect(hook.result.current.generation).toBe('active:two');
    expect(hook.result.current.begin()()).toBe(true);
    await hook.unmount();
  });

  it('rejects late A to B to A and overlapping loads, including after unmount', async () => {
    session = { userId: 'a', generation: 'one' };
    const hook = await renderHook(({ identity }) => useCircleLoadFence(identity, identity[0]), { initialProps: { identity: 'a:p:s' } });
    const old = hook.result.current.begin();
    await act(() => setSession({ userId: 'b', generation: 'two' }));
    await hook.rerender({ identity: 'b:q:s' });
    await act(() => setSession({ userId: 'a', generation: 'three' }));
    await hook.rerender({ identity: 'a:p:s' });
    expect(old()).toBe(false);
    const earlier = hook.result.current.begin();
    const latest = hook.result.current.begin();
    const beginAfterUnmount = hook.result.current.begin;
    expect(earlier()).toBe(false);
    expect(latest()).toBe(true);
    await hook.unmount();
    expect(latest()).toBe(false);
    expect(beginAfterUnmount()()).toBe(false);
  });

  it('keeps a cold offline snapshot and rehydrates after the same account recovers', async () => {
    session = null;
    lifecycle = 'initial';
    offlineOwner = null;
    let resolveOld!: (value: string) => void;
    const old = new Promise<string>((resolve) => { resolveOld = resolve; });
    const hook = await renderHook(() => {
      const { begin, generation } = useCircleLoadFence('a:p:s', 'a');
      const [image, setImage] = useState('offline snapshot');
      useEffect(() => {
        const current = begin();
        void (generation.startsWith('active:') ? Promise.resolve('authorized avatar') : old).then((uri) => {
          if (current()) setImage(uri);
        });
      }, [begin, generation]);
      return image;
    });
    expect(hook.result.current).toBe('offline snapshot');
    await act(() => setSession({ userId: 'a', generation: 'new-session' }));
    expect(hook.result.current).toBe('authorized avatar');
    await act(async () => { resolveOld('retired avatar'); await old; });
    expect(hook.result.current).toBe('authorized avatar');
    await hook.unmount();
  });

  it('rejects a load when the live owner belongs to another account', async () => {
    session = { userId: 'b', generation: 'b-session' };
    const hook = await renderHook(() => useCircleLoadFence('a:p:s', 'a'));
    expect(hook.result.current.begin()()).toBe(false);
    await hook.unmount();
  });

  it('hides old content and refuses new work when sign-out retires a suspended owner', async () => {
    session = null;
    lifecycle = 'suspended';
    offlineOwner = 'a';
    const hook = await renderHook(() => useCircleLoadFence('a:p:s', 'a'));
    const offline = hook.result.current.begin();
    expect(hook.result.current.canDisplay).toBe(true);
    await act(() => setSession(null, 'retired'));
    expect(offline()).toBe(false);
    expect(hook.result.current.canDisplay).toBe(false);
    expect(hook.result.current.begin()()).toBe(false);
    await hook.unmount();
  });

  it('keeps offline hydration current while a network load is stalled', async () => {
    session = null;
    lifecycle = 'initial';
    offlineOwner = null;
    const hook = await renderHook(() => useCircleLoadFence('a:p:s', 'a'));
    const snapshot = hook.result.current.begin('snapshot');
    const network = hook.result.current.begin('load');
    expect(snapshot()).toBe(true);
    expect(network()).toBe(true);
    hook.result.current.retireSnapshot();
    expect(snapshot()).toBe(false);
    expect(network()).toBe(true);
    await hook.unmount();
  });

  it('does not restore A while the most recently admitted B session is suspended', async () => {
    session = { userId: 'a', generation: 'a1' };
    offlineOwner = 'a';
    const hook = await renderHook(() => useCircleLoadFence('a:p:s', 'a'));
    await act(() => setSession({ userId: 'b', generation: 'b1' }));
    expect(hook.result.current.canDisplay).toBe(false);
    await act(() => setSession(null));
    expect(hook.result.current.canDisplay).toBe(false);
    expect(hook.result.current.begin()()).toBe(false);
    await hook.unmount();
  });

  it('fails closed for a legacy singleton whose offline status cannot be established', async () => {
    session = null;
    lifecycleAvailable = false;
    const hook = await renderHook(() => useCircleLoadFence('a:p:s', 'a'));
    expect(hook.result.current.canDisplay).toBe(false);
    expect(hook.result.current.begin()()).toBe(false);
    await hook.unmount();
    lifecycleAvailable = true;
  });
});
