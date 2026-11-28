import { beforeEach, expect, it, jest } from '@jest/globals';
import { render } from '@testing-library/react-native';

import { RecoveredChatList, RecoveredChatThread } from '@/components/chat/RecoveredChatProjection';

const mockRecovered = { phase: 'RECOVERED', permitted: true };
let mockAdmission = mockRecovered;
const mockConversation = { peerId: 'peer', peerName: 'Visible peer', canSend: true, unreadCount: 1 };
const mockConversations = jest.fn<(owner: string) => Promise<typeof mockConversation[]>>();
const mockGetConversation = jest.fn<(owner: string, peer: string) => Promise<typeof mockConversation | null>>();
const mockGetMessages = jest.fn<(owner: string, peer: string, options: { limit: number }) => Promise<unknown[]>>();
const mockHeld = jest.fn<(_owner: string, _peer?: string) => Promise<number>>(async () => 1);
const mockPush = jest.fn();

jest.mock('expo-router', () => ({ router: { push: (route: unknown) => mockPush(route), back: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'View' }));
jest.mock('react-native/Libraries/Components/Pressable/Pressable', () => ({ __esModule: true, default: 'MockPressable' }));
jest.mock('react-native/Libraries/Lists/FlatList', () => ({
  __esModule: true,
  default: ({ data, keyExtractor, renderItem, ListEmptyComponent }: {
    data: unknown[];
    keyExtractor: (item: unknown) => string;
    renderItem: (value: { item: unknown }) => React.ReactNode;
    ListEmptyComponent: React.ReactNode;
  }) => {
    const { View } = jest.requireActual<typeof import('react-native')>('react-native');
    return data.length
      ? <>{data.map(item => <View key={keyExtractor(item)}>{renderItem({ item })}</View>)}</>
      : ListEmptyComponent;
  },
}));
jest.mock('@/hooks/use-color-scheme', () => ({ useColorScheme: () => 'light' }));
jest.mock('@/components/chat/RecoveredChatMedia', () => ({ RecoveredChatMedia: () => null }));
jest.mock('@/lib/chat/hooks/use-chat-recovery-admission', () => ({ useChatRecoveryAdmission: () => mockAdmission }));
jest.mock('@/lib/chat/sync/chat-generation-admission', () => ({ getChatGenerationAdmission: () => mockAdmission }));
jest.mock('@/lib/chat/local/chat-db', () => ({ ChatRepository: {
  getRecoveredConversations: (...args: Parameters<typeof mockConversations>) => mockConversations(...args),
  getRecoveredConversation: (...args: Parameters<typeof mockGetConversation>) => mockGetConversation(...args),
  getRecoveredMessages: (...args: Parameters<typeof mockGetMessages>) => mockGetMessages(...args),
  getRecoveredPendingCount: (...args: Parameters<typeof mockHeld>) => mockHeld(...args),
  observeThreads: () => () => {},
  observeMessages: () => () => {},
} }));

beforeEach(() => {
  jest.clearAllMocks();
  mockAdmission = mockRecovered;
  mockConversations.mockResolvedValue([mockConversation]);
  mockGetConversation.mockResolvedValue(mockConversation);
  mockGetMessages.mockResolvedValue([{ id: 'message', body: 'Restored text', message_type: 'text', status: 'sent' }]);
});

it('reads only the recovered owner projection and retires its UI on a hold', async () => {
  const screen = await render(<RecoveredChatList ownerUserId="owner" />);
  expect(screen.getByText('Visible peer')).toBeTruthy();
  screen.getByText('Visible peer').parent?.props.onPress();
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/chat/[id]', params: { id: 'peer', peerUserId: 'peer' } });
  expect(screen.getByText(/won’t resend automatically/)).toBeTruthy();
  mockAdmission = { phase: 'RECOVERY_BLOCKED', permitted: false };
  await screen.rerender(<RecoveredChatList ownerUserId="owner" />);
  expect(screen.queryByText('Visible peer')).toBeNull();
  expect(mockConversations).toHaveBeenCalledWith('owner');
});

it('does not read history or offer a send for an unauthorized direct link', async () => {
  mockGetConversation.mockResolvedValue(null);
  const screen = await render(<RecoveredChatThread ownerUserId="owner" peerId="unknown" />);
  expect(screen.getByText('This conversation is unavailable.')).toBeTruthy();
  expect(screen.queryByText('Send')).toBeNull();
  expect(mockGetMessages).not.toHaveBeenCalled();
});

it('keeps earlier drafts separate and disables sending even for an otherwise consented peer', async () => {
  const screen = await render(<RecoveredChatThread ownerUserId="owner" peerId="peer" hasEarlierDraft />);
  expect(screen.getByText('Restored text')).toBeTruthy();
  expect(screen.getByText('An earlier draft is held separately.')).toBeTruthy();
  expect(screen.getByText('Sending is paused while Chat recovery is being verified.')).toBeTruthy();
  expect(screen.queryByText('Send')).toBeNull();
  expect(screen.queryByLabelText('Message')).toBeNull();
});
