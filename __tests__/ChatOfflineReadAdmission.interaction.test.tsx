import { beforeEach, expect, it, jest } from '@jest/globals';
import { act, render, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';

import { useChatOfflineReadAdmission } from '@/lib/chat/hooks/use-chat-offline-read-admission';
import { ChatRepository } from '@/lib/chat/local/chat-db';

const mockOwnerUserId = '11111111-1111-4111-8111-111111111111';
const mockGeneration = { generationId: '22222222-2222-4222-8222-222222222222', targetId: '33333333-3333-4333-8333-333333333333' };
let mockSession: { userId: string; generation: string } | null = { userId: mockOwnerUserId, generation: 'session-a1' };
let mockOwnerListener = () => {};
let mockLifecycle: 'active' | 'suspended' | 'retired' = 'active';
let mockOfflineOwner: string | null = mockOwnerUserId;
const mockOwner = {
  snapshot: () => mockSession,
  lifecycle: () => mockLifecycle,
  offlineOwnerId: () => mockOfflineOwner,
  subscribe: (listener: () => void) => {
    mockOwnerListener = listener;
    return () => { mockOwnerListener = () => {}; };
  },
};

jest.mock('@/lib/auth/application-chat-owner', () => ({
  getApplicationChatSession: () => ({ owner: mockOwner }),
}));
jest.mock('@/lib/chat/local/chat-db', () => ({ ChatRepository: {
  getMutationGenerationState: jest.fn(),
} }));

function Harness({ permitted = false }: { permitted?: boolean }) {
  const offline = useChatOfflineReadAdmission(mockOwnerUserId, { permitted });
  return <Text>{offline.lease?.ownerBinding ?? 'denied'}</Text>;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSession = { userId: mockOwnerUserId, generation: 'session-a1' };
  mockLifecycle = 'active';
  mockOfflineOwner = mockOwnerUserId;
  jest.mocked(ChatRepository.getMutationGenerationState).mockResolvedValue({
    phase: 'NORMAL', active: mockGeneration, observed: mockGeneration, cursor: '7:9', persisted: true,
  });
});

it('admits persisted local continuity while server admission is temporarily blocked', async () => {
  const screen = await render(<Harness />);
  await waitFor(() => expect(screen.getByText('active:session-a1')).toBeTruthy());
  await screen.unmount();
});

it('denies mismatched durable evidence and retires A-to-B-to-A owner replacement', async () => {
  jest.mocked(ChatRepository.getMutationGenerationState).mockResolvedValueOnce({
    phase: 'NORMAL', active: mockGeneration,
    observed: { ...mockGeneration, targetId: mockOwnerUserId }, cursor: '7:9', persisted: true,
  });
  const mismatch = await render(<Harness />);
  await waitFor(() => expect(mismatch.getByText('denied')).toBeTruthy());
  await mismatch.unmount();

  jest.mocked(ChatRepository.getMutationGenerationState).mockResolvedValue({
    phase: 'NORMAL', active: mockGeneration, observed: mockGeneration, cursor: '7:9', persisted: true,
  });
  const replaced = await render(<Harness />);
  await waitFor(() => expect(replaced.getByText('active:session-a1')).toBeTruthy());
  await act(async () => {
    mockSession = { userId: mockOwnerUserId, generation: 'session-a2' };
    mockOwnerListener();
  });
  await waitFor(() => expect(replaced.getByText('active:session-a2')).toBeTruthy());
  expect(jest.mocked(ChatRepository.getMutationGenerationState).mock.calls.length).toBeGreaterThanOrEqual(2);
  await replaced.unmount();
});

it('keeps the same owner cache available during recoverable Auth suspension', async () => {
  mockSession = null;
  mockLifecycle = 'suspended';
  const screen = await render(<Harness />);
  await waitFor(() => expect(screen.getByText(`suspended:${mockOwnerUserId}`)).toBeTruthy());
  await act(async () => {
    mockOfflineOwner = '44444444-4444-4444-8444-444444444444';
    mockOwnerListener();
  });
  await waitFor(() => expect(screen.getByText('denied')).toBeTruthy());
  await screen.unmount();
});

it('does not create an offline lease while normal server admission is active', async () => {
  const screen = await render(<Harness permitted />);
  await waitFor(() => expect(screen.getByText('denied')).toBeTruthy());
  expect(ChatRepository.getMutationGenerationState).not.toHaveBeenCalled();
  await screen.unmount();
});
