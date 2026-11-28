// Presentation fixtures only; no device, media or provider assurance.
import React from 'react';
import { beforeEach, expect, it, jest } from '@jest/globals';
import { AccessibilityInfo, AppState } from 'react-native';
import { render } from '@testing-library/react-native';
import { VoiceCallScreen } from '@/features/connect/components/VoiceCallScreen';
import { VideoCallScreen } from '@/features/connect/components/VideoCallScreen';
import { unverifiedShutdown } from '@/features/connect/media/local-shutdown';
import type { VoiceViewState } from '@/features/connect/voice/voice-types';

// These assertions check presentation, not application deadlines. React Native
// lazily transforms host components during the first render on Windows.
jest.setTimeout(30_000);

jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => () => void) => { require('react').useEffect(callback, [callback]); },
}));
jest.mock('expo-image', () => ({ Image: (props: object) => require('react').createElement(require('react-native').View, props) }));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: (props: object) => require('react').createElement(require('react-native').View, props) }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: (props: object) => require('react').createElement(require('react-native').View, props), useSafeAreaInsets: () => ({ top: 0 }) }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: Object.assign(() => null, { glyphMap: {} }), MaterialCommunityIcons: () => null }));

const audioWarning = 'Audio was interrupted. This call will not restart automatically.';
const state: VoiceViewState = {
  phase: 'ENDED', session: null, peer: null, incoming: false, muted: true,
  route: null, routes: [], permission: 'granted', error: null, busy: false,
  durationSeconds: 12, foreground: true, localShutdown: unverifiedShutdown(), endBlock: null,
};
const handlers = () => ({
  onAccept: jest.fn(), onDecline: jest.fn(), onHangup: jest.fn(), onMute: jest.fn(),
  onRoute: jest.fn(), onDone: jest.fn(), onOpenSettings: jest.fn(),
  onCamera: jest.fn(), onFlipCamera: jest.fn(), onVideoError: jest.fn(),
});
const flags = { nativeSafetyOwner: true, endCallAndBlock: false, videoCalling: true };
const interruptions: [NonNullable<VoiceViewState['interruption']>, string][] = [
  ['background', 'This foreground test ended when the app left the screen. Open a new call to continue.'],
  ['connection_failed', 'The call was interrupted. This call will not restart automatically.'],
  ['interruption', audioWarning], ['navigation', audioWarning],
  ['permission_denied', audioWarning], ['stale_generation', audioWarning],
];

beforeEach(() => {
  jest.clearAllMocks();
  AppState.currentState = 'active';
  // Notice tests use reduced motion so decorative ringing animations do not
  // compete with the assertions or leave animation work pending during cleanup.
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
});

for (const media of ['voice', 'video'] as const) {
  function view(value: VoiceViewState, actions = handlers()) {
    return media === 'voice'
      ? <VoiceCallScreen state={value} flags={flags} {...actions} />
      : <VideoCallScreen state={value} flags={flags} source={null} {...actions} />;
  }

  for (const phase of ['ENDING', 'ENDED', 'FAILED'] as const) {
    it(`${media} retains the encryption warning during ${phase} without restarting or ending again`, async () => {
      const actions = handlers();
      const screen = await render(view({ ...state, phase, interruption: 'encryption_failed' }, actions));
      expect(screen.getByText(audioWarning)).toBeTruthy();
      expect(screen.getByRole('alert')).toHaveTextContent(audioWarning);
      expect(actions.onAccept).not.toHaveBeenCalled();
      expect(actions.onHangup).not.toHaveBeenCalled();
      expect(actions.onCamera).not.toHaveBeenCalled();
    });
  }

  for (const [interruption, message] of interruptions) {
    it(`${media} explains ${interruption} using the retained interruption reason`, async () => {
      const screen = await render(view({ ...state, interruption }));
      expect(screen.getByText(message)).toBeTruthy();
    });
  }

  it(`${media} does not invent an interruption after a normal End`, async () => {
    const screen = await render(view(state));
    expect(screen.queryByText(audioWarning)).toBeNull();
    expect(screen.queryByText(/This call will not restart automatically/)).toBeNull();
  });

  it(`${media} does not carry an old interruption into a fresh invitation`, async () => {
    const screen = await render(view({ ...state, interruption: 'encryption_failed' }));
    expect(screen.getByText(audioWarning)).toBeTruthy();
    await screen.rerender(view({ ...state, phase: 'RINGING', incoming: true, durationSeconds: null }));
    expect(screen.queryByText(audioWarning)).toBeNull();
  });
}
