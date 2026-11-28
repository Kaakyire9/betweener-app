// @ts-nocheck
import { act, renderHook } from '@testing-library/react-native';

import { useVersionedPrivateUnreadList } from '@/lib/chat/hooks/use-versioned-private-unread-list';
import { ChatRepository } from '@/lib/chat/local/chat-db';
import { beginChatOutboxDispatch } from '@/lib/chat/outbox/chat-outbox-dispatch';
import { subscribeChatGenerationAdmission } from '@/lib/chat/sync/chat-generation-admission';
import { fetchVersionedPrivateUnread } from '@/lib/chat/sync/chat-private-unread-versioned-fetch';
import { filterPrivateUnreadReadyPeers } from '@/lib/chat/local/chat-private-unread-store';
import { subscribeChatMutationProjection } from '@/lib/chat/sync/chat-owner-mutation-sync';
import { subscribeToNetworkRestored } from '@/lib/network-recovery';
import { AppState } from 'react-native';

jest.mock('@/lib/chat/local/chat-db', () => ({
  ChatRepository: { observeThreads: jest.fn(), getMutationGenerationState: jest.fn() },
}));
jest.mock('@/lib/chat/outbox/chat-outbox-dispatch', () => ({ beginChatOutboxDispatch: jest.fn() }));
jest.mock('@/lib/chat/sync/chat-generation-admission', () => ({ subscribeChatGenerationAdmission: jest.fn() }));
jest.mock('@/lib/chat/sync/chat-private-unread-versioned-fetch', () => ({ fetchVersionedPrivateUnread: jest.fn() }));
jest.mock('@/lib/chat/local/chat-private-unread-store', () => ({ filterPrivateUnreadReadyPeers: jest.fn() }));
jest.mock('@/lib/chat/sync/chat-owner-mutation-sync', () => ({ subscribeChatMutationProjection: jest.fn() }));
jest.mock('@/lib/network-recovery', () => ({ subscribeToNetworkRestored: jest.fn() }));

