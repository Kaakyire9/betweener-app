// @ts-nocheck
import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import ChatPrivacyScreen from '@/app/chat-privacy';
import { setReadPreference } from '@/lib/chat/read-state/set-read-preference';
import { loadReadPreferenceSettings } from '@/lib/chat/read-state/read-preference-settings';

jest.setTimeout(20_000);

jest.mock('expo-router', () => ({ router: { back: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: require('react-native').View }));
jest.mock('@/hooks/use-color-scheme', () => ({ useColorScheme: () => 'light' }));
jest.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 'owner' }, isAuthenticated: true, canPerformAuthenticatedWrites: true }) }));
jest.mock('@/lib/chat/local/chat-db', () => ({ ChatRepository: { getMutationGenerationState: jest.fn() } }));
jest.mock('@/lib/chat/local/chat-read-preference-settings-store', () => ({ readPreferenceSettingsRow: jest.fn() }));
jest.mock('@/lib/chat/outbox/chat-outbox-dispatch', () => ({ beginChatOutboxDispatch: () => ({ ownerUserId: 'owner', isCurrent: () => true }) }));
jest.mock('@/lib/chat/read-state/fetch-read-preference-confirmation', () => ({ fetchReadPreferenceConfirmation: jest.fn() }));
jest.mock('@/lib/chat/read-state/fetch-read-preference-snapshot', () => ({ fetchReadPreferenceSnapshot: jest.fn() }));
jest.mock('@/lib/chat/read-state/public-read-replay', () => ({ CHAT_PUBLIC_READ_REPLAY_ENABLED: true }));
jest.mock('@/lib/chat/read-state/read-preference-settings', () => ({ loadReadPreferenceSettings: jest.fn() }));
jest.mock('@/lib/chat/read-state/set-read-preference', () => ({ setReadPreference: jest.fn() }));

const generation = { generationId: 'g', targetId: 't' };
const state = (confirmation = { enabled: false, revision: '9' }) => ({ kind: 'ready', generation,
  row: { localChangeEpoch: 2, pending: false, desired: null, enabled: confirmation?.enabled ?? null, revision: confirmation?.revision ?? null }, confirmation });
beforeEach(() => { jest.clearAllMocks(); loadReadPreferenceSettings.mockResolvedValue(state()); });

it('passes only the freshly displayed revision after an explicit enable action', async () => {
  setReadPreference.mockResolvedValue('updated');
  const screen = await render(<ChatPrivacyScreen />);
  await waitFor(() => expect(screen.getByText('Current server setting: off.')).toBeTruthy());
  await fireEvent.press(screen.getByText('Confirm turn on'));
  await waitFor(() => expect(setReadPreference).toHaveBeenCalledWith(expect.anything(), generation, true, expect.anything(), 10000, '9', 2));
});

it('labels an offline opt-in as a request and does not supply a cached revision', async () => {
  loadReadPreferenceSettings.mockResolvedValue(state(null));
  setReadPreference.mockResolvedValue('blocked');
  const screen = await render(<ChatPrivacyScreen />);
  await waitFor(() => expect(screen.getByText('Request turn on')).toBeTruthy());
  await fireEvent.press(screen.getByText('Request turn on'));
  await waitFor(() => expect(setReadPreference).toHaveBeenCalledWith(expect.anything(), generation, true, expect.anything(), 10000, null, 2));
  expect(screen.getByText('Check the current setting, then confirm your choice again.')).toBeTruthy();
});

it('does not claim opt-out was saved if durable persistence fails', async () => {
  setReadPreference.mockResolvedValue('unavailable');
  const screen = await render(<ChatPrivacyScreen />);
  await waitFor(() => expect(screen.getByText('Turn off')).toBeTruthy());
  await fireEvent.press(screen.getByText('Turn off'));
  await waitFor(() => expect(screen.getByText('The setting could not be saved. Please try again.')).toBeTruthy());
  expect(screen.queryByText('Read receipts are turned off.')).toBeNull();
});

it('distinguishes a locally saved pending opt-out from a confirmed server change', async () => {
  setReadPreference.mockResolvedValue('pending');
  const screen = await render(<ChatPrivacyScreen />);
  await waitFor(() => expect(screen.getByText('Turn off')).toBeTruthy());
  await fireEvent.press(screen.getByText('Turn off'));
  await waitFor(() => expect(screen.getByText(/Your request is waiting to sync/)).toBeTruthy());
  expect(screen.queryByText('Read receipts are turned off.')).toBeNull();
});
