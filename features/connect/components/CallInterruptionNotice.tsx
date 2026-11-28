import React from 'react';
import { Text, type StyleProp, type TextStyle } from 'react-native';
import { callInterruptionMessage } from '../voice/call-presentation';
import type { VoiceViewState } from '../voice/voice-types';

export function CallInterruptionNotice({ interruption, style }: {
  interruption: VoiceViewState['interruption']; style?: StyleProp<TextStyle>;
}) {
  const message = callInterruptionMessage(interruption);
  return message ? <Text accessibilityRole="alert" style={style}>{message}</Text> : null;
}
