import * as ScreenCapture from 'expo-screen-capture';
import { Platform } from 'react-native';

import {
  createSecureViewOnceCaptureManager,
  type SecureViewOnceCaptureLease,
} from '@/lib/chat/view-once/secure-view-once-capture-manager';

export type { SecureViewOnceCaptureLease };

export const acquireSecureViewOnceCaptureLease = createSecureViewOnceCaptureManager(
  ScreenCapture,
  Platform.OS,
);
