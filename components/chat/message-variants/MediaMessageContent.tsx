import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Pressable, StyleSheet, Text, View, type GestureResponderEvent } from "react-native";
import { Image as ExpoImage } from "expo-image";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Colors } from "@/constants/theme";
import type { MessageType } from "@/components/chat/types";
import type { ChatMessageStyles } from "@/components/chat/message-variants/shared";
import { getReadReceiptColor, getReceiptIconState } from "@/components/chat/message-variants/shared";
import VideoPreview from "@/components/chat/message-variants/VideoPreview";
import { resolveChatImageUri, resolveChatVideoUri } from "@/lib/chat/media-uri";
import { getMessageImageItems } from "@/lib/chat/media-album";
import type { ChatMediaAccessFailure } from "@/lib/chat/media/chat-media-access";
import {
  getChatAttachmentFailurePresentation,
  getChatAttachmentRetryLabel,
  isChatMediaProviderUnavailable,
} from "@/lib/chat/attachments/chat-attachment-error";
import { getChatAlbumSendStage } from '@/lib/chat/album/chat-media-album';
import {
  isChatExpression,
  isTransparentChatExpression,
} from '@/lib/chat/expressions/chat-expression-presentation';
import { useReduceMotion } from '@/hooks/useReduceMotion';
import ProviderExpressionMediaView from '@/components/chat/ProviderExpressionMediaView';
import {
  getChatBubbleFramePolicy,
  type ChatBubbleFramePolicy,
} from '@/lib/chat/ui/bubble-frame-policy';
import { getChatBubbleFrameStyle } from '@/lib/chat/ui/bubble-frame-style';

type MediaMessageContentProps = {
  item: MessageType;
  isMyMessage: boolean;
  imageSize?: { width: number; height: number };
  cachedImageUrl?: string;
  cachedVideoUrl?: string;
  mediaUrisByPath?: Readonly<Record<string, string>>;
  mediaFailure?: ChatMediaAccessFailure;
  timeLabel: string;
  styles: ChatMessageStyles;
  theme: typeof Colors.light;
  isDark: boolean;
  receiptPulseStyle: any;
  framePolicy?: ChatBubbleFramePolicy;
  onMediaLoadError?: (message: MessageType) => void;
  onMediaLoadSuccess?: (message: MessageType, renderedUri: string) => void;
  onRetryMedia?: (message: MessageType) => void;
  onRetryFailedMessage?: (messageId: string) => void;
  onViewImage?: (message: MessageType, renderedUrl: string, albumIndex?: number) => void;
  onViewVideo?: (message: MessageType, renderedUrl: string, albumIndex?: number) => void;
  onManageAlbumItem?: (message: MessageType, albumIndex: number) => void;
  onLongPress?: () => void;
};

