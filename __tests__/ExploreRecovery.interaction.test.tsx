// @ts-nocheck
import React from 'react';
import { act, render, waitFor } from '@testing-library/react-native';
import { resolveOfflineImageUriForOwner } from '@/lib/offline/image-store';

let mockAuth = { user: null, profile: { id: 'profile-a', user_id: 'a' } };
let mockSession = null;
let mockLifecycle = 'initial';
let mockOfflineOwner = null;
let mockOnline = false;
let mockReadSnapshot;
let mockPicksResponse;
const mockListeners = new Set();
const mockOwner = {
  snapshot: () => mockSession,
  lifecycle: () => mockSession ? 'active' : mockLifecycle,
  offlineOwnerId: () => mockOfflineOwner,
  subscribe: (listener) => { mockListeners.add(listener); return () => mockListeners.delete(listener); },
};
const mockPublishSession = (session, lifecycle = 'suspended') => {
  mockSession = session;
  mockLifecycle = session ? 'active' : lifecycle;
  mockOfflineOwner = session?.userId ?? (lifecycle === 'retired' ? null : mockOfflineOwner);
  for (const listener of mockListeners) listener();
};
const mockSnapshot = (label) => ({
  data: { myCircles: [{ id: `m-${label}`, circle_id: label, role: 'member', status: 'active', circles: { id: label, name: label } }],
    discoverCircles: [], creatorCircles: [], creatorGatherings: [], prompts: [], gatherings: [], gists: [], warmIntros: [], picks: [], imageUrls: {}, memberPreviewsByCircleId: {} },
  savedAt: 1, isStale: false,
});
const mockDatabase = {
  from: (table) => {
    const query = { select: () => query, eq: () => query, in: () => query, is: () => query,
      order: () => query, limit: () => query, gte: () => query, or: () => query,
      then: (resolve, reject) => Promise.resolve({ data: table === 'circle_members' ? [{ id: 'member', circle_id: 'circle', role: 'member', status: 'active', circles: { id: 'circle', name: 'Live Circle' } }] : [], error: null }).then(resolve, reject),
      maybeSingle: async () => ({ data: null, error: null }) };
    return query;
  },
  rpc: (name) => {
    if (name === 'rpc_get_circle_home_picks_v2') return mockPicksResponse();
    if (name === 'rpc_list_circle_member_previews_v1') return Promise.resolve({ data: [], error: null });
    return Promise.resolve({ data: [], error: null });
  },
  storage: { from: () => ({ createSignedUrl: async () => ({ data: null }) }) },
};

