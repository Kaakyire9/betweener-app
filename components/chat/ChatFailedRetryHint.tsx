import React from "react";
import { Text } from "react-native";

type Props = {
  visible: boolean;
  isMyMessage: boolean;
  styles: Record<string, any>;
  failureReason?: string | null;
};

export default function ChatFailedRetryHint({ visible, isMyMessage, styles, failureReason }: Props) {
  if (!visible && !failureReason) return null;

  return (
    <Text
      testID="chat-failed-retry-hint"
      accessibilityLiveRegion={failureReason ? "polite" : undefined}
      style={[
        styles.failedRetryHint,
        isMyMessage ? styles.failedRetryHintMy : styles.failedRetryHintTheir,
      ]}
    >
      {failureReason ?? "Tap to retry"}
    </Text>
  );
}
