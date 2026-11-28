import { beforeEach, expect, it, jest } from '@jest/globals';
import { act, render } from '@testing-library/react-native';
import { AppState } from 'react-native';

import ChatRealtimeHydrator from '@/components/ChatRealtimeHydrator';
import { ChatRecoveryStatus } from '@/components/chat/ChatRecoveryStatus';
import { subscribeThreadAncillaryRealtime, subscribeThreadMessageRealtime } from '@/lib/chat/sync/chat-realtime-service';

const mockBlocked = { phase: 'RECOVERY_BLOCKED', permitted: false };
const mockNormal = { phase: 'NORMAL', permitted: true };
const mockRecovered = { phase: 'RECOVERED', permitted: true };
let mockAdmission = mockBlocked;
let mockSession = 'synthetic-session';
let mockAdmissionListener = () => {};
let mockBroadcast: (event: unknown) => void = () => {};
let mockStatus: (status: string) => void = () => {};
let mockNetwork: (state: unknown) => void = () => {};
let mockProjection: (page: unknown) => void = () => {};
const mockResume = jest.fn();
const mockWake = jest.fn();
const mockPrivateWake = jest.fn();
const mockSuspend = jest.fn();
const mockUnsubscribe = jest.fn();
const mockSubscribeRealtime = jest.fn((_owner: string, receive: (event: unknown) => void, status: (value: string) => void) => {
  mockBroadcast = receive;
  mockStatus = status;
  return mockUnsubscribe;
});
const mockDelivery = jest.fn(async () => true);
const mockRecoveredDelivery = jest.fn<(peer: string, ids: string[]) => Promise<boolean>>(async () => true);
const mockToast = jest.fn();
const mockPostgresCallbacks = new Map<string, (payload: unknown) => void>();
const mockRemoveChannel = jest.fn();
const mockBindScope = (generation: string) => {
  const admission = mockAdmission;
  return () => mockAdmission === admission && mockAdmission.permitted && mockSession === generation;
};

beforeEach(() => {
  jest.clearAllMocks();
  mockAdmission = mockBlocked;
  mockSession = 'synthetic-session';
  mockPostgresCallbacks.clear();
});

jest.mock('@/lib/auth-context', () => ({
  useAuth: () => ({ user: { id: 'alice' }, isAuthenticated: true, canPerformAuthenticatedWrites: true }),
}));
jest.mock('@/lib/auth/application-chat-owner', () => ({
  getApplicationChatSession: () => ({ owner: {
    snapshot: () => ({ userId: 'alice', generation: mockSession }),
    subscribe: () => () => {},
  } }),
}));
jest.mock('@/lib/chat/sync/chat-generation-admission', () => ({
  getChatGenerationAdmission: () => mockAdmission,
  captureChatGenerationPermission: (_owner: string, generation: string) => mockBindScope(generation),
  subscribeChatGenerationAdmission: (listener: () => void) => {
    mockAdmissionListener = listener;
    return () => { mockAdmissionListener = () => {}; };
  },
}));
jest.mock('@/lib/chat/sync/chat-owner-mutation-sync', () => ({
  startOwnerChatMutationSync: () => ({ wake: mockWake, resume: mockResume, stop: jest.fn(), suspend: mockSuspend }),
  subscribeChatMutationProjection: (_owner: string, receive: (page: unknown) => void) => {
    mockProjection = receive;
    return () => {};
  },
}));
jest.mock('@/lib/chat/read-state/private-seen-replay', () => ({
  startPrivateSeenReplay: () => ({ wake: mockPrivateWake, suspend: jest.fn(), stop: jest.fn() }),
}));
jest.mock('@/lib/chat/local/chat-db', () => ({
  ChatRepository: { getMutationGenerationState: async () => ({ phase: 'RECOVERY_BLOCKED' }) },
}));
jest.mock('@/lib/realtime/user-chat-broadcast', () => ({
  subscribeUserChatBroadcast: (owner: string, receive: (event: unknown) => void, status: (value: string) => void) =>
    mockSubscribeRealtime(owner, receive, status),
}));
jest.mock('@/lib/presence', () => ({}));
jest.mock('@/lib/supabase', () => ({ supabase: {
  channel() {
    const channel = {
      on: (_event: string, filter: { table: string }, callback: (payload: unknown) => void) => {
        mockPostgresCallbacks.set(filter.table, callback);
        return channel;
      },
      subscribe: () => channel,
    };
    return channel;
  },
  removeChannel: () => mockRemoveChannel(),
} }));
jest.mock('@/lib/chat/outbox/chat-outbox-dispatch', () => ({
  beginChatOutboxDispatch: () => ({ ownerUserId: 'alice', isCurrent: mockBindScope(mockSession) }),
}));
jest.mock('@/lib/chat/delivery-receipts', () => ({
  acknowledgeChatReceipts: (_dispatch: unknown, peer: string, ids: string[]) => mockRecoveredDelivery(peer, ids),
  isCanonicalReceiptMessageId: () => true,
  syncIncomingChatDelivery: () => mockDelivery(),
}));
jest.mock('@/lib/chat/chat-foreground-events', () => ({ emitForegroundChatMessage: () => mockToast() }));
jest.mock('@/lib/chat/active-thread', () => ({ isActiveChatThread: () => false }));
jest.mock('@react-native-community/netinfo', () => ({ addEventListener: (listener: (state: unknown) => void) => {
  mockNetwork = listener;
  return () => {};
} }));
jest.mock('@/hooks/use-color-scheme', () => ({ useColorScheme: () => 'light' }));

