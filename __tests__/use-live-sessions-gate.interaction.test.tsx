import { expect, jest, test } from '@jest/globals';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { useLiveSessions } from '@/features/live/hooks/use-live-sessions';

let mockEnabled = false;
const mockRetry = jest.fn(async () => true);
const mockList = jest.fn(async () => []);
const mockSchedule = jest.fn(async () => true);
const mockSubscribe = jest.fn(() => jest.fn());

jest.mock('@/features/live/config/live-product-release', () => ({
  get LIVE_PRODUCT_ENABLED() { return mockEnabled; },
}));
jest.mock('@/lib/auth-context', () => ({ useAuth: () => ({
  authStatus: 'anonymous', canPerformAuthenticatedWrites: false,
  isSessionRecoveryActive: false, retrySessionRecovery: mockRetry,
}) }));
jest.mock('@/features/live/application/index.ts', () => ({ liveRepository: {
  listSessions: mockList, canSchedule: mockSchedule, subscribeLiveDiscovery: mockSubscribe,
} }));

test('disabled Live cannot be enabled by a caller or manual recovery', async () => {
  mockEnabled = false;
  const { result } = await renderHook(() => useLiveSessions(true));
  await act(async () => { await result.current.refresh(); });
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.sessions).toEqual([]);
  expect(result.current.canSchedule).toBe(false);
  expect(mockRetry).not.toHaveBeenCalled();
  expect(mockList).not.toHaveBeenCalled();
  expect(mockSchedule).not.toHaveBeenCalled();
  expect(mockSubscribe).not.toHaveBeenCalled();
});
