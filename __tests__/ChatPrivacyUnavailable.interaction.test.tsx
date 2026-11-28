// @ts-nocheck
import React from 'react';
import { render } from '@testing-library/react-native';
import ChatPrivacyScreen from '@/app/chat-privacy';

jest.mock('expo-router', () => ({ router: { back: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: require('react-native').View }));
jest.mock('@/hooks/use-color-scheme', () => ({ useColorScheme: () => 'light' }));
jest.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 'owner' }, isAuthenticated: true, canPerformAuthenticatedWrites: true }) }));
jest.mock('@/lib/chat/local/chat-db', () => ({ ChatRepository: {} }));
jest.mock('@/lib/chat/local/chat-read-preference-settings-store', () => ({ readPreferenceSettingsRow: jest.fn() }));
jest.mock('@/lib/chat/outbox/chat-outbox-dispatch', () => ({ beginChatOutboxDispatch: jest.fn() }));
jest.mock('@/lib/chat/read-state/fetch-read-preference-confirmation', () => ({ fetchReadPreferenceConfirmation: jest.fn() }));
jest.mock('@/lib/chat/read-state/fetch-read-preference-snapshot', () => ({ fetchReadPreferenceSnapshot: jest.fn() }));
jest.mock('@/lib/chat/read-state/public-read-replay', () => ({ CHAT_PUBLIC_READ_REPLAY_ENABLED: false }));
jest.mock('@/lib/chat/read-state/read-preference-settings', () => ({ loadReadPreferenceSettings: jest.fn() }));
jest.mock('@/lib/chat/read-state/set-read-preference', () => ({ setReadPreference: jest.fn() }));

it('shows receipts unavailable with no control or attempt to change the preference while gated', async () => {
  const screen = await render(<ChatPrivacyScreen />);
  expect(screen.getByText(/Read receipts are temporarily unavailable/)).toBeTruthy();
  expect(screen.queryByText('Turn off')).toBeNull();
  expect(screen.queryByText('Confirm turn on')).toBeNull();
  expect(require('@/lib/chat/outbox/chat-outbox-dispatch').beginChatOutboxDispatch).not.toHaveBeenCalled();
  expect(require('@/lib/chat/read-state/set-read-preference').setReadPreference).not.toHaveBeenCalled();
});
