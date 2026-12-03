const { APP_VARIANT } = require("./config/app-identity");

// Notification tasks must be defined before Expo Router mounts React. This
// module acknowledges Chat delivery only after the recipient runtime verifies
// the exact persisted envelope; provider handoff alone never changes receipts.
require("./lib/notifications/chat-delivery-background-task");

// Development clients load their JavaScript from Metro: keep these direct
// public environment references in the Metro environment as well as the build.
if (APP_VARIANT !== "staging" ||
    process.env.EXPO_PUBLIC_CONNECT_PRODUCT_ENABLED !== "false" ||
    process.env.EXPO_PUBLIC_LIVE_PRODUCT_ENABLED !== "false") {
  const { StreamVideoRN } = require("@stream-io/video-react-native-sdk");
  const { getStreamVideoBackgroundClient } = require("./features/live/media/stream-video-background-client");
  const { assertConnectRingingOwner } = require("./features/connect/media/native-ringing-guard");
  const { getConnectIncomingConfig, handleConnectNativeCallAction } = require("./features/connect/application/native-incoming-bootstrap");
  const connectIncoming = getConnectIncomingConfig();

  StreamVideoRN.setRingingCallLifecycleHooks({ onBeforeCallJoin: assertConnectRingingOwner, onNativeCallAction: handleConnectNativeCallAction });

  StreamVideoRN.setPushConfig({
    ...(connectIncoming.enabled ? { deviceRegistration: 'manual' } : {}),
    android: {
      ...connectIncoming.android,
      ...(connectIncoming.enabled ? { skipIncomingPushInForeground: true } : {}),
      defaultDeviceEndpointType: "speaker",
      enableOngoingCalls: true,
    },
    ios: {
      ...connectIncoming.ios,
      ...(connectIncoming.enabled ? { skipIncomingPushInForeground: true } : {}),
      callsHistory: false,
      defaultDeviceEndpointType: "speaker",
      enableOngoingCalls: true,
      supportsVideo: true,
    },
    createStreamVideoClient: async () => getStreamVideoBackgroundClient(),
  });
}
require("expo-router/entry");