const MediaMessageContent = memo(
  ({
    item,
    isMyMessage,
    imageSize,
    cachedImageUrl,
    cachedVideoUrl,
    mediaUrisByPath,
    mediaFailure,
    timeLabel,
    styles,
    isDark,
    receiptPulseStyle,
    framePolicy: suppliedFramePolicy,
    onMediaLoadError,
    onMediaLoadSuccess,
    onRetryMedia,
    onRetryFailedMessage,
    onViewImage,
    onViewVideo,
    onManageAlbumItem,
    onLongPress,
  }: MediaMessageContentProps) => {
    const reduceMotion = useReduceMotion();
    const framePolicy = useMemo(
      () => suppliedFramePolicy ?? getChatBubbleFramePolicy({ message: item }),
      [item, suppliedFramePolicy],
    );
    const mediaFrameStyle = useMemo(
      () => getChatBubbleFrameStyle(framePolicy, isDark),
      [framePolicy, isDark],
    );
    const expressionImageRef = useRef<InstanceType<typeof ExpoImage> | null>(null);
    const expressionPlaybackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [expressionPlaybackActive, setExpressionPlaybackActive] = useState(!reduceMotion);
    const [failedVisualUris, setFailedVisualUris] = useState<ReadonlySet<string>>(() => new Set());
    const handledLongPressRef = useRef(false);

    const beginMediaPress = useCallback(() => {
      handledLongPressRef.current = false;
    }, []);
    const handleMediaLongPress = useCallback((
      event?: GestureResponderEvent,
      action?: () => void,
    ) => {
      handledLongPressRef.current = true;
      event?.stopPropagation();
      (action ?? onLongPress)?.();
    }, [onLongPress]);
    const consumeHandledLongPress = useCallback(() => {
      if (!handledLongPressRef.current) return false;
      handledLongPressRef.current = false;
      return true;
    }, []);
    const markVisualFailed = useCallback((uri: string) => {
      setFailedVisualUris((current) => {
        if (current.has(uri)) return current;
        const next = new Set(current);
        next.add(uri);
        return next;
      });
    }, []);
    const markVisualLoaded = useCallback((uri: string) => {
      setFailedVisualUris((current) => {
        if (!current.has(uri)) return current;
        const next = new Set(current);
        next.delete(uri);
        return next;
      });
    }, []);

    useEffect(() => {
      setExpressionPlaybackActive(!reduceMotion);
      setFailedVisualUris(new Set());
      return () => {
        if (expressionPlaybackTimerRef.current) clearTimeout(expressionPlaybackTimerRef.current);
      };
    }, [item.id, reduceMotion]);

    const playReducedMotionExpression = useCallback(() => {
      if (!reduceMotion) return;
      if (expressionPlaybackTimerRef.current) clearTimeout(expressionPlaybackTimerRef.current);
      setExpressionPlaybackActive(true);
      void expressionImageRef.current?.startAnimating();
      expressionPlaybackTimerRef.current = setTimeout(() => {
        void expressionImageRef.current?.stopAnimating();
        setExpressionPlaybackActive(false);
      }, 3000);
    }, [reduceMotion]);

    const attachmentFailure = isMyMessage && item.status === 'failed'
      ? getChatAttachmentFailurePresentation(item.sendErrorCode)
      : null;
    const attachmentRetryLabel =
      isMyMessage && item.status === 'queued' && item.sendErrorCode
        ? getChatAttachmentRetryLabel(item.sendErrorCode)
        : null;
    const providerUnavailable = isMyMessage && item.status === 'failed' &&
      isChatMediaProviderUnavailable(item.sendErrorCode);
    const messagingRestricted = isMyMessage && item.status === 'failed' &&
      item.sendErrorCode?.trim().toUpperCase() === 'MESSAGING_TEMPORARILY_RESTRICTED';
    const mediaRestricted = isMyMessage && item.status === 'failed' &&
      item.sendErrorCode?.trim().toUpperCase() === 'MEDIA_TEMPORARILY_RESTRICTED';
    const receiptIcon = isMyMessage ? getReceiptIconState(item.status, isDark) : null;
    const unavailableTitle = mediaFailure ? 'Media unavailable' : null;
    const unavailableCopy =
      mediaFailure === 'missing_storage_path'
        ? 'This attachment is incomplete.'
        : mediaFailure === 'retry_exhausted'
        ? 'Tap to try loading it again.'
        : mediaFailure
        ? 'Retrying securely…'
        : null;
    const resolvedVideoUri =
      item.type === 'video'
        ? resolveChatVideoUri(item, cachedVideoUrl)
        : null;
    const albumSendStage = getChatAlbumSendStage(item.mediaItems ?? []);
    const activeSendLabel = albumSendStage?.kind === 'preparing'
      ? 'Preparing...'
      : albumSendStage?.kind === 'checking_safety'
        ? 'Checking safety...'
        : albumSendStage?.kind === 'uploading'
          ? `Uploading ${Math.round(albumSendStage.progress * 100)}%`
          : 'Sending...';
    const deliveryLabel =
      isMyMessage && item.status === 'queued'
        ? attachmentRetryLabel ?? 'Waiting to send'
        : isMyMessage && item.status === 'sending'
          ? activeSendLabel
        : attachmentFailure
          ? attachmentFailure.retryable
            ? 'Couldn’t send · Tap to retry'
            : 'Not sent · Choose another'
          : null;
    const resolvedDeliveryLabel = messagingRestricted
      ? 'Messaging paused · Tap for details'
      : mediaRestricted
      ? 'Photo sharing paused · Tap for details'
      : providerUnavailable
      ? 'Couldn’t check this photo · Try again'
      : deliveryLabel;
    const deliveryBadge = resolvedDeliveryLabel ? (
      <View
        style={[
          deliveryStyles.badge,
          item.status === 'failed' && deliveryStyles.failedBadge,
        ]}
        pointerEvents="none"
      >
        <MaterialCommunityIcons
          name={
            messagingRestricted
              ? 'pause-circle-outline'
              : item.status === 'failed'
              ? 'alert-circle-outline'
              : item.status === 'sending'
                ? albumSendStage?.kind === 'preparing'
                  ? 'clock-outline'
                  : albumSendStage?.kind === 'checking_safety'
                    ? 'shield-check-outline'
                    : 'cloud-upload-outline'
                : 'clock-outline'
          }
          size={13}
          color="#FFFFFF"
        />
        <Text style={deliveryStyles.label}>{resolvedDeliveryLabel}</Text>
      </View>
    ) : null;
    const mediaReceiptToneStyle = useMemo(() => {
      if (!isMyMessage) return null;
      switch (item.status) {
        case 'read':
          return styles.mediaMetaOverlayRead;
        case 'delivered':
          return styles.mediaMetaOverlayDelivered;
        case 'sent':
          return styles.mediaMetaOverlaySent;
        default:
          return styles.mediaMetaOverlaySent;
      }
    }, [isMyMessage, item.status, styles.mediaMetaOverlayDelivered, styles.mediaMetaOverlayRead, styles.mediaMetaOverlaySent]);

    if (item.type === 'image') {
      const resolvedImageUri = resolveChatImageUri(item, cachedImageUrl);
      const mediaItems = getMessageImageItems(item);
      const primaryPreviewUri =
        mediaItems[0]?.localPreviewUri ??
        (mediaItems[0]?.previewStoragePath
          ? mediaUrisByPath?.[mediaItems[0].previewStoragePath]
          : mediaItems[0]?.previewSignedUrl);
      const primaryImageUri =
        resolvedImageUri ??
        primaryPreviewUri ??
        (mediaItems[0]?.storagePath
          ? mediaUrisByPath?.[mediaItems[0].storagePath]
          : mediaItems[0]?.signedUrl) ??
        (item.status === 'queued' || item.status === 'sending'
          ? mediaItems[0]?.localUri
          : undefined);
      const visibleItems = mediaItems.slice(0, 4);
      const isAlbum = mediaItems.length > 1;
      const transparentExpression = isTransparentChatExpression(item.mediaKind);
      const expressionMessage = isChatExpression(item.mediaKind);
      const frameWidth = imageSize?.width ?? 340;
      const frameHeight = imageSize?.height ?? (isAlbum ? Math.round(frameWidth * 0.86) : 340);
      const resolveTileUri = (mediaItem: (typeof mediaItems)[number], tileIndex: number) => {
        const optimisticLocalUri =
          item.status === 'queued' || item.status === 'sending'
            ? mediaItem.localUri
            : undefined;
        const previewUri = mediaItem.localPreviewUri
          ?? (mediaItem.previewStoragePath
            ? mediaUrisByPath?.[mediaItem.previewStoragePath]
            : mediaItem.previewSignedUrl);
        const originalUri = mediaUrisByPath?.[mediaItem.storagePath];
        const cachedOriginalUri =
          originalUri?.startsWith('file://') || originalUri?.startsWith('content://')
            ? originalUri
            : undefined;
        return cachedOriginalUri
          ?? previewUri
          ?? originalUri
          ?? optimisticLocalUri
          ?? (!mediaItem.storagePath ? mediaItem.signedUrl : undefined)
          ?? (tileIndex === 0 ? primaryImageUri : undefined);
      };
      const openTile = (
        mediaItem: (typeof mediaItems)[number],
        uri: string | undefined,
        albumIndex: number,
      ) => {
        if (
          mediaItem.transferState === 'retryable_failed' ||
          mediaItem.transferState === 'terminal_failed'
        ) {
          onManageAlbumItem?.(item, albumIndex);
          return;
        }
        // A fully uploaded album can still fail atomic server finalisation.
        // In that state the media remains locally viewable, but tapping the
        // failed bubble must retry the durable command rather than opening the
        // viewer and making the visible retry affordance ineffective.
        if (isMyMessage && item.status === 'failed') {
          if (attachmentFailure?.retryable === false) return;
          onRetryFailedMessage?.(item.id);
          return;
        }
        if (!uri) {
          if (mediaItem.storagePath || item.storagePath) {
            onRetryMedia?.({ ...item, storagePath: mediaItem.storagePath || item.storagePath });
          }
          return;
        }
        if (mediaItem.type === 'video') {
          onViewVideo?.({
            ...item,
            type: 'video',
            storagePath: mediaItem.storagePath,
            videoUrl: mediaItem.signedUrl,
            offlineVideoUri: mediaItem.localUri,
            previewStoragePath: mediaItem.previewStoragePath,
          }, uri, albumIndex);
          return;
        }
        onViewImage?.(item, uri, albumIndex);
      };
      const renderTile = (mediaItem: (typeof mediaItems)[number], tileIndex: number) => {
        const previewUri = mediaItem.localPreviewUri
          ?? (mediaItem.previewStoragePath
            ? mediaUrisByPath?.[mediaItem.previewStoragePath]
            : mediaItem.previewSignedUrl);
        const uri = resolveTileUri(mediaItem, tileIndex);
        const remaining = tileIndex === 3 ? mediaItems.length - 4 : 0;
        const openIndex = remaining > 0 ? 4 : tileIndex;
        const openItem = mediaItems[openIndex] ?? mediaItem;
        const openUri = resolveTileUri(openItem, openIndex);
        return (
          <Pressable
            key={mediaItem.attachmentId || `${item.id}-${tileIndex}`}
            style={({ pressed }) => [albumStyles.tile, pressed && albumStyles.tilePressed]}
            onPress={(event) => {
              if (consumeHandledLongPress()) return;
              if (isMyMessage && item.status === 'failed') event.stopPropagation();
              openTile(openItem, openUri, openIndex);
            }}
            onPressIn={beginMediaPress}
            onLongPress={(event) => handleMediaLongPress(
              event,
              isMyMessage && isAlbum && ['queued', 'sending', 'failed'].includes(item.status ?? '')
                ? () => onManageAlbumItem?.(item, openIndex)
                : undefined,
            )}
            delayLongPress={450}
            accessibilityRole="button"
            accessibilityLabel={
              remaining > 0
                ? `Open ${remaining} more ${remaining === 1 ? 'photo' : 'photos'}`
                : `Open photo ${tileIndex + 1} of ${mediaItems.length}`
            }
            accessibilityHint={
              isMyMessage && isAlbum && ['queued', 'sending', 'failed'].includes(item.status ?? '')
                ? 'Press and hold to cancel this item or the whole album.'
                : undefined
            }
          >
            {uri && !failedVisualUris.has(uri) ? (
              <ExpoImage
                source={{ uri }}
                style={StyleSheet.absoluteFill}
                recyclingKey={`${item.id}:${mediaItem.attachmentId || tileIndex}:${uri}`}
                cachePolicy="none"
                contentFit="cover"
                transition={100}
                onLoad={() => {
                  markVisualLoaded(uri);
                  onMediaLoadSuccess?.(
                    {
                      ...item,
                      storagePath: previewUri
                        ? mediaItem.previewStoragePath || null
                        : mediaItem.storagePath || item.storagePath,
                    },
                    uri,
                  );
                }}
                onError={() => {
                  markVisualFailed(uri);
                  onMediaLoadError?.({ ...item, storagePath: mediaItem.storagePath || item.storagePath });
                }}
              />
            ) : (
              <View style={albumStyles.placeholder}>
                <MaterialCommunityIcons name="image-outline" size={30} color="rgba(255,255,255,0.72)" />
                {unavailableTitle ? <Text style={albumStyles.placeholderText}>{unavailableTitle}</Text> : null}
                {unavailableCopy ? <Text style={albumStyles.placeholderCopy}>{unavailableCopy}</Text> : null}
              </View>
            )}
            {remaining > 0 ? (
              <View style={albumStyles.moreOverlay}>
                <Text style={albumStyles.moreText}>+{remaining}</Text>
              </View>
            ) : null}
            {mediaItem.type === 'video' && remaining <= 0 ? (
              <View pointerEvents="none" style={albumStyles.videoBadge}>
                <MaterialCommunityIcons name="play" size={18} color="#FFFFFF" />
              </View>
            ) : null}
            {mediaItem.transferState === 'retryable_failed' || mediaItem.transferState === 'terminal_failed' ? (
              <View pointerEvents="none" style={albumStyles.itemStateBadge}>
                <MaterialCommunityIcons name="alert-circle-outline" size={15} color="#FFFFFF" />
                <Text style={albumStyles.itemStateText}>
                  {mediaItem.transferState === 'terminal_failed' ? 'Choose another' : 'Tap to retry'}
                </Text>
              </View>
            ) : mediaItem.transferState === 'cancelling' ? (
              <View pointerEvents="none" style={albumStyles.itemStateBadge}>
                <MaterialCommunityIcons name="close-circle-outline" size={15} color="#FFFFFF" />
                <Text style={albumStyles.itemStateText}>Cancelling</Text>
              </View>
            ) : mediaItem.transferState === 'uploading' ? (
              <View pointerEvents="none" style={albumStyles.itemStateBadge}>
                <MaterialCommunityIcons name="cloud-upload-outline" size={15} color="#FFFFFF" />
                <Text style={albumStyles.itemStateText}>
                  {typeof mediaItem.uploadProgress === 'number'
                    ? `${Math.round(mediaItem.uploadProgress * 100)}%`
                    : 'Uploading'}
                </Text>
              </View>
            ) : null}
          </Pressable>
        );
      };
      if (expressionMessage && !isAlbum) {
        const expressionLabel = item.mediaKind === 'giphy_emoji'
          ? 'Animated emoji'
          : item.mediaKind === 'giphy_sticker'
            ? 'Animated sticker'
            : item.mediaKind === 'giphy_text'
              ? 'Animated text'
              : 'GIF';
        const expressionMeta = (
          <Animated.View
            testID="chat-expression-meta"
            pointerEvents="none"
            style={[
              expressionStyles.metaRow,
              transparentExpression
                ? expressionStyles.transparentMetaRow
                : expressionStyles.overlayMetaRow,
              transparentExpression && (
                isMyMessage
                  ? expressionStyles.transparentMetaRowMy
                  : isDark
                    ? expressionStyles.transparentMetaRowTheirDark
                    : expressionStyles.transparentMetaRowTheirLight
              ),
              isMyMessage ? receiptPulseStyle : null,
            ]}
          >
            <Text
              style={[
                expressionStyles.metaText,
                transparentExpression && !isMyMessage && !isDark
                  ? expressionStyles.metaTextDark
                  : null,
              ]}
            >
              {timeLabel}
            </Text>
            {isMyMessage ? (
              <MaterialCommunityIcons
                name={receiptIcon?.name || 'clock-outline'}
                size={receiptIcon?.size || 13}
                color={
                  item.status === 'read'
                    ? getReadReceiptColor(isDark)
                    : item.status === 'failed'
                      ? '#FF908B'
                      : 'rgba(255,255,255,0.9)'
                }
                accessible
                accessibilityLabel={receiptIcon?.label}
              />
            ) : null}
          </Animated.View>
        );
        return (
          <View
            accessible={!reduceMotion}
            accessibilityRole="image"
            accessibilityLabel={expressionLabel}
            style={[
              expressionStyles.container,
              { width: frameWidth },
            ]}
          >
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={reduceMotion ? `Play ${expressionLabel.toLowerCase()}` : undefined}
                accessibilityHint={reduceMotion ? 'Plays this animation briefly' : undefined}
                onPressIn={beginMediaPress}
                onLongPress={handleMediaLongPress}
                delayLongPress={450}
                onPress={() => {
                  if (consumeHandledLongPress()) return;
                  playReducedMotionExpression();
                }}
                style={[
                  { width: frameWidth, height: frameHeight },
                  !transparentExpression && expressionStyles.gifSurface,
                  !transparentExpression && mediaFrameStyle,
                ]}
              >
                {item.providerMedia ? (
                  <ProviderExpressionMediaView
                    key={`${item.id}:${item.providerMedia.providerMediaId}`}
                    reference={item.providerMedia}
                    autoPlay={!reduceMotion && expressionPlaybackActive}
                    transparent={transparentExpression}
                    style={StyleSheet.absoluteFill}
                    fallback={(
                      <View style={[albumStyles.placeholder, expressionStyles.placeholder]}>
                        <MaterialCommunityIcons name="sticker-emoji" size={28} color="rgba(255,255,255,0.72)" />
                      </View>
                    )}
                  />
                ) : primaryImageUri && !failedVisualUris.has(primaryImageUri) ? (
                  <ExpoImage
                    ref={expressionImageRef}
                    source={{ uri: primaryImageUri }}
                    style={StyleSheet.absoluteFill}
                    recyclingKey={`${item.id}:expression:${primaryImageUri}`}
                    cachePolicy="none"
                    contentFit={transparentExpression ? 'contain' : 'cover'}
                    transition={100}
                    autoplay={!reduceMotion && expressionPlaybackActive}
                    onLoad={() => {
                      markVisualLoaded(primaryImageUri);
                      onMediaLoadSuccess?.({
                        ...item,
                        storagePath: primaryPreviewUri
                          ? mediaItems[0]?.previewStoragePath || null
                          : mediaItems[0]?.storagePath || item.storagePath,
                      }, primaryImageUri);
                    }}
                    onError={() => {
                      markVisualFailed(primaryImageUri);
                      onMediaLoadError?.(item);
                    }}
                  />
                ) : (
                  <View style={[albumStyles.placeholder, expressionStyles.placeholder]}>
                    <MaterialCommunityIcons name="sticker-emoji" size={28} color="rgba(255,255,255,0.72)" />
                  </View>
                )}
                {item.providerMedia ? (
                  <View pointerEvents="none" style={expressionStyles.attributionBadge}>
                    <Text style={expressionStyles.attributionText}>GIPHY</Text>
                  </View>
                ) : null}
                {reduceMotion && !expressionPlaybackActive && (primaryImageUri || item.providerMedia) ? (
                  <View pointerEvents="none" style={expressionStyles.playBadge}>
                    <MaterialCommunityIcons name="play" size={20} color="#FFFFFF" />
                  </View>
                ) : null}
                {deliveryBadge}
                {!transparentExpression ? expressionMeta : null}
            </Pressable>
            {transparentExpression ? expressionMeta : null}
            {isMyMessage && item.status === 'failed' && attachmentFailure?.retryable !== false ? (
              <Pressable
                style={deliveryStyles.retryHitTarget}
                onPress={(event) => {
                  event.stopPropagation();
                  onRetryFailedMessage?.(item.id);
                }}
                accessibilityRole="button"
                accessibilityLabel={`Retry sending ${expressionLabel.toLowerCase()}`}
              />
            ) : null}
          </View>
        );
      }
      return (
        <View
          style={[
            styles.imageMessageContainer,
            styles.mediaSurface,
            transparentExpression && expressionStyles.transparentSurface,
            { width: frameWidth },
            mediaFrameStyle,
          ]}
        >
          {isAlbum ? (
            <View style={[albumStyles.album, { height: frameHeight }]}>
              {visibleItems.length === 2 ? (
                <View style={albumStyles.row}>{visibleItems.map(renderTile)}</View>
              ) : visibleItems.length === 3 ? (
                <View style={albumStyles.row}>
                  <View style={albumStyles.largeTile}>{renderTile(visibleItems[0], 0)}</View>
                  <View style={albumStyles.column}>{visibleItems.slice(1).map((entry, index) => renderTile(entry, index + 1))}</View>
                </View>
              ) : (
                <View style={albumStyles.column}>
                  <View style={albumStyles.row}>{visibleItems.slice(0, 2).map(renderTile)}</View>
                  <View style={albumStyles.row}>{visibleItems.slice(2, 4).map((entry, index) => renderTile(entry, index + 2))}</View>
                </View>
              )}
            </View>
          ) : mediaItems[0] ? (
            <Pressable
              onPress={(event) => {
                if (consumeHandledLongPress()) return;
                if (isMyMessage && item.status === 'failed') event.stopPropagation();
                openTile(mediaItems[0], primaryImageUri, 0);
              }}
              onPressIn={beginMediaPress}
              onLongPress={handleMediaLongPress}
              delayLongPress={450}
              style={[albumStyles.singleMediaTile, { width: '100%', height: frameHeight }]}
              accessibilityRole="button"
              accessibilityLabel="Open photo"
            >
              {primaryImageUri && !failedVisualUris.has(primaryImageUri) ? (
                <ExpoImage
                  source={{ uri: primaryImageUri }}
                  style={StyleSheet.absoluteFill}
                  recyclingKey={`${item.id}:${mediaItems[0].attachmentId || 'primary'}:${primaryImageUri}`}
                  cachePolicy="none"
                  contentFit={transparentExpression ? 'contain' : 'cover'}
                  transition={100}
                  onLoad={() => {
                    markVisualLoaded(primaryImageUri);
                    onMediaLoadSuccess?.(
                      {
                        ...item,
                        storagePath: primaryPreviewUri
                          ? mediaItems[0].previewStoragePath || null
                          : mediaItems[0].storagePath || item.storagePath,
                      },
                      primaryImageUri,
                    );
                  }}
                  onError={() => {
                    markVisualFailed(primaryImageUri);
                    onMediaLoadError?.(item);
                  }}
                />
              ) : (
                <View style={albumStyles.placeholder}>
                  <MaterialCommunityIcons name="image-outline" size={32} color="rgba(255,255,255,0.72)" />
                  {unavailableTitle ? <Text style={albumStyles.placeholderText}>{unavailableTitle}</Text> : null}
                  {unavailableCopy ? <Text style={albumStyles.placeholderCopy}>{unavailableCopy}</Text> : null}
                </View>
              )}
            </Pressable>
          ) : (
            <View style={[albumStyles.placeholder, { width: '100%', height: frameHeight }]}>
              <MaterialCommunityIcons name="image-outline" size={32} color="rgba(255,255,255,0.72)" />
              {unavailableTitle ? <Text style={albumStyles.placeholderText}>{unavailableTitle}</Text> : null}
              {unavailableCopy ? <Text style={albumStyles.placeholderCopy}>{unavailableCopy}</Text> : null}
            </View>
          )}
          {deliveryBadge}
          <Animated.View
            style={[
              styles.mediaMetaOverlay,
              isMyMessage ? styles.mediaMetaOverlayMy : styles.mediaMetaOverlayTheir,
              isMyMessage ? mediaReceiptToneStyle : null,
              isMyMessage ? receiptPulseStyle : null,
            ]}
            pointerEvents="none"
          >
            <Text
              style={[
                styles.mediaMetaText,
                isMyMessage ? styles.mediaMetaTextMy : styles.mediaMetaTextTheir,
              ]}
            >
              {timeLabel}
            </Text>
            {isMyMessage ? (
              <MaterialCommunityIcons
                name={receiptIcon?.name || 'clock-outline'}
                size={receiptIcon?.size || 13}
                color={receiptIcon?.color || '#C6D7D3'}
                style={styles.mediaMetaIcon}
                accessible
                accessibilityLabel={receiptIcon?.label}
              />
            ) : null}
          </Animated.View>
          {item.text ? (
            <View
              style={[
                styles.mediaCaptionCard,
                isMyMessage ? styles.mediaCaptionCardMy : styles.mediaCaptionCardTheir,
              ]}
            >
              <Text
                style={[
                  styles.imageCaption,
                  isMyMessage ? styles.myMessageText : styles.theirMessageText,
                ]}
              >
                {item.text}
              </Text>
            </View>
          ) : null}
            {attachmentFailure ? (
            <View style={deliveryStyles.failureCard}>
              <MaterialCommunityIcons name="alert-circle-outline" size={16} color="#FF9C9C" />
              <Text style={deliveryStyles.failureCopy}>{attachmentFailure.message}</Text>
            </View>
            ) : null}
        </View>
      );
    }

    if (item.type === 'video') {
      const posterUri =
        item.offlinePreviewUri ??
        (item.previewStoragePath ? mediaUrisByPath?.[item.previewStoragePath] : undefined) ??
        item.previewUrl ??
        item.mediaItems?.[0]?.localPreviewUri ??
        (item.mediaItems?.[0]?.previewStoragePath
          ? mediaUrisByPath?.[item.mediaItems[0].previewStoragePath]
          : item.mediaItems?.[0]?.previewSignedUrl);
      return (
        <View style={[styles.videoMessageContainer, styles.mediaSurface, mediaFrameStyle]}>
          {resolvedVideoUri || posterUri ? (
            <VideoPreview
              styles={styles}
              url={resolvedVideoUri ?? ''}
              resolvedUrl={resolvedVideoUri ?? undefined}
              posterUri={posterUri}
              recyclingKey={`${item.id}:${posterUri || resolvedVideoUri || item.storagePath || 'video'}`}
              onError={() => onMediaLoadError?.(item)}
            />
          ) : (
            <Pressable
              style={[styles.messageVideo, styles.videoPreviewPlaceholder]}
              onPressIn={beginMediaPress}
              onLongPress={handleMediaLongPress}
              delayLongPress={450}
              onPress={() => {
                if (consumeHandledLongPress()) return;
                onRetryMedia?.(item);
              }}
              disabled={!item.storagePath}
              accessibilityRole="button"
              accessibilityLabel={mediaFailure ? 'Retry video' : 'Video is loading'}
            >
              <View style={styles.videoPreviewPlaceholderIcon}>
                <MaterialCommunityIcons name="video-outline" size={28} color={Colors.light.background} />
              </View>
              {unavailableTitle ? (
                <Text style={styles.videoPreviewPlaceholderTitle}>{unavailableTitle}</Text>
              ) : null}
              {unavailableCopy ? (
                <Text style={styles.videoPreviewPlaceholderCopy}>{unavailableCopy}</Text>
              ) : null}
            </Pressable>
          )}
          {deliveryBadge}
          {isMyMessage && item.status === 'failed' && attachmentFailure?.retryable !== false ? (
            <Pressable
              style={deliveryStyles.retryHitTarget}
              onPress={(event) => {
                event.stopPropagation();
                onRetryFailedMessage?.(item.id);
              }}
              accessibilityRole="button"
              accessibilityLabel="Retry sending video"
            />
          ) : null}
          <Animated.View
            style={[
              styles.mediaMetaOverlay,
              isMyMessage ? styles.mediaMetaOverlayMy : styles.mediaMetaOverlayTheir,
              isMyMessage ? mediaReceiptToneStyle : null,
              isMyMessage ? receiptPulseStyle : null,
            ]}
            pointerEvents="none"
          >
            <Text
              style={[
                styles.mediaMetaText,
                isMyMessage ? styles.mediaMetaTextMy : styles.mediaMetaTextTheir,
              ]}
            >
              {timeLabel}
            </Text>
            {isMyMessage ? (
              <MaterialCommunityIcons
                name={receiptIcon?.name || 'clock-outline'}
                size={receiptIcon?.size || 13}
                color={receiptIcon?.color || '#C6D7D3'}
                style={styles.mediaMetaIcon}
                accessible
                accessibilityLabel={receiptIcon?.label}
              />
            ) : null}
          </Animated.View>
          {item.text ? (
            <View
              style={[
                styles.mediaCaptionCard,
                isMyMessage ? styles.mediaCaptionCardMy : styles.mediaCaptionCardTheir,
              ]}
            >
              <Text
                style={[
                  styles.imageCaption,
                  isMyMessage ? styles.myMessageText : styles.theirMessageText,
                ]}
              >
                {item.text}
              </Text>
            </View>
          ) : null}
            {attachmentFailure ? (
            <View style={deliveryStyles.failureCard}>
              <MaterialCommunityIcons name="alert-circle-outline" size={16} color="#FF9C9C" />
              <Text style={deliveryStyles.failureCopy}>{attachmentFailure.message}</Text>
            </View>
            ) : null}
        </View>
      );
    }

    return null;
  },
);

