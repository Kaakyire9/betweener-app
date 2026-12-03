// @ts-nocheck
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { MessageRowItem } from '@/components/chat/MessageRowItem';
import { areMessageRowPropsEqual } from '@/components/chat/message-row-memo';
import { createChatScreenStyles } from '@/components/chat/styles/chat-screen.styles';
import { Colors } from '@/constants/theme';
import { createResponsiveMetrics } from '@/lib/responsive';

jest.mock('@/lib/motion', () => ({
  Motion: {
    duration: { fast: 120, base: 180, slow: 240 },
    easing: { outCubic: jest.fn() },
    spring: { damping: 20, stiffness: 190, mass: 1 },
    transform: { pressScale: 0.98, pressOpacity: 0.92, popScale: 1.02 },
  },
}));

jest.mock('@/components/chat/view-once/SecureViewOnceSeal', () => ({
  SecureViewOnceSeal: () => null,
}));

const styles = new Proxy({}, { get: () => ({}) });
const lightChatStyles = createChatScreenStyles(
  Colors.light,
  false,
  createResponsiveMetrics({
    width: 390,
    height: 844,
    insets: { top: 0, right: 0, bottom: 0, left: 0 },
    platform: 'ios',
  }),
  640,
  0,
);
const noop = () => {};
const callbacks = Object.fromEntries([
  'onLongPress', 'onRetryFailedMessage', 'onToggleVoice', 'onFocus', 'onReply',
  'onReplyJump', 'onEditMessage', 'onAddReaction', 'onCloseReactions', 'onOpenEditHistory',
  'onCopyMessage', 'onTogglePin', 'onDeleteMessage', 'onOpenReactionSheet', 'onViewImage',
  'onViewVideo', 'onManageAlbumItem', 'onOpenDocument', 'onRefreshMedia', 'onMediaLoadSuccess',
  'onRetryMedia', 'onOpenLink', 'onOpenLocation', 'onStopLiveShare', 'onOpenViewOnce',
  'onAcceptDatePlan', 'onSuggestAnotherTime', 'onSuggestAnotherPlace', 'onSuggestBoth',
  'onRescheduleDatePlan', 'onCancelDatePlan', 'onRequestDatePlanConcierge', 'onAddDatePlanToCalendar',
].map((name) => [name, noop]));

const row = (item, extra = {}) => ({
  ...callbacks, item, isMyMessage: true, showAvatar: false, showAvatarSpacer: false,
  isGroupedWithPrev: false, isGroupedWithNext: false, shouldAnimateEntry: false,
  isPlaying: false, isReactionOpen: false, isFocused: false, focusToken: 0,
  timeLabel: '10:00', userAvatar: null, currentUserId: 'me', peerName: 'Peer',
  theme: Colors.light, isDark: false, styles, isActionPinned: false,
  datePlanActionId: null, datePlanCalendarActionId: null,
  viewOnceViewedByMe: false, viewOnceViewedByPeer: false, ...extra,
});
const item = (extra = {}) => ({
  id: 'message', text: 'Hello', senderId: 'me', timestamp: new Date('2026-11-25T10:00:00Z'),
  type: 'text', reactions: [], status: 'sent', ...extra,
});