it('shows an accessible pause while recovered conversation evidence is unavailable', async () => {
  const { getByRole, getByText } = await render(<ChatRecoveryStatus phase="RECOVERY_BLOCKED" />);
  expect(getByRole('header', { name: 'Chat sync is paused' })).toBeTruthy();
  expect(getByText(/queued messages remain on this device/i)).toBeTruthy();
});

it('wakes private recovery when an incoming projection becomes available', async () => {
  const previousState = AppState.currentState;
  AppState.currentState = 'active';
  mockAdmission = mockNormal;
  const view = await render(<ChatRealtimeHydrator />);
  try {
    mockPrivateWake.mockClear();
    await act(async () => {
      mockProjection({ upserts: [{ id: 'incoming', receiver_user_id: 'alice', sender_user_id: 'peer' }], removals: [] });
    });
    expect(mockPrivateWake).toHaveBeenCalledTimes(1);
    await act(async () => {
      mockProjection({ upserts: [{ id: 'outgoing', receiver_user_id: 'peer', sender_user_id: 'alice' }], removals: [] });
      mockProjection({ upserts: [{ id: 'deleted', receiver_user_id: 'alice', sender_user_id: 'peer', status: 'deleted' }], removals: [] });
    });
    expect(mockPrivateWake).toHaveBeenCalledTimes(1);
  } finally {
    await view.unmount();
    AppState.currentState = previousState;
  }
});

it('retires the old subscription on restore and resumes the recovered pull on network reconnect', async () => {
  const previousState = AppState.currentState;
  AppState.currentState = 'active';
  mockAdmission = mockNormal;
  const view = await render(<ChatRealtimeHydrator />);
  try {
    const previousBroadcast = mockBroadcast;
    const previousStatus = mockStatus;
    await act(async () => {
      mockAdmission = mockRecovered;
      mockAdmissionListener();
      previousStatus('SUBSCRIBED');
      previousBroadcast({ table: 'messages', eventType: 'INSERT', new: { id: 'old-event', receiver_id: 'alice', sender_id: 'peer' } });
    });
    expect(mockUnsubscribe).toHaveBeenCalledTimes(1);
    expect(mockSubscribeRealtime).toHaveBeenCalledTimes(1);
    expect(mockWake).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();

    await act(async () => {
      mockNetwork({ isConnected: false, isInternetReachable: false });
      mockNetwork({ isConnected: true, isInternetReachable: true });
    });
    expect(mockSuspend).toHaveBeenCalledTimes(1);
    expect(mockResume).toHaveBeenCalledTimes(2);
    expect(mockSubscribeRealtime).toHaveBeenCalledTimes(1);
    expect(mockDelivery).toHaveBeenCalledTimes(1);

    await act(async () => {
      mockProjection({ upserts: [{ id: 'authenticated-v2', receiver_user_id: 'alice', sender_user_id: 'peer' }], removals: [] });
    });
    expect(mockRecoveredDelivery).toHaveBeenCalledWith('peer', ['authenticated-v2']);
  } finally {
    await view.unmount();
    AppState.currentState = previousState;
  }
});

