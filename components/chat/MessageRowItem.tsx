import ChatFailedRetryHint from '@/components/chat/ChatFailedRetryHint';
import ChatLinkifiedText from '@/components/chat/ChatLinkifiedText';
import ChatMessageBubblePressable from '@/components/chat/ChatMessageBubblePressable';
import ChatQuickReactionsBar from '@/components/chat/ChatQuickReactionsBar';
import ChatSwipeReplyRow from '@/components/chat/ChatSwipeReplyRow';
import { SecureViewOnceSeal } from '@/components/chat/view-once/SecureViewOnceSeal';
import { areMessageRowPropsEqual } from '@/components/chat/message-row-memo';
import type { MessageRowItemProps } from '@/components/chat/message-row-contract';
import { DatePlanMessageContent } from '@/components/chat/message-variants/DatePlanMessageContent';
import { DocumentMessageContent, LocationMessageContent, MediaMessageContent, VoiceMessageContent } from '@/components/chat/message-variants';
import { getReadReceiptColor, getReceiptIconState } from '@/components/chat/message-variants/shared';
import type { MessageType } from '@/components/chat/types';
import { BLOCKED_AVATAR_SOURCE, CHAT_BUBBLE_TAIL_PATH, QUICK_REACTIONS } from '@/constants/chat';
import { Colors } from '@/constants/theme';
import { withAlpha } from '@/lib/chat/ui/color-utils';
import { CHAT_MEDIA_OUTCOME_FAILURE_MESSAGE, CHAT_MEDIA_OUTCOME_UNRESOLVED } from '@/lib/chat/attachments/chat-attachment-error';
import { CHAT_GUARDED_RECONCILE_ONLY } from '@/lib/chat/outbox/chat-guarded-status';
import { getChatBubbleFramePolicy } from '@/lib/chat/ui/bubble-frame-policy';
import { getChatBubbleFrameStyle } from '@/lib/chat/ui/bubble-frame-style';
import { formatRemainingTime } from '@/lib/chat/ui/message-formatters';
import { resolveChatImageUri, resolveChatVideoUri } from '@/lib/chat/media-uri';
import { canRetryFailedTextMessage } from '@/lib/chat/thread-behavior';
import { CHAT_MESSAGING_BLOCKED, getChatGuardFailurePresentation } from '@/lib/chat/moderation/chat-guard-error-presentation';
import { isChatExpression } from '@/lib/chat/expressions/chat-expression-presentation';
import {
  getEmojiOnlyPresentation,
  getEmojiOnlyRenderMetrics,
} from '@/lib/chat/expressions/emoji-only';
import { getChatMessagePreviewText } from '@/lib/message-preview';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { BlurView } from 'expo-blur';
import { Image as ExpoImage } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import type { ComponentProps } from 'react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, Image, Linking, Platform, Pressable, Text, View } from 'react-native';
import RNSvg, { Path } from 'react-native-svg';

type ReplyMeta = {
  icon: ComponentProps<typeof MaterialCommunityIcons>['name'];
  label: string;
  preview: string;
  canJump: boolean;
  thumbnailUri?: string | null;
  thumbnailFallbackUri?: string | null;
  thumbnailKind?: 'image' | 'video' | 'location' | 'date_plan' | null;
  thumbnailIsAvatar?: boolean;
};

const EMPTY_REACTIONS: MessageType['reactions'] = [];

