// @ts-nocheck
import React from "react";
import { Text } from "react-native";
import { fireEvent, render } from "@testing-library/react-native";

import ChatFailedRetryHint from "@/components/chat/ChatFailedRetryHint";
import ChatMessageBubblePressable from "@/components/chat/ChatMessageBubblePressable";
import ChatRecoveredMediaRejection from "@/components/chat/ChatRecoveredMediaRejection";
import { getChatGuardFailurePresentation } from "@/lib/chat/moderation/chat-guard-error-presentation";

const styles = new Proxy(
  {},
  {
    get: () => ({}),
  }
);

describe("Chat failed message bubble interactions", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("retries failed text bubbles on press and does not fall through", async () => {
    const onFocus = jest.fn();
    const onRetryFailedMessage = jest.fn();
    const onPressContent = jest.fn();

    const { getByTestId } = await render(
      <ChatMessageBubblePressable
        messageId="message-1"
        canRetryFailedText
        styles={styles}
        isMyMessage
        onFocus={onFocus}
        onRetryFailedMessage={onRetryFailedMessage}
        onPressContent={onPressContent}
        onLongPress={jest.fn()}
      >
        <Text>Bubble</Text>
      </ChatMessageBubblePressable>
    );

    await fireEvent.press(getByTestId("chat-message-bubble-pressable"));

    expect(onFocus).toHaveBeenCalledWith("message-1");
    expect(onRetryFailedMessage).toHaveBeenCalledWith("message-1");
    expect(onPressContent).not.toHaveBeenCalled();
  });

  it("falls through to normal content behavior when the message is not retryable", async () => {
    const onFocus = jest.fn();
    const onRetryFailedMessage = jest.fn();
    const onPressContent = jest.fn();

    const { getByTestId } = await render(
      <ChatMessageBubblePressable
        messageId="message-2"
        canRetryFailedText={false}
        styles={styles}
        isMyMessage={false}
        onFocus={onFocus}
        onRetryFailedMessage={onRetryFailedMessage}
        onPressContent={onPressContent}
        onLongPress={jest.fn()}
      >
        <Text>Bubble</Text>
      </ChatMessageBubblePressable>
    );

    await fireEvent.press(getByTestId("chat-message-bubble-pressable"));

    expect(onFocus).toHaveBeenCalledWith("message-2");
    expect(onRetryFailedMessage).not.toHaveBeenCalled();
    expect(onPressContent).toHaveBeenCalledTimes(1);
  });

  it("renders the retry hint only for retryable failed messages", async () => {
    const { getByTestId, queryByTestId, rerender } = await render(
      <ChatFailedRetryHint visible isMyMessage styles={styles} />
    );

    expect(getByTestId("chat-failed-retry-hint")).toBeTruthy();

    await rerender(
      <ChatFailedRetryHint visible={false} isMyMessage={false} styles={styles} />
    );

    expect(queryByTestId("chat-failed-retry-hint")).toBeNull();
  });

  it("shows the consent failure reason without a retry hint", async () => {
    const failure = getChatGuardFailurePresentation({ code: "MESSAGING_BLOCKED" });
    const { getByTestId, getByText, queryByText } = await render(
      <ChatFailedRetryHint
        visible={false}
        isMyMessage
        styles={styles}
        failureReason={`${failure.title}. ${failure.message}`}
      />
    );

    expect(getByText("Message not sent. Messaging is unavailable in this conversation.")).toBeTruthy();
    expect(getByTestId("chat-failed-retry-hint").props.accessibilityLiveRegion).toBe("polite");
    expect(queryByText("Tap to retry")).toBeNull();
  });

  it("announces a recovered terminal photo denial and exposes no retry action", async () => {
    const onDismiss = jest.fn();
    const { getByRole, getByText, queryByText } = await render(
      <ChatRecoveredMediaRejection onDismiss={onDismiss} />
    );

    expect(getByRole("alert").props.accessibilityLiveRegion).toBe("polite");
    expect(getByText(/doesn.t meet Betweener.s media guidelines/i)).toBeTruthy();
    expect(queryByText(/retry/i)).toBeNull();
    await fireEvent.press(getByRole("button", { name: /dismiss/i }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
