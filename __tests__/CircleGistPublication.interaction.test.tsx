import { act, renderHook } from '@testing-library/react-native';
import { expect, it } from '@jest/globals';

import type { RelationshipGist } from '@/features/relationship-gists/domain/relationship-gist';
import { useCircleGists } from '@/lib/circles/use-circle-gists';

const saved = [{ id: 'saved' }] as RelationshipGist[];
const live = [{ id: 'live' }] as RelationshipGist[];

it('keeps authoritative empty results when saved hydration finishes later', async () => {
  const hook = await renderHook(() => useCircleGists());
  await act(() => hook.result.current.publish([]));
  expect(hook.result.current.getLiveRevision()).toBe(1);
  await act(() => hook.result.current.hydrate(saved, true));
  expect(hook.result.current.gists).toEqual([]);
  await hook.unmount();
});

it('keeps a published gist result over later saved hydration', async () => {
  const hook = await renderHook(() => useCircleGists());
  await act(() => hook.result.current.publish(live));
  expect(hook.result.current.gists).toEqual(live);
  await act(() => hook.result.current.hydrate(saved, true));
  expect(hook.result.current.gists).toEqual(live);
  await hook.unmount();
});

it('displays a saved snapshot before an independent gist request completes', async () => {
  const hook = await renderHook(() => useCircleGists());
  await act(() => hook.result.current.hydrate(saved, true));
  expect(hook.result.current.gists).toEqual(saved);
  await act(() => hook.result.current.publish(live));
  expect(hook.result.current.gists).toEqual(live);
  await hook.unmount();
});

it('keeps an authoritative empty result over non-preserving snapshot hydration', async () => {
  const hook = await renderHook(() => useCircleGists());
  await act(() => hook.result.current.publish([]));
  await act(() => hook.result.current.hydrate(saved, false));
  expect(hook.result.current.gists).toEqual([]);
  await hook.unmount();
});

it('does not mark cached content as a live result', async () => {
  const hook = await renderHook(() => useCircleGists());
  await act(() => hook.result.current.publish(saved, 'cache'));
  expect(hook.result.current.getLiveRevision()).toBe(0);
  expect(hook.result.current.gists).toEqual(saved);
  await hook.unmount();
});

it('does not replace a live result with an older snapshot on a later load', async () => {
  const hook = await renderHook(() => useCircleGists());
  await act(() => hook.result.current.publish([]));
  await act(() => hook.result.current.hydrate(saved, false, hook.result.current.getLiveRevision() === 0));
  expect(hook.result.current.gists).toEqual([]);
  await hook.unmount();
});

it('allows a later snapshot refresh after a cache-only publication', async () => {
  const hook = await renderHook(() => useCircleGists());
  await act(() => hook.result.current.publish(live, 'cache'));
  await act(() => hook.result.current.hydrate(saved, false, hook.result.current.getLiveRevision() === 0));
  expect(hook.result.current.gists).toEqual(saved);
  await hook.unmount();
});