MediaMessageContent.displayName = "MediaMessageContent";

export default MediaMessageContent;

const expressionStyles = StyleSheet.create({
  container: {
    position: 'relative',
    alignItems: 'stretch',
  },
  gifSurface: {
    borderRadius: 15,
    overflow: 'hidden',
  },
  transparentSurface: {
    backgroundColor: 'transparent',
    borderWidth: 0,
    shadowOpacity: 0,
    elevation: 0,
    overflow: 'visible',
  },
  placeholder: {
    backgroundColor: 'rgba(16, 44, 46, 0.5)',
    borderRadius: 14,
  },
  metaRow: {
    minHeight: 22,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(5, 22, 24, 0.78)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.28)',
    shadowColor: '#000000',
    shadowOpacity: 0.18,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  overlayMetaRow: {
    position: 'absolute',
    right: 7,
    bottom: 7,
    zIndex: 5,
  },
  transparentMetaRow: {
    marginTop: -3,
    marginHorizontal: 7,
  },
  transparentMetaRowMy: {
    alignSelf: 'flex-end',
    backgroundColor: 'rgba(3, 91, 86, 0.94)',
  },
  transparentMetaRowTheirDark: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(23, 40, 41, 0.94)',
  },
  transparentMetaRowTheirLight: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(255,255,255,0.94)',
    borderColor: 'rgba(9,40,42,0.14)',
  },
  metaText: {
    color: 'rgba(255,255,255,0.92)',
    fontFamily: 'Manrope_600SemiBold',
    fontSize: 10,
    lineHeight: 14,
  },
  metaTextDark: {
    color: '#28413F',
  },
  playBadge: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: 42,
    height: 42,
    marginLeft: -21,
    marginTop: -21,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(5, 22, 24, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.5)',
  },
  attributionBadge: {
    position: 'absolute',
    right: 7,
    top: 7,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 7,
    backgroundColor: 'rgba(5, 22, 24, 0.68)',
  },
  attributionText: {
    color: '#FFFFFF',
    fontFamily: 'Archivo_700Bold',
    fontSize: 8,
    lineHeight: 10,
    letterSpacing: 0.6,
  },
});