describe('message receipt presentation', () => {
  it('offers a status check for uncertain text without calling retry on other queued messages', async () => {
    const check = jest.fn();
    const screen = await render(<MessageRowItem {...row(item({ status: 'queued', sendErrorCode: 'CHAT_GUARDED_RECONCILE_ONLY' }), { onRetryFailedMessage: check })} />);
    await fireEvent.press(screen.getByLabelText('Check message send status'));
    expect(check).toHaveBeenCalledWith('message');
    await screen.rerender(<MessageRowItem {...row(item({ status: 'queued' }), { onRetryFailedMessage: check })} />);
    expect(screen.queryByLabelText('Check message send status')).toBeNull();
  });
  it.each([[false, '#D14343'], [true, '#FF908B']])('shows failed text in error colour (dark=%s)', async (isDark, color) => {
    const screen = await render(<MessageRowItem {...row(item({ status: 'failed' }), { isDark, theme: isDark ? Colors.dark : Colors.light })} />);
    expect(screen.getByLabelText('Message failed to send').props.color).toBe(color);
  });

  it('keeps opened view-once evidence separate from the delivered receipt', async () => {
    const photo = item({ type: 'image', isViewOnce: true, encryptedMedia: { version: 1 }, status: 'delivered' });
    const screen = await render(<MessageRowItem {...row(photo, { viewOnceViewedByPeer: true })} />);
    expect(screen.getByText('Opened')).toBeTruthy();
    expect(screen.getByLabelText('Message delivered').props.color).not.toBe('#FFE08A');
    expect(screen.queryByLabelText('Message read')).toBeNull();
  });

  it('shows gold for view-once only when its supplied receipt state is read', async () => {
    const photo = item({ type: 'image', isViewOnce: true, encryptedMedia: { version: 1 }, status: 'read' });
    const screen = await render(<MessageRowItem {...row(photo, { viewOnceViewedByPeer: true })} />);
    expect(screen.getByText('Opened')).toBeTruthy();
    expect(screen.getByLabelText('Message read').props.color).toBe('#FFE08A');
  });

  it('uses a sender-aligned footer for transparent expressions and an overlay for GIFs', async () => {
    const sticker = item({
      type: 'image',
      text: '',
      mediaKind: 'giphy_sticker',
      imageUrl: 'file:///fixture-sticker.gif',
      status: 'read',
    });
    const screen = await render(<MessageRowItem {...row(sticker)} />);
    const metaStyle = StyleSheet.flatten(screen.getByTestId('chat-expression-meta').props.style);
    expect(metaStyle.position).toBeUndefined();
    expect(metaStyle.alignSelf).toBe('flex-end');
    expect(metaStyle.backgroundColor).toBe('rgba(3, 91, 86, 0.94)');
    expect(screen.getByLabelText('Message read').props.color).toBe('#FFE08A');

    await screen.rerender(<MessageRowItem {...row(item({
      type: 'image',
      text: '',
      mediaKind: 'giphy_gif',
      imageUrl: 'file:///fixture.gif',
      status: 'read',
    }))} />);
    const gifMetaStyle = StyleSheet.flatten(screen.getByTestId('chat-expression-meta').props.style);
    expect(gifMetaStyle.position).toBe('absolute');
    expect(gifMetaStyle.backgroundColor).toBe('rgba(5, 22, 24, 0.78)');
  });

  it('places emoji-only metadata beneath the glyph in a sender-aligned pill', async () => {
    const screen = await render(
      <MessageRowItem
        {...row(item({ text: '😍', status: 'read' }), { styles: lightChatStyles })}
      />
    );
    const outgoingMetaStyle = StyleSheet.flatten(
      screen.getByTestId('chat-emoji-only-meta').props.style
    );
    const outgoingContentStyle = StyleSheet.flatten(
      screen.getByTestId('chat-emoji-only-content').props.style
    );
    expect(outgoingContentStyle.flexDirection).toBe('column');
    expect(outgoingMetaStyle.alignSelf).toBe('flex-end');
    expect(outgoingMetaStyle.backgroundColor).toBe('rgba(3, 91, 86, 0.94)');
    expect(screen.getByLabelText('Message read').props.color).toBe('#FFE08A');

    await screen.rerender(
      <MessageRowItem
        {...row(item({ text: '😍', senderId: 'peer' }), {
          isMyMessage: false,
          styles: lightChatStyles,
        })}
      />
    );
    const incomingMetaStyle = StyleSheet.flatten(
      screen.getByTestId('chat-emoji-only-meta').props.style
    );
    expect(incomingMetaStyle.alignSelf).toBe('flex-start');
    expect(incomingMetaStyle.backgroundColor).toBe('rgba(255, 255, 255, 0.96)');
    expect(screen.queryByLabelText('Message sent')).toBeNull();
  });

  it('aligns ordinary media with the sender edge instead of centering it', async () => {
    const photo = item({
      type: 'image',
      text: '',
      storagePath: 'chat-media/photo.jpg',
      imageUrl: 'file:///photo.jpg',
    });
    const screen = await render(
      <MessageRowItem {...row(photo, { styles: lightChatStyles })} />
    );
    const outgoingStyle = StyleSheet.flatten(
      screen.getByTestId('chat-message-bubble-pressable').props.style
    );
    expect(outgoingStyle.justifyContent).toBe('flex-end');

    await screen.rerender(
      <MessageRowItem
        {...row({ ...photo, senderId: 'peer' }, {
          isMyMessage: false,
          styles: lightChatStyles,
        })}
      />
    );
    const incomingStyle = StyleSheet.flatten(
      screen.getByTestId('chat-message-bubble-pressable').props.style
    );
    expect(incomingStyle.justifyContent).toBe('flex-start');
  });

  it('uses the reply author avatar only when an ordinary media preview is unavailable', async () => {
    const replyTarget = item({
      id: 'reply-photo',
      type: 'image',
      text: '',
      storagePath: 'chat-media/reply-photo.jpg',
    });
    const reply = item({
      id: 'reply-message',
      senderId: 'peer',
      replyToId: replyTarget.id,
      replyTo: replyTarget,
    });
    const screen = await render(
      <MessageRowItem
        {...row(reply, {
          isMyMessage: false,
          currentUserAvatar: 'https://example.com/current-user.jpg',
        })}
      />
    );
    expect(screen.getByTestId('chat-reply-author-avatar').props.source).toEqual({
      uri: 'https://example.com/current-user.jpg',
    });
    expect(screen.queryByTestId('chat-reply-media-kind-overlay')).toBeNull();

    await screen.rerender(
      <MessageRowItem
        {...row(reply, {
          isMyMessage: false,
          currentUserAvatar: 'https://example.com/current-user.jpg',
          mediaUrisByPath: { 'chat-media/reply-photo.jpg': 'file:///cached-reply-photo.jpg' },
        })}
      />
    );
    const mediaThumbnail = screen.getByTestId('chat-reply-media-thumbnail');
    expect(mediaThumbnail.props.source).toEqual({
      uri: 'file:///cached-reply-photo.jpg',
    });
    expect(screen.queryByTestId('chat-reply-author-avatar')).toBeNull();

    await act(async () => {
      mediaThumbnail.props.onError();
    });
    expect(screen.getByTestId('chat-reply-author-avatar').props.source).toEqual({
      uri: 'https://example.com/current-user.jpg',
    });
  });

  it('never substitutes an avatar for a view-once reply preview', async () => {
    const replyTarget = item({
      id: 'view-once-photo',
      type: 'image',
      text: '',
      isViewOnce: true,
      encryptedMedia: { version: 1 },
      storagePath: 'chat-media/view-once-photo.jpg',
    });
    const reply = item({
      id: 'view-once-reply',
      senderId: 'peer',
      replyToId: replyTarget.id,
      replyTo: replyTarget,
    });
    const screen = await render(
      <MessageRowItem
        {...row(reply, {
          isMyMessage: false,
          currentUserAvatar: 'https://example.com/current-user.jpg',
        })}
      />
    );
    expect(screen.queryByTestId('chat-reply-author-avatar')).toBeNull();
    expect(screen.queryByTestId('chat-reply-media-thumbnail')).toBeNull();
  });

  it('invalidates memoized rows on theme or style changes but not unchanged inputs', () => {
    const previous = row(item());
    expect(areMessageRowPropsEqual(previous, { ...previous })).toBe(true);
    expect(areMessageRowPropsEqual(previous, { ...previous, isDark: true })).toBe(false);
    expect(areMessageRowPropsEqual(previous, { ...previous, theme: Colors.dark })).toBe(false);
    expect(areMessageRowPropsEqual(previous, { ...previous, styles: {} })).toBe(false);
  });

  it('re-renders a stable message when the active theme changes', async () => {
    const failed = item({ status: 'failed' });
    const screen = await render(<MessageRowItem {...row(failed)} />);
    expect(screen.getByLabelText('Message failed to send').props.color).toBe('#D14343');
    await screen.rerender(<MessageRowItem {...row(failed, { isDark: true, theme: Colors.dark })} />);
    expect(screen.getByLabelText('Message failed to send').props.color).toBe('#FF908B');
  });
});