jest.mock('@/lib/auth-context', () => ({ useAuth: () => mockAuth }));
jest.mock('@/lib/auth/application-chat-owner', () => ({ getApplicationChatSession: () => ({ owner: mockOwner }) }));
jest.mock('@/lib/supabase', () => ({ supabase: mockDatabase }));
jest.mock('@react-native-community/netinfo', () => ({ fetch: async () => ({ isConnected: mockOnline, isInternetReachable: mockOnline }) }));
jest.mock('@/lib/offline/circles-store', () => ({
  buildCirclesHubSnapshotStoreKey: (id, scope) => `${id}:${scope}`,
  migrateLegacyCirclesHubSnapshot: async () => null,
  readCirclesHubSnapshotState: (...args) => mockReadSnapshot(...args),
  writeCirclesHubSnapshot: jest.fn(async () => undefined),
}));
jest.mock('@/lib/offline/image-store', () => ({ resolveOfflineImageUriForOwner: jest.fn(async (_owner, _key, uri) => `authorized:${uri}`) }));
jest.mock('@/lib/admin/admin-access', () => ({ useAdminAccess: () => ({ can: () => false }) }));
jest.mock('@/hooks/use-color-scheme', () => ({ useColorScheme: () => 'light' }));
jest.mock('@/features/live/components/index.ts', () => ({ CirclesLiveGateway: () => null }));
jest.mock('@/features/live/hooks/index.ts', () => ({ useLiveSessions: () => ({ sessions: [], canSchedule: false }) }));
jest.mock('@/features/live/application/index.ts', () => ({ getLiveSessionPhase: () => 'ended' }));
jest.mock('@/features/relationship-gists/data/relationship-gist-catalog', () => ({ loadRelationshipGistCatalog: async () => ({ items: [], source: 'network' }) }));
jest.mock('@/features/relationship-gists/hooks/use-relationship-gist-reader-state', () => ({ useRelationshipGistReaderState: () => ({ stateMap: {} }) }));
jest.mock('@/features/relationship-gists/hooks/use-relationship-gist-engagement', () => ({ useRelationshipGistEngagement: () => ({}) }));
jest.mock('@/components/circles/CircleInvitationInbox', () => () => null);
jest.mock('@/components/circles/CirclePicksConstellation', () => ({ __esModule: true, default: ({ picks }) => require('react').createElement(require('react-native').Text, null, picks.map((p) => p.avatar_url).join(',')) }));
jest.mock('@/components/circles/CirclesHomeCards', () => ({
  CircleHeroCard: ({ circle }) => require('react').createElement(require('react-native').Text, null, circle?.name),
  FeaturedSlotCard: () => null, RelationshipGistCard: () => null,
}));
jest.mock('@/components/navigation/PremiumBottomTabBar', () => ({ PREMIUM_TAB_DOCK_CONTENT_RESERVE: 0 }));
jest.mock('@/components/ui/BetweenerAlertHost', () => ({ showBetweenerAlert: jest.fn() }));
jest.mock('@/components/ui/Notice', () => () => null);
jest.mock('@/features/relationship-gists/components/RelationshipGistEngagementPanel', () => ({ RelationshipGistEngagementPanel: () => null }));
jest.mock('@/features/relationship-gists/components/RelationshipGistCover', () => ({ RelationshipGistCover: () => null }));
jest.mock('expo-calendar', () => ({}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn() }, useLocalSearchParams: () => ({}),
  useFocusEffect: (callback) => require('react').useEffect(callback, [callback]),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: require('react-native').View,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const Explore = require('@/app/(tabs)/explore').default;
jest.setTimeout(30_000);

beforeEach(() => {
  mockAuth = { user: null, profile: { id: 'profile-a', user_id: 'a' } };
  mockSession = null; mockLifecycle = 'initial'; mockOfflineOwner = null; mockOnline = false;
  mockReadSnapshot = async () => mockSnapshot('Offline Circle');
  mockPicksResponse = async () => ({ data: [{ profile_id: 'peer', full_name: 'Peer', circle_id: 'circle', avatar_url: 'avatar-a' }], error: null });
});

it('hydrates an owner-bound cold offline screen, then reloads authorized avatars after same-account recovery', async () => {
  const screen = await render(<Explore />);
  await waitFor(() => expect(screen.getByText('Offline Circle')).toBeTruthy());
  mockOnline = true;
  mockAuth = { user: { id: 'a' }, profile: { id: 'profile-a', user_id: 'a' } };
  await act(() => mockPublishSession({ userId: 'a', generation: 'one' }));
  await screen.rerender(<Explore />);
  await waitFor(() => expect(screen.getByText('authorized:avatar-a')).toBeTruthy());
  expect(resolveOfflineImageUriForOwner).toHaveBeenCalledWith('a', expect.any(String), 'avatar-a');
  await screen.unmount();
});

it('does not publish a delayed old-account response after A to B to A or sign-out', async () => {
  let resolveOld;
  const old = new Promise((resolve) => { resolveOld = resolve; });
  mockAuth = { user: { id: 'a' }, profile: { id: 'profile-a', user_id: 'a' } };
  mockSession = { userId: 'a', generation: 'one' }; mockLifecycle = 'active'; mockOfflineOwner = 'a'; mockOnline = true;
  mockPicksResponse = jest.fn(() => old);
  const screen = await render(<Explore />);
  await waitFor(() => expect(mockPicksResponse).toHaveBeenCalled());
  mockAuth = { user: { id: 'b' }, profile: { id: 'profile-b', user_id: 'b' } };
  mockPicksResponse = async () => ({ data: [], error: null });
  await act(() => mockPublishSession({ userId: 'b', generation: 'two' }));
  await screen.rerender(<Explore />);
  mockAuth = { user: { id: 'a' }, profile: { id: 'profile-a', user_id: 'a' } };
  mockPicksResponse = async () => ({ data: [{ profile_id: 'new', circle_id: 'circle', avatar_url: 'new-a' }], error: null });
  await act(() => mockPublishSession({ userId: 'a', generation: 'three' }));
  await screen.rerender(<Explore />);
  await waitFor(() => expect(screen.getByText('authorized:new-a')).toBeTruthy());
  await act(async () => { resolveOld({ data: [{ profile_id: 'old', circle_id: 'circle', avatar_url: 'stale-a' }], error: null }); await old; });
  expect(screen.queryByText('authorized:stale-a')).toBeNull();
  expect(screen.getByText('authorized:new-a')).toBeTruthy();
  await act(() => mockPublishSession(null, 'retired'));
  await waitFor(() => expect(screen.queryByText('Live Circle')).toBeNull());
  await screen.unmount();
});
