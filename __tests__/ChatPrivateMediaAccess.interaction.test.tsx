import { expect, it, jest } from '@jest/globals';
import { act, renderHook } from '@testing-library/react-native';
import type { MessageType } from '@/components/chat/types';
import { useChatMediaAccess } from '@/lib/chat/hooks/use-chat-media-access';
import type { PrivateMediaOwner } from '@/lib/offline/private-media-cache';

const path = 'synthetic/message/photo.jpg';
const messages: MessageType[] = [{
  id: 'fixture',
  type: 'image',
  senderId: 'sender',
  text: '',
  timestamp: new Date(0),
  reactions: [],
  storagePath: path,
}];

const deferred = () => {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>((done) => { resolve = done; });
  return { promise, resolve };
};

it('retires a signing result and obtains fresh private access after A to B to A', async () => {
  let generation = 'a-1';
  const makeOwner = (userId: string, identity: string): PrivateMediaOwner => ({
    userId,
    generation: identity,
    isCurrent: () => generation === identity,
    scopeKey: (sourceKey) => `owner/${userId}/${sourceKey}`,
  });
  const firstRequest = deferred();
  const firstSign = jest.fn(() => firstRequest.promise);
  const newSign = jest.fn(async () => 'https://synthetic.example/new-signature');
  const { result, rerender } = await renderHook(
    ({ owner, signUrl }: { owner: PrivateMediaOwner; signUrl: () => Promise<string> }) =>
      useChatMediaAccess({ owner, messages, online: true, signUrl }),
    { initialProps: { owner: makeOwner('a', 'a-1'), signUrl: firstSign } },
  );
  expect(firstSign).toHaveBeenCalledTimes(1);
  const staleResolve = result.current.resolvePath;
  generation = 'b-1';
  await rerender({ owner: makeOwner('b', 'b-1'), signUrl: newSign });
  generation = 'a-2';
  await rerender({ owner: makeOwner('a', 'a-2'), signUrl: newSign });
  await act(async () => {
    firstRequest.resolve('https://synthetic.example/retired-signature');
    await firstRequest.promise;
    expect(await staleResolve(path)).toBeNull();
  });
  expect(newSign).toHaveBeenCalledTimes(2);
  expect(result.current.urisByPath[path]).toBe('https://synthetic.example/new-signature');
});