const deliveryStyles = StyleSheet.create({
  badge: {
    position: 'absolute',
    top: 10,
    left: 10,
    zIndex: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(8, 24, 25, 0.78)',
  },
  failedBadge: {
    backgroundColor: 'rgba(132, 38, 45, 0.9)',
  },
  retryHitTarget: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 5,
  },
  label: {
    color: '#FFFFFF',
    fontSize: 11,
    fontFamily: 'Manrope_700Bold',
  },
  failureCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    paddingHorizontal: 11,
    paddingVertical: 10,
    backgroundColor: 'rgba(92, 25, 32, 0.92)',
  },
  failureCopy: {
    flex: 1,
    color: '#FFE8E8',
    fontSize: 11,
    lineHeight: 16,
    fontFamily: 'Manrope_600SemiBold',
  },
});

const albumStyles = StyleSheet.create({
  album: { width: '100%', gap: 2, backgroundColor: '#0B2224' },
  row: { flex: 1, flexDirection: 'row', gap: 2 },
  column: { flex: 1, gap: 2 },
  largeTile: { flex: 1.25 },
  tile: { flex: 1, overflow: 'hidden', backgroundColor: '#143235' },
  singleMediaTile: { overflow: 'hidden', backgroundColor: '#143235' },
  tilePressed: { opacity: 0.88 },
  placeholder: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: '#143235' },
  placeholderText: { color: 'rgba(255,255,255,0.72)', fontSize: 12, fontFamily: 'Manrope_700Bold' },
  placeholderCopy: { color: 'rgba(255,255,255,0.62)', fontSize: 11, fontFamily: 'Manrope_600SemiBold', textAlign: 'center', paddingHorizontal: 12 },
  moreOverlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(3,17,19,0.62)' },
  moreText: { color: '#FFFFFF', fontSize: 28, fontFamily: 'Manrope_800ExtraBold' },
  videoBadge: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: 38,
    height: 38,
    marginLeft: -19,
    marginTop: -19,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(3,17,19,0.68)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.62)',
  },
  itemStateBadge: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    maxWidth: '82%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(8,24,25,0.82)',
  },
  itemStateText: { color: '#FFFFFF', fontSize: 10, fontFamily: 'Manrope_700Bold' },
});