export const MessageRowItem = memo(
  ({
    item,
    isMyMessage,
    showAvatar,
    showAvatarSpacer,
    isGroupedWithPrev,
    isGroupedWithNext,
    shouldAnimateEntry,
    isPlaying,
    isReactionOpen,
    isFocused,
    focusToken,
    timeLabel,
    userAvatar,
    currentUserAvatar,
    currentUserId,
    peerName,
    imageSize,
    cachedImageUrl,
    cachedVideoUrl,
    mediaUrisByPath,
    mediaFailure,
    theme,
    isDark,
    styles,
    onLongPress,
    onRetryFailedMessage,
    onToggleVoice,
    onFocus,
    onReply,
    onReplyJump,
    onEditMessage,
    onAddReaction,
    onCloseReactions,
    onOpenEditHistory,
    onCopyMessage,
    onTogglePin,
    onDeleteMessage,
    isActionPinned,
    onOpenReactionSheet,
    onViewImage,
    onViewVideo,
    onManageAlbumItem,
    onOpenDocument,
    onRefreshMedia,
    onMediaLoadSuccess,
    onRetryMedia,
    onOpenLink,
    onOpenLocation,
    onStopLiveShare,
    onOpenViewOnce,
    onAcceptDatePlan,
    onSuggestAnotherTime,
    onSuggestAnotherPlace,
    onSuggestBoth,
    onRescheduleDatePlan,
    onCancelDatePlan,
    onRequestDatePlanConcierge,
    onAddDatePlanToCalendar,
    datePlanActionId,
    datePlanCalendarActionId,
      viewOnceViewedByMe,
      viewOnceViewedByPeer,
      highlightQuery,
      onHighlightPress,
    }: MessageRowItemProps) => {
    const isSystemRow = item.type === 'system' || item.isSystem;
    // Older persisted messages and optimistic reconciliation can omit this
    // field even though current message mappers always provide it.
    const reactions = Array.isArray(item.reactions) ? item.reactions : EMPTY_REACTIONS;
    const reactionCount = reactions.length;
    const focusPulse = useRef(new Animated.Value(0)).current;
    const accent = isMyMessage ? Colors.light.background : theme.tint;
    const reactionEntrance = useRef(new Animated.Value(reactionCount > 0 ? 1 : 0)).current;
    const previousReactionCount = useRef(reactionCount);
    const entryAnim = useRef(new Animated.Value(shouldAnimateEntry ? 0 : 1)).current;
    const receiptPulse = useRef(new Animated.Value(1)).current;
    const reactionBubblePulse = useRef(new Animated.Value(1)).current;
    const nestedLongPressHandledRef = useRef(false);
    const [failedReplyThumbnailUris, setFailedReplyThumbnailUris] = useState<readonly string[]>([]);
    const previousReceiptStatus = useRef(item.status);
    const focusPulseStyle = useMemo(() => ({
      opacity: focusPulse,
      transform: [
        {
          scale: focusPulse.interpolate({
            inputRange: [0, 1],
            outputRange: [1, 1.02],
          }),
        },
      ],
      borderColor: withAlpha(accent, isMyMessage ? 0.65 : 0.5),
      shadowColor: accent,
      shadowOpacity: isDark ? 0.2 : 0.14,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 6 },
      elevation: 6,
    }) as const, [accent, focusPulse, isDark, isMyMessage]);
    const focusTintStyle = useMemo(() => ({
      backgroundColor: withAlpha(accent, isMyMessage ? 0.12 : isDark ? 0.16 : 0.1),
    }) as const, [accent, isDark, isMyMessage]);
    const receiptIcon = isMyMessage ? getReceiptIconState(item.status, isDark) : null;
    const receiptBadgeToneStyle = useMemo(() => {
      if (!isMyMessage) return null;
      switch (item.status) {
        case 'read':
          return styles.receiptMetaBadgeRead;
        case 'delivered':
          return styles.receiptMetaBadgeDelivered;
        case 'sent':
          return styles.receiptMetaBadgeSent;
        default:
          return styles.receiptMetaBadgeSent;
      }
    }, [isMyMessage, item.status, styles.receiptMetaBadgeDelivered, styles.receiptMetaBadgeRead, styles.receiptMetaBadgeSent]);
    const rowSpotlightStyle = useMemo(() => ({
      opacity: focusPulse,
    }) as const, [focusPulse]);
    const rowTintStyle = useMemo(() => ({
      backgroundColor: withAlpha(accent, isMyMessage ? 0.06 : isDark ? 0.08 : 0.04),
    }) as const, [accent, isDark, isMyMessage]);
    const bubbleTailFill = item.deletedForAll
      ? withAlpha(theme.backgroundSubtle, isDark ? 0.6 : 0.85)
      : isMyMessage
        ? theme.tint
        : theme.backgroundSubtle;
    const bubbleTailStroke = item.deletedForAll
      ? withAlpha(theme.text, isDark ? 0.12 : 0.08)
      : isMyMessage
        ? withAlpha(Colors.light.background, 0.08)
        : withAlpha(theme.text, isDark ? 0.08 : 0.05);
    const bubbleTailStrokeWidth = item.deletedForAll ? 0.75 : 0.45;
    const textInlineMetaStyle = useMemo(() => ([
      styles.inlineMetaRowText,
      isMyMessage ? styles.inlineMetaRowTextMy : styles.inlineMetaRowTextTheir,
    ]), [isMyMessage, styles.inlineMetaRowText, styles.inlineMetaRowTextMy, styles.inlineMetaRowTextTheir]);
    const inlineReceiptIconColor = useMemo(() => {
      if (!isMyMessage) return receiptIcon?.color || '#C6D7D3';
      if (item.status === 'read') return getReadReceiptColor(isDark);
      if (item.status === 'failed') return receiptIcon?.color || '#D14343';
      return isDark
        ? withAlpha(Colors.light.background, 0.66)
        : withAlpha(Colors.light.background, 0.72);
    }, [isDark, isMyMessage, item.status, receiptIcon?.color]);
    const inlineReceiptIconSize = Math.max((receiptIcon?.size || 13) - 1, 11);
    const reactionEntranceStyle = useMemo(() => ({
      opacity: reactionEntrance,
      transform: [
        {
          translateY: reactionEntrance.interpolate({
            inputRange: [0, 1],
            outputRange: [10, 0],
          }),
        },
        {
          scale: reactionEntrance.interpolate({
            inputRange: [0, 1],
            outputRange: [0.86, 1],
          }),
        },
      ],
    }) as const, [reactionEntrance]);
    const rowEntranceStyle = useMemo(() => ({
      opacity: entryAnim,
      transform: [
        {
          translateY: entryAnim.interpolate({
            inputRange: [0, 1],
            outputRange: [12, 0],
          }),
        },
        {
          translateX: entryAnim.interpolate({
            inputRange: [0, 1],
            outputRange: [isMyMessage ? 10 : -10, 0],
          }),
        },
        {
          scale: entryAnim.interpolate({
            inputRange: [0, 1],
            outputRange: [0.985, 1],
          }),
        },
      ],
    }) as const, [entryAnim, isMyMessage]);
    const receiptPulseStyle = useMemo(() => ({
      transform: [{ scale: receiptPulse }],
      opacity: receiptPulse.interpolate({
        inputRange: [0.94, 1, 1.08],
        outputRange: [0.88, 1, 1],
      }),
    }) as const, [receiptPulse]);
    const reactionBubblePulseStyle = useMemo(() => ({
      transform: [{ scale: reactionBubblePulse }],
    }) as const, [reactionBubblePulse]);
    const rowVignetteColor = useMemo(
      () => withAlpha(theme.text, isDark ? 0.22 : 0.1),
      [isDark, theme.text]
    );

    useEffect(() => {
      if (!shouldAnimateEntry) {
        entryAnim.setValue(1);
        return;
      }
      entryAnim.stopAnimation();
      entryAnim.setValue(0);
      Animated.spring(entryAnim, {
        toValue: 1,
        friction: 9,
        tension: 84,
        useNativeDriver: true,
      }).start();
    }, [entryAnim, shouldAnimateEntry]);

    useEffect(() => {
      if (!isFocused) return;
      focusPulse.stopAnimation();
      focusPulse.setValue(0);
      Animated.sequence([
        Animated.timing(focusPulse, {
          toValue: 1,
          duration: 180,
          useNativeDriver: true,
        }),
        Animated.timing(focusPulse, {
          toValue: 0,
          duration: 600,
          useNativeDriver: true,
        }),
      ]).start();
    }, [focusPulse, focusToken, isFocused]);

    useEffect(() => {
      if (!isMyMessage) {
        previousReceiptStatus.current = item.status;
        return;
      }
      if (previousReceiptStatus.current === item.status) return;
      receiptPulse.stopAnimation();
      receiptPulse.setValue(0.94);
      Animated.sequence([
        Animated.timing(receiptPulse, {
          toValue: 1.08,
          duration: 140,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(receiptPulse, {
          toValue: 1,
          duration: 180,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      ]).start();
      previousReceiptStatus.current = item.status;
    }, [isMyMessage, item.status, receiptPulse]);

    useEffect(() => {
      if (reactionCount === 0) {
        reactionEntrance.setValue(0);
        reactionBubblePulse.setValue(1);
        previousReactionCount.current = 0;
        return;
      }

      if (previousReactionCount.current !== reactionCount) {
        reactionEntrance.stopAnimation();
        reactionEntrance.setValue(0);
        reactionBubblePulse.stopAnimation();
        reactionBubblePulse.setValue(0.985);
        Animated.spring(reactionEntrance, {
          toValue: 1,
          friction: 8,
          tension: 68,
          useNativeDriver: true,
        }).start();
        Animated.sequence([
          Animated.timing(reactionBubblePulse, {
            toValue: 1.028,
            duration: 120,
            easing: Easing.out(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(reactionBubblePulse, {
            toValue: 1,
            duration: 170,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
        ]).start();
      } else {
        reactionEntrance.setValue(1);
        reactionBubblePulse.setValue(1);
      }

      previousReactionCount.current = reactionCount;
    }, [reactionCount, reactionBubblePulse, reactionEntrance]);

    const metaLabel = timeLabel;

    const reactionNodes = useMemo(() => {
      if (item.deletedForAll) return null;
      if (reactionCount === 0) return null;
      const counts = new Map<string, number>();
      reactions.forEach((reaction) => {
        counts.set(reaction.emoji, (counts.get(reaction.emoji) ?? 0) + 1);
      });
      const summary = Array.from(counts.entries())
        .map(([emoji, count]) => ({ emoji, count }))
        .sort((a, b) => b.count - a.count);
      return (
        <Animated.View
          pointerEvents="box-none"
          style={[
            styles.reactionSummary,
            isMyMessage ? styles.reactionSummaryRight : styles.reactionSummaryLeft,
            reactionEntranceStyle,
          ] as any}
        >
          <Pressable
            style={styles.reactionSummaryPressable}
            onPress={() => onOpenReactionSheet(item)}
          >
            {summary.map(({ emoji, count }) => (
              <View key={`${emoji}-${count}`} style={styles.reactionSummaryItem}>
                <Text style={styles.reactionSummaryEmoji}>{emoji}</Text>
                {count > 1 ? (
                  <Text style={styles.reactionSummaryCount}>{count}</Text>
                ) : null}
              </View>
            ))}
          </Pressable>
        </Animated.View>
      );
    }, [item.deletedForAll, isMyMessage, onOpenReactionSheet, reactionCount, reactionEntranceStyle, reactions, styles]);
    const hasReactionSummary = !item.deletedForAll && reactionCount > 0;

    const canEdit = useMemo(
      () =>
        isMyMessage &&
        item.type === 'text' &&
        !item.deletedForAll &&
        !item.id.startsWith('temp-'),
      [isMyMessage, item.deletedForAll, item.id, item.type]
    );
    const canRetryFailedText = useMemo(
      () =>
        canRetryFailedTextMessage({ item, isMyMessage }) ||
        (
          isMyMessage &&
          item.status === 'failed' &&
          !item.deletedForAll &&
          (item.type === 'image' ||
            item.type === 'video' ||
            item.type === 'document' ||
            item.type === 'voice')
        ),
      [isMyMessage, item]
    );
    const consentFailure = isMyMessage && item.status === 'failed' && !item.deletedForAll &&
      item.sendErrorCode === CHAT_MESSAGING_BLOCKED
      ? getChatGuardFailurePresentation({ code: item.sendErrorCode })
      : null;
    const consentFailureReason = consentFailure ? `${consentFailure.title}. ${consentFailure.message}` : null;
    const mediaOutcomeUnresolved = isMyMessage && item.status === 'failed' && !item.deletedForAll &&
      item.sendErrorCode === CHAT_MEDIA_OUTCOME_UNRESOLVED;

    const showEdited = Boolean(item.editedAt) && !item.deletedForAll;
    const isEncryptedViewOnce = Boolean(
      item.isViewOnce && item.encryptedMedia && (item.type === 'image' || item.type === 'video')
    );
    // A locally persisted open attempt may resume briefly after the server has
    // already recorded consumption. The open handler remains the authority
    // and silently rejects fully consumed rows.
    const canOpenViewOnce = !isMyMessage && isEncryptedViewOnce;
    const isExpressionMessage = isChatExpression(item.mediaKind);
    const emojiOnlyPresentation = item.type === 'text' && !item.deletedForAll
      ? getEmojiOnlyPresentation(item.text)
      : null;
    const emojiOnlyRenderMetrics = emojiOnlyPresentation
      ? getEmojiOnlyRenderMetrics(emojiOnlyPresentation, Platform.OS)
      : null;
    const bubbleFramePolicy = useMemo(
      () => getChatBubbleFramePolicy({
        message: item,
        emojiOnly: Boolean(emojiOnlyPresentation),
      }),
      [emojiOnlyPresentation, item],
    );
    const outerBubbleFrameStyle = useMemo(
      () => bubbleFramePolicy.ownsOuterFrame
        ? getChatBubbleFrameStyle(bubbleFramePolicy, isDark)
        : null,
      [bubbleFramePolicy, isDark],
    );
    const mediaLabel = item.type === 'video' ? 'Video' : 'Photo';
    const viewOnceTitle = isMyMessage
      ? viewOnceViewedByPeer
        ? 'Opened'
        : mediaLabel
      : viewOnceViewedByMe
      ? 'Viewed'
      : mediaLabel;

    const replyMeta = useMemo<ReplyMeta | null>(() => {
      if (!item.replyTo) {
        if (!item.replyToId) return null;
        return {
          icon: 'reply' as ReplyMeta['icon'],
          label: 'Reply',
          preview: 'Original message unavailable',
          canJump: false,
        };
      }
      if (item.replyTo.deletedForAll) {
        return {
          icon: 'message-bulleted-off' as ReplyMeta['icon'],
          label: item.replyTo.senderId === currentUserId ? 'You' : peerName || 'User',
          preview: 'Message deleted',
          canJump: true,
        };
      }
      const iconMap: Record<MessageType['type'], ReplyMeta['icon']> = {
        text: 'chat-outline',
        system: 'information-outline',
        voice: 'microphone-outline',
        image: 'image-outline',
        video: 'video-outline',
        document: 'file-document-outline',
        date_plan: 'calendar-heart',
        location: 'map-marker-outline',
        mood_sticker: 'emoticon-happy-outline',
      };
      let preview = '';
      let thumbnailUri: string | null = null;
      let thumbnailFallbackUri: string | null = null;
      let thumbnailKind: ReplyMeta['thumbnailKind'] = null;
      let thumbnailIsAvatar = false;
      const replyAuthorAvatar = item.replyTo.senderId === currentUserId
        ? currentUserAvatar
        : userAvatar;
      switch (item.replyTo.type) {
        case 'text':
          preview = item.replyTo.text || 'Message';
          break;
        case 'system':
          preview = item.replyTo.text || 'System message';
          break;
        case 'voice':
          preview = 'Voice message';
          break;
        case 'image':
          preview = getChatMessagePreviewText({
            text: item.replyTo.text,
            messageType: 'image',
            mediaKind: item.replyTo.mediaKind,
            isViewOnce: item.replyTo.isViewOnce,
          });
          {
            const replyMedia = item.replyTo.mediaItems?.find((mediaItem) => mediaItem.type === 'image');
            const resolvedThumbnailUri =
              item.replyTo.offlinePreviewUri ??
              (item.replyTo.previewStoragePath
                ? mediaUrisByPath?.[item.replyTo.previewStoragePath]
                : undefined) ??
              replyMedia?.localPreviewUri ??
              (replyMedia?.previewStoragePath
                ? mediaUrisByPath?.[replyMedia.previewStoragePath]
                : undefined) ??
              replyMedia?.previewSignedUrl ??
              item.replyTo.offlineImageUri ??
              (item.replyTo.storagePath
                ? mediaUrisByPath?.[item.replyTo.storagePath]
                : undefined) ??
              (replyMedia?.storagePath
                ? mediaUrisByPath?.[replyMedia.storagePath]
                : undefined) ??
              replyMedia?.localUri ??
              replyMedia?.signedUrl ??
              item.replyTo.previewUrl ??
              item.replyTo.imageUrl ??
              null;
            thumbnailUri = resolvedThumbnailUri ?? replyAuthorAvatar ?? null;
            thumbnailFallbackUri = resolvedThumbnailUri ? replyAuthorAvatar ?? null : null;
            thumbnailIsAvatar = !resolvedThumbnailUri && Boolean(replyAuthorAvatar);
          }
          thumbnailKind = 'image';
          break;
        case 'video':
          preview = 'Video';
          {
            const replyMedia = item.replyTo.mediaItems?.find((mediaItem) => mediaItem.type === 'video');
            const resolvedThumbnailUri =
              item.replyTo.offlinePreviewUri ??
              (item.replyTo.previewStoragePath
                ? mediaUrisByPath?.[item.replyTo.previewStoragePath]
                : undefined) ??
              replyMedia?.localPreviewUri ??
              (replyMedia?.previewStoragePath
                ? mediaUrisByPath?.[replyMedia.previewStoragePath]
                : undefined) ??
              replyMedia?.previewSignedUrl ??
              item.replyTo.previewUrl ??
              null;
            thumbnailUri = resolvedThumbnailUri ?? replyAuthorAvatar ?? null;
            thumbnailFallbackUri = resolvedThumbnailUri ? replyAuthorAvatar ?? null : null;
            thumbnailIsAvatar = !resolvedThumbnailUri && Boolean(replyAuthorAvatar);
          }
          thumbnailKind = 'video';
          break;
        case 'document':
          preview = item.replyTo.document?.name || 'Document';
          break;
        case 'date_plan':
          preview = item.replyTo.dateInvite?.placeName
            ? `Date: ${item.replyTo.dateInvite.placeName}`
            : 'Date plan';
          thumbnailUri = item.replyTo.dateInvite?.mapUrl ?? null;
          thumbnailKind = 'date_plan';
          break;
        case 'location':
          preview = item.replyTo.location?.label ? `Location: ${item.replyTo.location.label}` : 'Location';
          thumbnailUri = item.replyTo.location?.mapUrl ?? null;
          thumbnailKind = 'location';
          break;
        case 'mood_sticker':
          preview = item.replyTo.sticker?.name ? `Sticker: ${item.replyTo.sticker.name}` : 'Sticker';
          break;
        default:
          preview = 'Message';
      }
      if (item.replyTo.isViewOnce && (item.replyTo.type === 'image' || item.replyTo.type === 'video')) {
        const replyLabel = item.replyTo.type === 'video' ? 'View once video' : 'View once photo';
        return {
          icon: 'lock-outline' as ReplyMeta['icon'],
          label: item.replyTo.senderId === currentUserId ? 'You' : peerName || 'User',
          preview: replyLabel,
          canJump: true,
          thumbnailUri: null,
          thumbnailKind: null,
        };
      }
      return {
        icon: iconMap[item.replyTo.type],
        label: item.replyTo.senderId === currentUserId ? 'You' : peerName || 'User',
        preview,
        canJump: true,
        thumbnailUri,
        thumbnailFallbackUri,
        thumbnailKind,
        thumbnailIsAvatar,
      };
    }, [currentUserAvatar, currentUserId, item.replyTo, item.replyToId, mediaUrisByPath, peerName, userAvatar]);

    useEffect(() => {
      setFailedReplyThumbnailUris([]);
    }, [item.id]);

    const resolvedReplyThumbnail = [
      replyMeta?.thumbnailUri
        ? { uri: replyMeta.thumbnailUri, isAvatar: Boolean(replyMeta.thumbnailIsAvatar) }
        : null,
      replyMeta?.thumbnailFallbackUri && replyMeta.thumbnailFallbackUri !== replyMeta.thumbnailUri
        ? { uri: replyMeta.thumbnailFallbackUri, isAvatar: true }
        : null,
    ].find((candidate) => candidate && !failedReplyThumbnailUris.includes(candidate.uri)) ?? null;

    const messageTextNode = useMemo(() => {
      const text = item.text || '';
      if (!text) return null;
      if (emojiOnlyPresentation) {
        return (
          <View
            accessible
            accessibilityRole="text"
            accessibilityLabel={text}
            style={styles.emojiOnlyGlyphRow}
          >
            {emojiOnlyPresentation.sequences.map((sequence, index) => (
              <Text
                key={`${sequence}-${index}`}
                style={[
                  styles.emojiOnlyGlyph,
                  isMyMessage ? styles.myMessageText : styles.theirMessageText,
                  {
                    fontSize: emojiOnlyRenderMetrics?.fontSize,
                    lineHeight: emojiOnlyRenderMetrics?.lineHeight,
                    minWidth: emojiOnlyRenderMetrics?.minWidth,
                  },
                ]}
              >
                {sequence}
              </Text>
            ))}
          </View>
        );
      }
      const baseStyle = [
        styles.messageText,
        styles.messageTextInline,
        isMyMessage ? styles.myMessageText : styles.theirMessageText,
        item.deletedForAll && styles.deletedMessageText,
      ];
      return (
        <ChatLinkifiedText
          text={text}
          style={baseStyle}
          linkStyle={[
            styles.messageLink,
            isMyMessage ? styles.messageLinkMy : styles.messageLinkTheir,
          ]}
          highlightQuery={item.deletedForAll ? undefined : highlightQuery}
          highlightStyle={[
            styles.messageTextHighlight,
            isMyMessage ? styles.messageTextHighlightMy : styles.messageTextHighlightTheir,
          ]}
          onHighlightPress={() => onHighlightPress?.(item.id)}
          onOpenLink={onOpenLink}
        />
      );
    }, [emojiOnlyPresentation, highlightQuery, isMyMessage, item.deletedForAll, item.id, item.text, onHighlightPress, onOpenLink, styles]);

    if (isSystemRow) {
      return (
        <View style={styles.systemRow}>
          <View style={styles.systemBubble}>
            <Text style={styles.systemText}>{item.text}</Text>
          </View>
        </View>
      );
    }

    return (
      <Animated.View
        style={[
          styles.messageContainer,
          isGroupedWithNext ? styles.messageContainerGrouped : null,
          hasReactionSummary ? styles.messageContainerWithReaction : null,
          rowEntranceStyle,
        ]}
      >
        {isFocused ? (
          <Animated.View
            pointerEvents="none"
            style={[styles.messageRowSpotlight, rowSpotlightStyle]}
          >
            <BlurView
              intensity={16}
              tint={isDark ? 'dark' : 'light'}
              style={styles.messageRowSpotlightBlur}
            />
            <View style={[styles.messageRowSpotlightTint, rowTintStyle]} />
            <LinearGradient
              colors={[rowVignetteColor, 'transparent', rowVignetteColor]}
              start={[0, 0]}
              end={[0, 1]}
              style={styles.messageRowVignetteVertical}
            />
            <LinearGradient
              colors={[rowVignetteColor, 'transparent', rowVignetteColor]}
              start={[0, 0]}
              end={[1, 0]}
              style={styles.messageRowVignetteHorizontal}
            />
          </Animated.View>
        ) : null}
        <ChatSwipeReplyRow
          disabled={Boolean(item.deletedForAll)}
          styles={styles}
          iconColor={theme.tint}
          onReply={() => onReply(item)}
        >
          <ChatMessageBubblePressable
          messageId={item.id}
          canRetryFailedText={canRetryFailedText && !consentFailure}
          styles={styles}
          isMyMessage={isMyMessage}
          hasFrame={bubbleFramePolicy.role !== 'none'}
          onFocus={onFocus}
          onRetryFailedMessage={onRetryFailedMessage}
          onLongPress={() => onLongPress(item.id)}
          onPressContent={() => {
            // View-once media is exclusively controlled by the guarded inner
            // action below. Never let a consumed/disabled bubble fall through
            // to the ordinary image or video viewer.
            if (isEncryptedViewOnce) {
              return;
            }
            if (item.type === 'voice') {
              return;
            }
            const resolvedImageUri = resolveChatImageUri(item, cachedImageUrl);
            if (!isExpressionMessage && item.type === 'image' && (resolvedImageUri || item.storagePath)) {
              onViewImage(item, resolvedImageUri || '');
              return;
            }
            const resolvedVideoUri = resolveChatVideoUri(item, cachedVideoUrl);
            if (item.type === 'video' && (resolvedVideoUri || item.storagePath)) {
              onViewVideo(item, resolvedVideoUri || '');
              return;
            }
            if (item.type === 'document' && (item.document?.url || item.storagePath)) {
              onOpenDocument(item);
              return;
            }
            if (item.type === 'date_plan' && item.dateInvite?.mapLink) {
              Linking.openURL(item.dateInvite.mapLink).catch(() => {});
              return;
            }
            if (item.type === 'location' && item.location) {
              onOpenLocation(item);
            }
          }}
        >
          {showAvatar ? (
            userAvatar ? (
              <ExpoImage
                source={{ uri: userAvatar }}
                style={styles.messageAvatar}
                cachePolicy="disk"
                contentFit="cover"
                transition={0}
              />
            ) : (
              <Image
                source={BLOCKED_AVATAR_SOURCE}
                style={styles.messageAvatar}
              />
            )
            ) : showAvatarSpacer ? (
            <View style={styles.messageAvatarSpacer} />
          ) : null}

          <Animated.View style={[
            styles.messageBubble,
            replyMeta && styles.messageBubbleWithReply,
            isMyMessage ? styles.myMessageBubble : styles.theirMessageBubble,
            isMyMessage
              ? (isGroupedWithPrev ? styles.myMessageBubbleGroupedTop : null)
              : (isGroupedWithPrev ? styles.theirMessageBubbleGroupedTop : null),
            isMyMessage
              ? (isGroupedWithNext ? styles.myMessageBubbleGroupedBottom : null)
              : (isGroupedWithNext ? styles.theirMessageBubbleGroupedBottom : null),
            item.deletedForAll && styles.deletedMessageBubble,
            item.type === 'mood_sticker' && styles.stickerBubble,
            item.type === 'mood_sticker' && (isMyMessage ? styles.stickerBubbleMy : styles.stickerBubbleTheir),
            item.type === 'voice' && styles.voiceBubble,
            (item.type === 'image' || item.type === 'video') && !isEncryptedViewOnce && styles.mediaMessageBubble,
            item.type === 'image' && !isEncryptedViewOnce && styles.imageBubble,
            item.type === 'video' && !isEncryptedViewOnce && styles.videoBubble,
            isExpressionMessage && styles.expressionBubble,
            emojiOnlyPresentation && styles.emojiOnlyMessageBubble,
            item.type === 'document' && styles.documentBubble,
            item.type === 'date_plan' && (isMyMessage ? styles.datePlanBubbleMy : styles.datePlanBubbleTheir),
            item.type === 'date_plan' && styles.datePlanBubble,
            item.type === 'location' && styles.locationBubble,
            reactionBubblePulseStyle,
            outerBubbleFrameStyle,
          ]}>
            {isFocused ? (
              <Animated.View
                pointerEvents="none"
                style={[styles.messageFocusSpotlight, focusPulseStyle] as any}
              >
                <BlurView
                  intensity={18}
                  tint={isDark ? 'dark' : 'light'}
                  style={styles.messageFocusSpotlightBlur}
                />
                <View style={[styles.messageFocusSpotlightTint, focusTintStyle]} />
              </Animated.View>
            ) : null}
            {replyMeta && (
              <Pressable
                style={[
                  styles.replyChip,
                  isMyMessage ? styles.replyChipMy : styles.replyChipTheir,
                ]}
                onPress={() => {
                  if (nestedLongPressHandledRef.current) {
                    nestedLongPressHandledRef.current = false;
                    return;
                  }
                  if (!replyMeta.canJump || !item.replyTo?.id) return;
                  onReplyJump(item.replyTo.id);
                }}
                onPressIn={() => {
                  nestedLongPressHandledRef.current = false;
                }}
                onLongPress={(event) => {
                  nestedLongPressHandledRef.current = true;
                  event.stopPropagation();
                  onLongPress(item.id);
                }}
                delayLongPress={450}
              >
                <View
                  style={[
                    styles.replyChipLine,
                    isMyMessage ? styles.replyChipLineMy : styles.replyChipLineTheir,
                  ]}
                />
                {replyMeta.thumbnailKind ? (
                  <View
                    style={[
                      styles.replyChipThumb,
                      resolvedReplyThumbnail?.isAvatar && styles.replyChipThumbAvatar,
                      isMyMessage ? styles.replyChipThumbMy : styles.replyChipThumbTheir,
                    ]}
                  >
                    {resolvedReplyThumbnail ? (
                      <ExpoImage
                        testID={resolvedReplyThumbnail.isAvatar ? 'chat-reply-author-avatar' : 'chat-reply-media-thumbnail'}
                        accessibilityLabel={resolvedReplyThumbnail.isAvatar ? 'Reply author avatar' : 'Reply media thumbnail'}
                        source={{ uri: resolvedReplyThumbnail.uri }}
                        recyclingKey={`${item.id}:reply:${resolvedReplyThumbnail.uri}`}
                        style={styles.replyChipThumbImage}
                        cachePolicy="none"
                        contentFit="cover"
                        transition={0}
                        onError={() => {
                          setFailedReplyThumbnailUris((current) => current.includes(resolvedReplyThumbnail.uri)
                            ? current
                            : [...current, resolvedReplyThumbnail.uri]);
                        }}
                      />
                    ) : (
                      <View
                        style={[
                          styles.replyChipThumbFallback,
                          isMyMessage ? styles.replyChipThumbFallbackMy : styles.replyChipThumbFallbackTheir,
                        ]}
                      >
                        <MaterialCommunityIcons
                          name={
                            replyMeta.thumbnailKind === 'video'
                              ? 'play'
                              : replyMeta.thumbnailKind === 'location' || replyMeta.thumbnailKind === 'date_plan'
                                ? 'map-marker-outline'
                                : replyMeta.icon
                          }
                          size={16}
                          color={isMyMessage ? Colors.light.background : theme.text}
                        />
                      </View>
                    )}
                    {(replyMeta.thumbnailKind === 'video' ||
                      replyMeta.thumbnailKind === 'location' ||
                      replyMeta.thumbnailKind === 'date_plan') ? (
                      <View
                        testID="chat-reply-media-kind-overlay"
                        style={[
                          styles.replyChipThumbOverlay,
                          isMyMessage ? styles.replyChipThumbOverlayMy : styles.replyChipThumbOverlayTheir,
                        ]}
                      >
                        <MaterialCommunityIcons
                          name={
                            replyMeta.thumbnailKind === 'video'
                              ? 'play'
                              : replyMeta.thumbnailKind === 'date_plan'
                                ? 'calendar-heart'
                                : replyMeta.thumbnailKind === 'location'
                                  ? 'navigation-variant-outline'
                                  : replyMeta.icon
                          }
                          size={12}
                          color={isMyMessage ? Colors.light.background : theme.text}
                        />
                      </View>
                    ) : null}
                  </View>
                ) : null}
                <View style={styles.replyChipContent}>
                  <View style={styles.replyChipHeader}>
                    <Text
                      style={[
                        styles.replyChipLabel,
                        isMyMessage && styles.replyChipLabelMy,
                      ]}
                      numberOfLines={1}
                    >
                      {replyMeta.label}
                    </Text>
                  </View>
                  <Text
                    style={[
                      styles.replyChipPreview,
                      isMyMessage && styles.replyChipPreviewMy,
                    ]}
                    numberOfLines={2}
                  >
                    {replyMeta.preview}
                  </Text>
                </View>
              </Pressable>
            )}

            {mediaOutcomeUnresolved ? (
              <View>
                <ChatFailedRetryHint visible={false} isMyMessage={isMyMessage} styles={styles}
                  failureReason={CHAT_MEDIA_OUTCOME_FAILURE_MESSAGE} />
                <Pressable accessibilityRole="button" accessibilityLabel="Check attachment send status"
                  onPress={() => onRetryFailedMessage?.(item.id)}>
                  <Text style={[styles.failedRetryHint, styles.failedRetryHintMy]}>Check status</Text>
                </Pressable>
              </View>
            ) : item.type === 'text' ? (
              <View
                testID={emojiOnlyPresentation ? 'chat-emoji-only-content' : undefined}
                style={[
                  styles.textWithMeta,
                  emojiOnlyPresentation && styles.emojiOnlyTextWithMeta,
                  emojiOnlyPresentation && (
                    isMyMessage
                      ? styles.emojiOnlyTextWithMetaMy
                      : styles.emojiOnlyTextWithMetaTheir
                  ),
                ]}
              >
                {messageTextNode}
                <View
                  testID={emojiOnlyPresentation ? 'chat-emoji-only-meta' : undefined}
                  style={[
                    styles.inlineMetaRow,
                    textInlineMetaStyle,
                    emojiOnlyPresentation && styles.emojiOnlyMetaRow,
                    emojiOnlyPresentation && (
                      isMyMessage
                        ? styles.emojiOnlyMetaRowMy
                        : styles.emojiOnlyMetaRowTheir
                    ),
                  ]}
                  pointerEvents={showEdited ? 'auto' : 'none'}
                >
                  {showEdited ? (
                    <Pressable
                      onPress={() => onOpenEditHistory(item)}
                      hitSlop={6}
                      style={styles.messageMetaEditedWrap}
                    >
                      <Text
                        style={[
                          styles.messageMetaEdited,
                          isMyMessage ? styles.messageMetaEditedMy : styles.messageMetaEditedTheir,
                        ]}
                      >
                        Edited
                      </Text>
                    </Pressable>
                  ) : null}
                  <Text
                    style={[
                      styles.messageMetaText,
                      isMyMessage ? styles.messageMetaTextInlineMy : styles.messageMetaTextInlineTheir,
                      emojiOnlyPresentation && (
                        isMyMessage
                          ? styles.emojiOnlyMetaTextMy
                          : styles.emojiOnlyMetaTextTheir
                      ),
                    ]}
                  >
                    {metaLabel}
                  </Text>
                  {isMyMessage && (
                    <Animated.View style={receiptPulseStyle}>
                      <MaterialCommunityIcons
                        name={receiptIcon?.name || 'clock-outline'}
                        size={inlineReceiptIconSize}
                        color={inlineReceiptIconColor}
                        style={styles.inlineMetaIconText}
                        accessible
                        accessibilityLabel={receiptIcon?.label}
                      />
                    </Animated.View>
                  )}
                </View>
                <ChatFailedRetryHint
                  visible={canRetryFailedText}
                  isMyMessage={isMyMessage}
                  styles={styles}
                  failureReason={consentFailureReason}
                />
                {isMyMessage && item.status === 'queued' && !item.deletedForAll &&
                  item.sendErrorCode === CHAT_GUARDED_RECONCILE_ONLY ? (
                    <Pressable accessibilityRole="button" accessibilityLabel="Check message send status"
                      onPress={() => onRetryFailedMessage?.(item.id)}>
                      <Text style={[styles.failedRetryHint, styles.failedRetryHintMy]}>Check status</Text>
                    </Pressable>
                  ) : null}
              </View>
            ) : isEncryptedViewOnce ? (
              <Pressable
                onPress={() => {
                  if (nestedLongPressHandledRef.current) {
                    nestedLongPressHandledRef.current = false;
                    return;
                  }
                  if (canOpenViewOnce) {
                    onOpenViewOnce(item);
                  }
                }}
                onPressIn={() => {
                  nestedLongPressHandledRef.current = false;
                }}
                onLongPress={(event) => {
                  nestedLongPressHandledRef.current = true;
                  event.stopPropagation();
                  onLongPress(item.id);
                }}
                delayLongPress={450}
                disabled={!canOpenViewOnce}
                style={styles.viewOnceInlineRow}
              >
                <SecureViewOnceSeal
                  state={
                    (isMyMessage ? viewOnceViewedByPeer : viewOnceViewedByMe)
                      ? 'consumed'
                      : 'idle'
                  }
                  color={isMyMessage ? Colors.light.background : theme.tint}
                  backgroundColor={isMyMessage ? 'rgba(255,255,255,0.12)' : withAlpha(theme.tint, 0.1)}
                  size={30}
                  iconSize={15}
                />
                <Text
                  numberOfLines={1}
                    style={[
                      styles.viewOnceTitle,
                      isMyMessage
                        ? { color: Colors.light.background }
                        : styles.viewOnceTitleTheir,
                      styles.viewOnceTitleItalic,
                      styles.viewOnceInlineLabel,
                    ]}
                  >
                  {viewOnceTitle}
                </Text>
                <View
                  style={styles.viewOnceInlineMetaRow}
                  pointerEvents="none"
                >
                  <Text
                    style={[
                      styles.messageMetaText,
                      isMyMessage ? styles.messageMetaTextInlineMy : styles.messageMetaTextInlineTheir,
                    ]}
                  >
                    {metaLabel}
                  </Text>
                  {isMyMessage ? (
                    <Animated.View style={receiptPulseStyle}>
                      <MaterialCommunityIcons
                        name={receiptIcon?.name || 'clock-outline'}
                        size={inlineReceiptIconSize}
                        color={inlineReceiptIconColor}
                        style={styles.inlineMetaIconText}
                        accessible
                        accessibilityLabel={receiptIcon?.label}
                      />
                    </Animated.View>
                  ) : null}
                </View>
              </Pressable>
            ) : item.type === 'voice' ? (
              <VoiceMessageContent
                item={item}
                isMyMessage={isMyMessage}
                isPlaying={isPlaying}
                styles={styles}
                theme={theme}
                isDark={isDark}
                onToggleVoice={onToggleVoice}
                onLongPress={() => onLongPress(item.id)}
              />
              ) : item.type === 'image' || item.type === 'video' ? (
                <MediaMessageContent
                  item={item}
                  isMyMessage={isMyMessage}
                  imageSize={imageSize}
                  cachedImageUrl={cachedImageUrl}
                  cachedVideoUrl={cachedVideoUrl}
                  mediaUrisByPath={mediaUrisByPath}
                  mediaFailure={mediaFailure}
                  timeLabel={metaLabel}
                  styles={styles}
                  theme={theme}
                  isDark={isDark}
                  receiptPulseStyle={receiptPulseStyle}
                  framePolicy={bubbleFramePolicy}
                  onMediaLoadError={onRefreshMedia}
                  onMediaLoadSuccess={onMediaLoadSuccess}
                  onRetryMedia={onRetryMedia}
                  onRetryFailedMessage={onRetryFailedMessage}
                  onViewImage={onViewImage}
                  onViewVideo={onViewVideo}
                  onManageAlbumItem={onManageAlbumItem}
                  onLongPress={() => onLongPress(item.id)}
                />
              ) : item.type === 'date_plan' ? (
                <DatePlanMessageContent
                  item={item}
                  isMyMessage={isMyMessage}
                  userAvatar={userAvatar}
                  peerName={peerName}
                  theme={theme}
                  isDark={isDark}
                  styles={styles}
                  datePlanActionId={datePlanActionId}
                  datePlanCalendarActionId={datePlanCalendarActionId}
                  onAcceptDatePlan={onAcceptDatePlan}
                  onSuggestAnotherTime={onSuggestAnotherTime}
                  onSuggestAnotherPlace={onSuggestAnotherPlace}
                  onSuggestBoth={onSuggestBoth}
                  onRescheduleDatePlan={onRescheduleDatePlan}
                  onCancelDatePlan={onCancelDatePlan}
                  onRequestDatePlanConcierge={onRequestDatePlanConcierge}
                  onAddDatePlanToCalendar={onAddDatePlanToCalendar}
                />
              ) : item.type === 'location' ? (
                <LocationMessageContent
                  item={item}
                  isMyMessage={isMyMessage}
                  styles={styles}
                  theme={theme}
                  onStopLiveShare={onStopLiveShare}
                  formatRemainingTime={formatRemainingTime}
                />
              ) : item.type === 'document' ? (
                <DocumentMessageContent
                  item={item}
                  isMyMessage={isMyMessage}
                  styles={styles}
                  theme={theme}
                />
              ) : item.type === 'mood_sticker' ? (
                <View
                  style={[
                    styles.moodStickerContainer,
                    isMyMessage ? styles.moodStickerContainerMy : styles.moodStickerContainerTheir,
                    {
                      backgroundColor: withAlpha(
                        item.sticker?.color || theme.tint,
                        isMyMessage ? (isDark ? 0.22 : 0.16) : 0.12,
                      ),
                      borderColor: withAlpha(
                        item.sticker?.color || theme.tint,
                        isMyMessage ? (isDark ? 0.34 : 0.26) : (isDark ? 0.26 : 0.18),
                      ),
                      shadowColor: item.sticker?.color || theme.tint,
                    },
                  ]}
                >
                  <Text style={styles.moodStickerEmoji}>{item.sticker?.emoji}</Text>
                  <Text
                    style={[
                      styles.moodStickerName,
                      {
                        color: isMyMessage
                          ? (isDark ? '#F7FFFD' : '#7A4600')
                          : item.sticker?.color || theme.tint,
                      },
                    ]}
                  >
                    {item.sticker?.name}
                  </Text>
                </View>
              ) : null}

            {item.type !== 'text' && item.type !== 'video' && item.type !== 'image' && (
              <Animated.View
                style={[
                  styles.messageMetaRow,
                  isMyMessage ? styles.messageMetaRight : styles.messageMetaLeft,
                  isMyMessage ? styles.receiptMetaBadge : null,
                  isMyMessage ? receiptBadgeToneStyle : null,
                  isMyMessage ? receiptPulseStyle : null,
                ]}
                pointerEvents="none"
              >
                <Text
                  style={[
                    styles.messageMetaText,
                    isMyMessage ? styles.messageMetaTextMy : styles.messageMetaTextTheir,
                  ]}
                >
                  {metaLabel}
                </Text>
                {isMyMessage && (
                  <MaterialCommunityIcons
                    name={receiptIcon?.name || 'clock-outline'}
                    size={receiptIcon?.size || 13}
                    color={item.status === 'read' ? getReadReceiptColor(isDark, 'neutral') : receiptIcon?.color || '#C6D7D3'}
                    style={styles.messageMetaIcon}
                    accessible
                    accessibilityLabel={receiptIcon?.label}
                  />
                )}
              </Animated.View>
            )}

            {item.type !== 'text' && consentFailureReason ? (
              <ChatFailedRetryHint
                visible={false}
                isMyMessage={isMyMessage}
                styles={styles}
                failureReason={consentFailureReason}
              />
            ) : null}

            {reactionNodes}

            {!isGroupedWithNext && bubbleFramePolicy.ownsOuterFrame ? (
              <View
                pointerEvents="none"
                style={[
                  styles.bubbleTail,
                  isMyMessage ? styles.bubbleTailRight : styles.bubbleTailLeft,
                ]}
              >
                <RNSvg
                  width="100%"
                  height="100%"
                  viewBox="0 0 16 18"
                  style={!isMyMessage ? styles.bubbleTailSvgLeft : undefined}
                >
                  <Path
                    d={CHAT_BUBBLE_TAIL_PATH}
                    fill={bubbleTailFill}
                    stroke={bubbleTailStroke}
                    strokeWidth={bubbleTailStrokeWidth}
                  />
                </RNSvg>
              </View>
            ) : null}
          </Animated.View>
          </ChatMessageBubblePressable>
        </ChatSwipeReplyRow>

        {isReactionOpen ? (
          <ChatQuickReactionsBar
            item={item}
            isMyMessage={isMyMessage}
            isActionPinned={isActionPinned}
            canEdit={canEdit}
            quickReactions={QUICK_REACTIONS}
            styles={styles}
            theme={theme}
            isDark={isDark}
            timeLabel={metaLabel}
            imageSize={imageSize}
            cachedImageUrl={cachedImageUrl}
            cachedVideoUrl={cachedVideoUrl}
            isPlaying={isPlaying}
            onToggleVoice={onToggleVoice}
            onStopLiveShare={onStopLiveShare}
            formatRemainingTime={formatRemainingTime}
            onAddReaction={onAddReaction}
            onCloseReactions={onCloseReactions}
            onReply={onReply}
            onCopyMessage={onCopyMessage}
            onEditMessage={onEditMessage}
            onTogglePin={onTogglePin}
            onDeleteMessage={onDeleteMessage}
          />
        ) : null}
      </Animated.View>
    );
  },
  areMessageRowPropsEqual
);

MessageRowItem.displayName = "MessageRowItem";
