// @ts-nocheck
import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { MessageRowItem } from '@/components/chat/MessageRowItem';
import { areMessageRowPropsEqual } from '@/components/chat/message-row-memo';
import { Colors } from '@/constants/theme';

jest.mock('@/lib/motion', () => ({
  Motion: {
    duration: { fast: 120, base: 180, slow: 240 },
    easing: { outCubic: jest.fn() },
    spring: { damping: 20, stiffness: 190, mass: 1 },
    transform: { pressScale: 0.98, pressOpacity: 0.92, popScale: 1.02 },
  },
}));

const styles = new Proxy({}, { get: () => ({}) });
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
