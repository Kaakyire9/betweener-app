// @ts-nocheck
import { act, renderHook } from '@testing-library/react-native';

import { useChatThreads } from '@/lib/chat/hooks/use-chat-threads';
import { ChatRepository } from '@/lib/chat/local/chat-db';

jest.mock('@/lib/chat/local/chat-db', () => ({
  ChatRepository: { getThreads: jest.fn(), observeThreads: jest.fn() },
}));

describe('chat thread observation', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); jest.clearAllMocks(); });

  it('retires a stale in-flight read as soon as a change is observed', async () => {
    let notify = () => {};
    let finishOld!: (value: unknown[]) => void;
    const oldRead = new Promise<unknown[]>((resolve) => { finishOld = resolve; });
    const fresh = [{ id: 'peer', owner_user_id: 'owner', unread_count: 0 }];
    const old = [{ id: 'peer', owner_user_id: 'owner', unread_count: 3 }];
    jest.mocked(ChatRepository.getThreads).mockReturnValueOnce(oldRead as never).mockResolvedValue(fresh as never);
    jest.mocked(ChatRepository.observeThreads).mockImplementation((_owner, listener) => {
      notify = listener;
      return () => {};
    });
    const { result, unmount } = await renderHook(() => useChatThreads({ ownerUserId: 'owner' }));
    await act(async () => { notify(); finishOld(old); await Promise.resolve(); });
    expect(result.current.rows).toEqual([]);
    await act(async () => { jest.advanceTimersByTime(40); await Promise.resolve(); });
    expect(result.current.rows).toEqual(fresh);
    unmount();
  });
});
