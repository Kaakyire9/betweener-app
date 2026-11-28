import { describe, expect, it, jest } from '@jest/globals';

import { subscribeUserChatBroadcast } from '@/lib/realtime/user-chat-broadcast';
import { subscribeThreadMessageRealtime } from '@/lib/chat/sync/chat-realtime-service';
import { supabase } from '@/lib/supabase';

const mockHandlers: Record<string, (payload: unknown) => void> = {};
let mockScopeCurrent = true;
const mockChannel = {
  on: jest.fn((_type: string, filter: { event: string }, handler: (payload: unknown) => void) => {
    mockHandlers[filter.event] = handler;
    return mockChannel;
  }),
  subscribe: jest.fn(() => mockChannel),
};

jest.mock('@/lib/supabase', () => ({
  supabase: {
    realtime: { setAuth: jest.fn(async () => {}) },
    channel: jest.fn(() => mockChannel),
    removeChannel: jest.fn(async () => {}),
  },
}));
jest.mock('@/lib/chat/sync/chat-realtime-admission', () => ({
  captureOrdinaryChatRealtimeScope: () => () => mockScopeCurrent,
}));
jest.mock('@/lib/presence', () => ({
  buildPairScopedRealtimeTopic: jest.fn(),
  buildUserScopedRealtimeTopic: jest.fn(),
}));

describe('user chat broadcast', () => {
  it('normalizes actual broadcast_changes rows and keeps legacy envelopes compatible', async () => {
    jest.useFakeTimers();
    const receive = jest.fn();
    const stop = subscribeUserChatBroadcast('test-owner', receive);
    await Promise.resolve();
    await Promise.resolve();

    const sender = { id: 'message', sender_id: 'sender', receiver_id: 'recipient' };
    const read = { ...sender, recipient_read_at: '2026-11-25T10:00:00Z' };
    mockHandlers.INSERT({ payload: { table: 'messages', record: sender, old_record: null } });
    mockHandlers.UPDATE({ payload: { table: 'messages', record: read, old_record: sender } });
    mockHandlers.DELETE({ payload: { table: 'messages', record: null, old_record: read } });
    mockHandlers.UPDATE({ payload: { table: 'system_messages', new: read, old: sender } });
    mockHandlers.UPDATE({ payload: { table: 'unrelated', record: read } });
    mockHandlers.UPDATE({ payload: { table: 'messages', record: [], old_record: 'invalid' } });

    expect(receive.mock.calls.map(([change]) => change)).toEqual([
      { eventType: 'INSERT', table: 'messages', new: sender, old: null },
      { eventType: 'UPDATE', table: 'messages', new: read, old: sender },
      { eventType: 'DELETE', table: 'messages', new: null, old: read },
      { eventType: 'UPDATE', table: 'system_messages', new: read, old: sender },
      { eventType: 'UPDATE', table: 'messages', new: null, old: null },
    ]);
    stop();
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  it('delivers receipt updates only to a current thread with matching participants', async () => {
    jest.useFakeTimers();
    mockScopeCurrent = true;
    const sentUpdate = jest.fn();
    const callbacks = {
      onStatus: jest.fn(), onInboxInsert: jest.fn(), onInboxUpdate: jest.fn(),
      onSentInsert: jest.fn(), onSentUpdate: sentUpdate, onSystemInsert: jest.fn(),
    };
    const stop = subscribeThreadMessageRealtime({ currentUserId: 'sender', peerUserId: 'recipient', ...callbacks });
    await Promise.resolve();
    await Promise.resolve();

    const receipt = { id: 'message', sender_id: 'sender', receiver_id: 'recipient',
      recipient_delivered_at: '2026-11-25T10:00:00Z', recipient_read_at: '2026-11-25T10:00:01Z' };
    const send = (record: object) => mockHandlers.UPDATE({ payload: { table: 'messages', record } });
    send(receipt);
    send({ ...receipt, receiver_id: 'someone-else' });
    expect(sentUpdate).toHaveBeenCalledTimes(1);
    expect(sentUpdate).toHaveBeenCalledWith(receipt);
    mockScopeCurrent = false;
    send(receipt);
    expect(sentUpdate).toHaveBeenCalledTimes(1);
    stop();
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  it('retries a failed initial authentication and subscribes after it recovers', async () => {
    jest.useFakeTimers();
    const authenticate = supabase.realtime.setAuth as jest.Mock<() => Promise<void>>;
    authenticate.mockClear().mockRejectedValueOnce(new Error('temporary')).mockResolvedValue(undefined);
    const status = jest.fn();
    const stop = subscribeUserChatBroadcast('retry-owner', jest.fn(), status);
    await jest.advanceTimersByTimeAsync(0);
    expect(status).toHaveBeenCalledWith('CHANNEL_ERROR');
    expect(authenticate).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(999);
    expect(authenticate).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(authenticate).toHaveBeenCalledTimes(2);
    expect(supabase.channel).toHaveBeenCalledWith('user:retry-owner:chat', { config: { private: true } });
    stop();
    await jest.advanceTimersByTimeAsync(1000);
    jest.useRealTimers();
  });

  it('cancels authentication retries when the last subscriber leaves', async () => {
    jest.useFakeTimers();
    const authenticate = supabase.realtime.setAuth as jest.Mock<() => Promise<void>>;
    authenticate.mockClear().mockRejectedValue(new Error('temporary'));
    const stop = subscribeUserChatBroadcast('leaving-owner', jest.fn());
    await jest.advanceTimersByTimeAsync(0);
    expect(authenticate).toHaveBeenCalledTimes(1);
    stop();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(authenticate).toHaveBeenCalledTimes(1);
    authenticate.mockResolvedValue(undefined);
    jest.useRealTimers();
  });

  it('backs off repeated initial failures without accelerating for extra subscribers', async () => {
    jest.useFakeTimers();
    const authenticate = supabase.realtime.setAuth as jest.Mock<() => Promise<void>>;
    authenticate.mockClear().mockRejectedValue(new Error('temporary'));
    const stopFirst = subscribeUserChatBroadcast('backoff-owner', jest.fn());
    await jest.advanceTimersByTimeAsync(0);
    const stopSecond = subscribeUserChatBroadcast('backoff-owner', jest.fn());
    await jest.advanceTimersByTimeAsync(999);
    expect(authenticate).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(authenticate).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1999);
    expect(authenticate).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(authenticate).toHaveBeenCalledTimes(3);
    stopFirst();
    stopSecond();
    await jest.advanceTimersByTimeAsync(1000);
    authenticate.mockResolvedValue(undefined);
    jest.useRealTimers();
  });
});