const generation = { generationId: 'gen', targetId: 'target' };
describe('versioned private unread list', () => {
  let originalAppState: typeof AppState.currentState;
  beforeEach(() => {
    jest.useFakeTimers();
    originalAppState = AppState.currentState;
    AppState.currentState = 'active';
    jest.mocked(filterPrivateUnreadReadyPeers).mockImplementation(async (_owner, _generation, peers) => [...peers]);
    jest.mocked(subscribeChatMutationProjection).mockReturnValue(() => {});
    jest.mocked(subscribeToNetworkRestored).mockReturnValue(() => {});
  });
  afterEach(() => { AppState.currentState = originalAppState; jest.clearAllTimers(); jest.useRealTimers(); jest.restoreAllMocks(); jest.clearAllMocks(); });

  it('keeps old revision pages unknown and recovers them without blocking newer pages', async () => {
    let notify = () => {};
    jest.mocked(ChatRepository.observeThreads).mockImplementation((_owner, listener) => { notify = listener; return () => {}; });
    jest.mocked(subscribeChatGenerationAdmission).mockReturnValue(() => {});
    jest.mocked(ChatRepository.getMutationGenerationState).mockResolvedValue({ phase: 'NORMAL', active: generation, observed: generation } as never);
    jest.mocked(beginChatOutboxDispatch).mockReturnValue({ recovered: null, isCurrent: () => true } as never);
    let calls = 0;
    jest.mocked(fetchVersionedPrivateUnread).mockImplementation(async (_dispatch, _generation, peers) => {
      calls++;
      return { kind: 'available', snapshot: { ...generation, revision: calls === 1 ? '1' : '2',
        rows: peers.map((peerId) => ({ peerId, unread: peerId === 'p000' ? 0 : 1 })) } };
    });
    const peers = Array.from({ length: 101 }, (_, index) => `p${String(index).padStart(3, '0')}`);
    const { result, unmount } = await renderHook(() => useVersionedPrivateUnreadList('owner', peers, true));
    await act(async () => { jest.advanceTimersByTime(80); for (let i = 0; i < 15; i++) await Promise.resolve(); });
    expect(result.current.has('p000')).toBe(false);
    expect(result.current.get('p050')).toBe(1);
    expect(result.current.get('p100')).toBe(1);
    await act(async () => { jest.advanceTimersByTime(5000); for (let i = 0; i < 15; i++) await Promise.resolve(); });
    expect(result.current.size).toBe(101);
    expect(result.current.get('p000')).toBe(0);
    await act(async () => { notify(); });
    expect(result.current.size).toBe(0);
    unmount();
  });

  it('does not publish a reply after an owner change or mutation notification', async () => {
    let notify = () => {};
    let finish!: (value: unknown) => void;
    jest.mocked(ChatRepository.observeThreads).mockImplementation((_owner, listener) => { notify = listener; return () => {}; });
    jest.mocked(subscribeChatGenerationAdmission).mockReturnValue(() => {});
    jest.mocked(ChatRepository.getMutationGenerationState).mockResolvedValue({ phase: 'NORMAL', active: generation, observed: generation } as never);
    jest.mocked(beginChatOutboxDispatch).mockReturnValue({ recovered: null, isCurrent: () => true } as never);
    jest.mocked(fetchVersionedPrivateUnread).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const { result, unmount } = await renderHook(() => useVersionedPrivateUnreadList('owner', ['peer'], true));
    await act(async () => { jest.advanceTimersByTime(80); for (let i = 0; i < 8; i++) await Promise.resolve(); });
    await act(async () => { notify(); finish({ kind: 'available', snapshot: { ...generation, revision: '1', rows: [{ peerId: 'peer', unread: 4 }] } }); await Promise.resolve(); });
    expect(result.current.size).toBe(0);
    unmount();
  });

  it('retries after rejecting a cross-generation page instead of keeping mixed badges', async () => {
    jest.mocked(ChatRepository.observeThreads).mockReturnValue(() => {});
    jest.mocked(subscribeChatGenerationAdmission).mockReturnValue(() => {});
    jest.mocked(ChatRepository.getMutationGenerationState).mockResolvedValue({ phase: 'NORMAL', active: generation, observed: generation } as never);
    jest.mocked(beginChatOutboxDispatch).mockReturnValue({ recovered: null, isCurrent: () => true } as never);
    let calls = 0;
    jest.mocked(fetchVersionedPrivateUnread).mockImplementation(async (_dispatch, _generation, peers) => {
      calls++;
      return { kind: 'available', snapshot: { ...generation, generationId: calls === 2 ? 'other' : 'gen', revision: '1',
        rows: peers.map((peerId) => ({ peerId, unread: 1 })) } };
    });
    const peers = Array.from({ length: 51 }, (_, index) => `p${String(index).padStart(3, '0')}`);
    const { result, unmount } = await renderHook(() => useVersionedPrivateUnreadList('owner', peers, true));
    await act(async () => { jest.advanceTimersByTime(80); for (let i = 0; i < 15; i++) await Promise.resolve(); });
    expect(result.current.size).toBe(0);
    await act(async () => { jest.advanceTimersByTime(5000); for (let i = 0; i < 15; i++) await Promise.resolve(); });
    expect(result.current.size).toBe(51);
    unmount();
  });

  it('invalidates on an owner-feed page, reconnect and foreground without a thread-row change', async () => {
    let projection = () => {};
    let reconnect = () => {};
    let foreground = (_state: string) => {};
    jest.mocked(ChatRepository.observeThreads).mockReturnValue(() => {});
    jest.mocked(subscribeChatGenerationAdmission).mockReturnValue(() => {});
    jest.mocked(subscribeChatMutationProjection).mockImplementation((_owner, listener) => { projection = () => listener({ upserts: [], removals: [] }); return () => {}; });
    jest.mocked(subscribeToNetworkRestored).mockImplementation((listener) => { reconnect = listener; return () => {}; });
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => { foreground = listener as typeof foreground; return { remove() {} }; });
    jest.mocked(ChatRepository.getMutationGenerationState).mockResolvedValue({ phase: 'NORMAL', active: generation, observed: generation } as never);
    jest.mocked(beginChatOutboxDispatch).mockReturnValue({ recovered: null, isCurrent: () => true } as never);
    jest.mocked(fetchVersionedPrivateUnread).mockResolvedValue({ kind: 'available', snapshot: { ...generation, revision: '2', rows: [{ peerId: 'peer', unread: 0 }] } });
    const { result, unmount } = await renderHook(() => useVersionedPrivateUnreadList('owner', ['peer'], true));
    const runRefresh = async () => { await act(async () => { jest.advanceTimersByTime(80); for (let i = 0; i < 12; i++) await Promise.resolve(); }); };
    await runRefresh();
    expect(result.current.get('peer')).toBe(0);
    await act(async () => { projection(); });
    expect(result.current.size).toBe(0);
    await runRefresh();
    await act(async () => { reconnect(); });
    expect(result.current.size).toBe(0);
    await runRefresh();
    const callsBeforeBackground = jest.mocked(fetchVersionedPrivateUnread).mock.calls.length;
    await act(async () => { foreground('background'); jest.advanceTimersByTime(60_000); for (let i = 0; i < 5; i++) await Promise.resolve(); });
    expect(jest.mocked(fetchVersionedPrivateUnread).mock.calls.length).toBe(callsBeforeBackground);
    await act(async () => { foreground('active'); });
    expect(result.current.size).toBe(0);
    await runRefresh();
    expect(result.current.get('peer')).toBe(0);
    unmount();
  });
});