it('leaves the replacement session receipt queue intact when a retired receipt completes', async () => {
  const previousState = AppState.currentState;
  AppState.currentState = 'active';
  mockAdmission = mockRecovered;
  let finishOldReceipt!: (success: boolean) => void;
  mockRecoveredDelivery.mockImplementationOnce(() => new Promise(resolve => { finishOldReceipt = resolve; }));
  const view = await render(<ChatRealtimeHydrator />);
  const projection = { upserts: [{ id: 'same-id', receiver_user_id: 'alice', sender_user_id: 'peer' }], removals: [] };
  try {
    await act(async () => { mockProjection(projection); });
    expect(mockRecoveredDelivery).toHaveBeenCalledTimes(1);
    await act(async () => {
      mockAdmission = mockBlocked;
      mockAdmissionListener();
      mockSession = 'replacement-session';
      mockAdmission = mockRecovered;
      mockAdmissionListener();
      mockProjection(projection);
    });
    expect(mockRecoveredDelivery).toHaveBeenCalledTimes(2);
    expect(mockRecoveredDelivery).toHaveBeenNthCalledWith(2, 'peer', ['same-id']);
    await act(async () => { finishOldReceipt(true); });
    expect(mockRecoveredDelivery).toHaveBeenCalledTimes(2);
    expect(mockSubscribeRealtime).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
    AppState.currentState = previousState;
  }
});

it('drops late message and view-once events before React cleanup after an Auth session changes', () => {
  mockAdmission = mockNormal;
  const onInboxInsert = jest.fn();
  const onMessageViewInsert = jest.fn();
  const onStatus = jest.fn();
  const stopMessages = subscribeThreadMessageRealtime({
    currentUserId: 'alice', peerUserId: 'peer', onStatus, onInboxInsert,
    onInboxUpdate: jest.fn(), onSentInsert: jest.fn(), onSentUpdate: jest.fn(), onSystemInsert: jest.fn(),
  });
  const stopAncillary = subscribeThreadAncillaryRealtime({
    currentUserId: 'alice', peerUserId: 'peer', conversationId: 'conversation', onMessageViewInsert,
    onReactionInsert: jest.fn(), onReactionUpdate: jest.fn(), onReactionDelete: jest.fn(),
  });
  const messages = mockBroadcast;
  const status = mockStatus;
  const views = mockPostgresCallbacks.get('message_views')!;
  const message = { table: 'messages', eventType: 'INSERT', new: { receiver_id: 'alice', sender_id: 'peer' } };
  const view = { eventType: 'INSERT', new: { message_id: 'id', viewer_id: 'alice' } };
  try {
    messages(message);
    views(view);
    status('SUBSCRIBED');
    expect(onInboxInsert).toHaveBeenCalledTimes(1);
    expect(onMessageViewInsert).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenCalledTimes(1);

    mockSession = 'replacement-session';
    messages(message);
    views(view);
    status('SUBSCRIBED');
    expect(onInboxInsert).toHaveBeenCalledTimes(1);
    expect(onMessageViewInsert).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenCalledTimes(1);
  } finally {
    stopMessages();
    stopAncillary();
  }
});

it('starts Realtime and delivery checks only in an admitted scope and ignores its late events on hold', async () => {
  const previousState = AppState.currentState;
  AppState.currentState = 'active';
  const view = await render(<ChatRealtimeHydrator />);
  try {
    expect(mockResume).toHaveBeenCalledTimes(1);
    expect(mockSubscribeRealtime).not.toHaveBeenCalled();
    expect(mockDelivery).not.toHaveBeenCalled();

    await act(async () => {
      mockAdmission = mockNormal;
      mockAdmissionListener();
    });
    expect(mockSubscribeRealtime).toHaveBeenCalledTimes(1);
    expect(mockDelivery).toHaveBeenCalledTimes(1);
    const previousBroadcast = mockBroadcast;

    await act(async () => {
      mockAdmission = mockBlocked;
      mockAdmissionListener();
      previousBroadcast({ table: 'messages', eventType: 'INSERT', new: { id: 'old-event', receiver_id: 'alice', sender_id: 'peer' } });
    });
    expect(mockUnsubscribe).toHaveBeenCalledTimes(1);
    expect(mockWake).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();
    expect(mockDelivery).toHaveBeenCalledTimes(1);

    await act(async () => {
      mockAdmission = mockNormal;
      mockAdmissionListener();
      previousBroadcast({ table: 'messages', eventType: 'INSERT', new: { id: 'old-event', receiver_id: 'alice', sender_id: 'peer' } });
    });
    expect(mockSubscribeRealtime).toHaveBeenCalledTimes(2);
    expect(mockDelivery).toHaveBeenCalledTimes(2);
    expect(mockWake).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
    AppState.currentState = previousState;
  }
});
