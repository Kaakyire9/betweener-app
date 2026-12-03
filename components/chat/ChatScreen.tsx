import MomentViewer from "@/components/MomentViewer";
import { ConnectCallEntry } from '@/features/connect/components/ConnectCallEntry';
import { ChatBackground } from '@/components/chat/ChatBackground';
import ChatComposer from "@/components/chat/ChatComposer";
import ChatExpressionTray from '@/components/chat/ChatExpressionTray';
import ChatMediaSafetyNotice from '@/components/chat/ChatMediaSafetyNotice';
import ChatRecoveredMediaRejection from '@/components/chat/ChatRecoveredMediaRejection';
import { RecoveredChatThread } from '@/components/chat/RecoveredChatProjection';
import { ChatMessageList } from "@/components/chat/ChatMessageList";
import { ChatThreadView } from "@/components/chat/ChatThreadView";
import { createChatScreenStyles } from '@/components/chat/styles/chat-screen.styles';
import { MessageRow } from "@/components/chat/MessageRow";
import { MessageRowItem } from '@/components/chat/MessageRowItem';
import { ChatDocumentViewer } from '@/components/chat/media/ChatDocumentViewer';
import { ChatImmersiveVideoViewer } from '@/components/chat/media/ChatImmersiveVideoViewer';
import { ChatImageViewer } from '@/components/chat/media/ChatImageViewer';
import { ChatRecoveryStatus } from '@/components/chat/ChatRecoveryStatus';
import { SecureViewOnceSeal } from '@/components/chat/view-once/SecureViewOnceSeal';
import { SecureViewOnceViewer } from '@/components/chat/view-once/SecureViewOnceViewer';
import { ChatAlbumCaptionEditor } from '@/components/chat/media/ChatAlbumCaptionEditor';
import { ChatLocationPicker } from '@/components/chat/location/ChatLocationPicker';
import { ChatLocationViewer } from '@/components/chat/location/ChatLocationViewer';
import ChatMessageActionsSheet from "@/components/chat/ChatMessageActionsSheet";
import ChatReactionSummarySheet from "@/components/chat/ChatReactionSummarySheet";
import ChatSafetyModal from "@/components/chat/ChatSafetyModal";
import type { ChatMediaItem, DatePlanResponseKind, MessageType } from "@/components/chat/types";
import { Colors } from "@/constants/theme";
import {
  ATTACHMENT_SHEET_MAX_HEIGHT,
  ATTACHMENT_SHEET_MIN_HEIGHT,
  ATTACHMENT_SHEET_SCREEN_RATIO,
  BLOCKED_AVATAR_SOURCE,
  BLOCKED_BY_ME,
  BLOCKED_BY_THEM,
  CHAT_MEDIA_BUCKET,
  CHAT_MEDIA_FRAME_MAX_WIDTH,
  CHAT_MEDIA_FRAME_WIDTH_RATIO,
  CHAT_PREFS_STORAGE_KEY,
  CHAT_SAFETY_SEEN_KEY,
  CONCIERGE_SERVICE_OPTIONS,
  DEFAULT_VOICE_WAVEFORM,
  FALLBACK_BETWEENER_DATE_PICKS,
  GOOGLE_MAPS_WEB_API_KEY,
  HEADER_HINT_STORAGE_KEY,
  LEGACY_MESSAGE_SELECT_FIELDS,
  LOCAL_CHAT_OPERATION_TIMEOUT_MS,
  MESSAGE_SELECT_FIELDS,
  PAGE_SIZE,
  PICKER_MEDIA_TYPES_ALL,
  REPORT_REASONS,
} from '@/constants/chat';
import { useColorScheme } from "@/hooks/use-color-scheme";
import { useMoments } from "@/hooks/useMoments";
import { useAuth } from "@/lib/auth-context";
import { getApplicationChatSession } from "@/lib/auth/application-chat-owner";
import { capturePrivateMediaOwner, type PrivateMediaOwner } from '@/lib/offline/private-media-cache';
import {
  clearActiveChatThread,
  setActiveChatThread,
} from "@/lib/chat/active-thread";
import { ChatThreadActionsService } from "@/lib/chat/chat-thread-actions-service";
import {
  buildDateInvitePayload,
  buildDateQuickSlots,
  getDatePlaceExperience,
  mergeDateInviteWithPlanRow,
  parseDateInviteMessage,
  type DatePlaceOption,
} from '@/lib/chat/date-plan/chat-date-plan-payload';
import {
  buildLocationMessageText,
  buildMapsLink,
  getStaticMapUrl,
  type PlaceResult,
  type PlaceSuggestion,
} from '@/lib/chat/location/chat-location-payload';
import {
  CHAT_ATTACHMENT_LIMITS,
  CHAT_DOCUMENT_PICKER_MIME_TYPES,
  validateChatAttachment,
} from "@/lib/chat/attachment-policy";
import {
  createChatAttachmentId,
} from "@/lib/chat/attachment-lifecycle";
import {
  createPreparingMediaMessage,
  createQueuedMediaMessage,
  createQueuedMediaOutboxRow,
  createQueuedViewOnceOutboxRow,
} from "@/lib/chat/attachments/chat-attachment-queue";
import {
  createChatAttachmentPreview,
  removeChatAttachmentPreview,
} from "@/lib/chat/attachments/chat-attachment-preview";
import {
  CHAT_MEDIA_OUTCOME_UNRESOLVED,
  getChatAttachmentFailurePresentation,
  isChatMediaModerationRejection,
} from '@/lib/chat/attachments/chat-attachment-error';
import {
  subscribeChatMediaRejectionNotices,
  type ChatMediaRejectionNotice,
} from '@/lib/chat/moderation/chat-media-rejection-notice';
import { getChatGuardFailurePresentation } from '@/lib/chat/moderation/chat-guard-error-presentation';
import {
  getAttachmentUploadErrorMessage,
  isRetryableUploadError,
} from "@/lib/chat/attachments/upload-error-policy";
import {
  createViewOnceOptimisticMessage,
  getViewOnceUploadErrorMessage,
} from "@/lib/chat/attachments/view-once-attachment";
import { prepareDurableViewOnceAttachment } from "@/lib/chat/attachments/view-once-send-service";
import {
  SECURE_VIEW_ONCE_POLICY_MESSAGE,
  SECURE_VIEW_ONCE_POLICY_TITLE,
  SECURE_VIEW_ONCE_POLICY_VERSION,
} from '@/lib/chat/view-once/secure-view-once-policy';
import { prepareChatVideo } from "@/lib/chat/video-preparation";
import {
  getMessageMediaItems,
  getStableChatAlbumFrame,
  getStableChatImageFrame,
} from "@/lib/chat/media-album";
import { mapChatAlbumItemsBounded } from '@/lib/chat/album/chat-media-album';
import { selectChatImageGalleryItem } from '@/lib/chat/media/chat-image-gallery';
import { getChatMessageVisualMediaPaths } from '@/lib/chat/media/chat-media-paths';
import { normalizeChatLink } from '@/lib/chat/links/chat-link-policy';
import {
  insertChatEmoji,
  type TextSelection,
} from '@/lib/chat/expressions/chat-expression-catalog';
import {
  buildChatProviderMediaReference,
  type ChatProviderExpressionSelection,
} from '@/lib/chat/expressions/chat-gif-provider';
import {
  getChatExpressionFrame,
} from '@/lib/chat/expressions/chat-expression-presentation';
import {
  prepareChatImageForSend,
  type ChatImageSendQuality,
} from '@/lib/chat/media/chat-image-preparation';
import {
  classifyChatReceiptError,
  isCanonicalReceiptMessageId,
  isVisibleReadReceiptCandidate,
  selectWithCanonicalReceipts,
} from "@/lib/chat/delivery-receipts";
import { ChatVisibleReadRetryQueue } from '@/lib/chat/read-state/chat-visible-read-retry';
import { captureReadPreferenceBeforeDwell, persistQualifiedReadObservation } from '@/lib/chat/read-state/persist-qualified-read-observation';
import { wakePrivateSeenReplay } from '@/lib/chat/read-state/private-seen-replay';
import { wakePublicReadReplay } from '@/lib/chat/read-state/public-read-replay';
import {
  getCanonicalOutgoingReceiptStatus,
  getCanonicalReceipt,
} from "@/lib/chat/canonical-receipts";
import { useChatMessages } from "@/lib/chat/hooks/use-chat-messages";
import { useChatThreadBrowseUi } from "@/lib/chat/hooks/use-chat-thread-browse-ui";
import { useChatThreadMessageUi } from "@/lib/chat/hooks/use-chat-thread-message-ui";
import { useChatThreadScreenUi } from "@/lib/chat/hooks/use-chat-thread-screen-ui";
import { useChatThreadStateSync } from "@/lib/chat/hooks/use-chat-thread-state-sync";
import { useChatThreadLocalState } from "@/lib/chat/hooks/use-chat-thread-local-state";
import { useChatThreadController } from "@/lib/chat/hooks/use-chat-thread-controller";
import { useChatRecoveryAdmission } from '@/lib/chat/hooks/use-chat-recovery-admission';
import { recomputeFlashListViewability } from './flash-list-viewability';
import { useChatOfflineReadAdmission } from '@/lib/chat/hooks/use-chat-offline-read-admission';
import {
  captureChatOfflinePrivateMediaReadOwner,
  isChatOfflineReadLeaseSessionCurrent,
  type ChatOfflineReadLease,
} from '@/lib/chat/offline/chat-offline-read-admission';
import { captureOrdinaryChatRealtimeScope } from '@/lib/chat/sync/chat-realtime-admission';
import { getChatGenerationAdmission, getRecoveredChatGeneration } from '@/lib/chat/sync/chat-generation-admission';
import { useChatMediaAccess } from "@/lib/chat/hooks/use-chat-media-access";
import { useChatAlbumActions } from '@/lib/chat/hooks/use-chat-album-actions';
import { ChatRepository } from "@/lib/chat/local/chat-db";
import { ChatComposerDraftRepository } from '@/lib/chat/local/chat-composer-draft-repository';
import {
  beginMediaPreparation, beginMediaReservationInsertion, isMediaPreparationActive,
  isMediaReservationEnabled, isMediaReservationInserting,
  type ChatMediaReservationScope,
} from '@/lib/chat/local/chat-media-reservation';
import { ChatThreadRemoteService } from "@/lib/chat/chat-thread-remote-service";
import { mergeViewOnceStatus } from '@/lib/chat/view-once-status';
import {
  addPinnedMessageId,
  applyDeleteMessageForEveryone,
  applyLocalReactionToggle,
  applyOptimisticMessageEdit,
  reconcileEditedMessage,
  removePinnedMessageId,
  restoreMessageReactions,
} from "@/lib/chat/message-actions";
import {
  appendMessage,
  mergeMessageWithMonotonicReceipt,
  transitionMessageLifecycleRecord,
} from "@/lib/chat/message-state";
import {
  dedupeChatThreadMessages,
  getChatMessageRevisionKey,
  getOptimisticChatClientId,
  mergeCanonicalChatProjections,
  preserveUnchangedMessageReferences,
} from "@/lib/chat/message-list-reconciliation";
import { reconcileFetchedThreadRows } from "@/lib/chat/loading/thread-fetch-reconciler";
import { mergeIncrementalThreadMessages } from "@/lib/chat/loading/thread-message-state-merge";
import {
  mergeFetchedMessagesWithLocalPending,
  mergeOfflineMediaIntoMessage,
} from '@/lib/chat/loading/chat-thread-local-merge';
import {
  isTextOutboxMessage,
  CHAT_READ_RECEIPT_DELAY_MS,
  createDatePlanDraftFromInvite,
  type DatePlannerMode,
  resolveDatePlanResponseKind,
} from "@/lib/chat/thread-behavior";
import { ChatOutboxService } from "@/lib/chat/outbox/chat-outbox-service";
import { CHAT_GUARDED_RECONCILE_ONLY } from '@/lib/chat/outbox/chat-guarded-status';
import { beginChatGenerationProbe, beginChatOutboxDispatch, type ChatOutboxDispatch } from '@/lib/chat/outbox/chat-outbox-dispatch';
import {
  buildVoiceOutboxRow,
  enqueueLocalTextMessage,
} from '@/lib/chat/outbox/chat-outbox-drafts';
import {
  chronologicalIndexToListIndex,
  getChronologicalListDistanceToBottom,
} from '@/lib/chat/message-list-order';
import { resolveChatVoiceRecordingMetadata } from "@/lib/chat/attachments/chat-voice-recording";
import { processThreadRealtimeMessage } from "@/lib/chat/realtime/thread-realtime-message-processor";
import {
  createTextRetryPlan,
  shouldShowAttachmentRetryFailure,
} from "@/lib/chat/retry/chat-retry-service";
import { createOptimisticTextMessage } from "@/lib/chat/messages/chat-message-service";
import { withLocalOperationTimeout } from "@/lib/chat/local/local-operation-timeout";
import { withAlpha } from "@/lib/chat/ui/color-utils";
import { getDateBadgeMeta, getDateBadgePalette } from '@/lib/chat/ui/date-badge-presentation';
import {
  prepareChatDocumentPreview,
  type PreparedChatDocumentPreview,
} from '@/lib/chat/media/chat-document-preview';
import {
  formatFileSize,
  formatDateInviteWhen,
  formatIntentExpiresIn,
  formatIntentTypeLabel,
  getFileTypeLabel,
} from "@/lib/chat/ui/message-formatters";
import {
  buildStickerPayload,
  type ChatStickerDefinition,
} from "@/lib/chat-stickers";
import {
  THREAD_ACTIVITY_LEASE_MS,
  isPeerThreadActivityLeaseFresh,
} from "@/lib/chat/thread-activity";
import {
  startThreadPresenceSession,
  subscribeThreadAncillaryRealtime,
  subscribeThreadMessageRealtime,
} from "@/lib/chat/sync/chat-realtime-service";
import { flushThreadOutboxAndRefresh, startThreadSyncCoordinator } from "@/lib/chat/sync/chat-thread-sync-coordinator";
import { fetchRemoteSystemMessages, fetchRemoteThreadMessages } from "@/lib/chat/sync/chat-sync-service";
import { resolveChatImageViewerUri } from "@/lib/chat/media-uri";
import type { ChatMediaAccessFailure } from "@/lib/chat/media/chat-media-access";
import { mapCanonicalChatMessage } from "@/lib/chat/sync/chat-canonical-message";
import { compareChatHistoryItems, getChatHistoryCursor, isChatCanonicalId, type ChatHistoryCursor } from "@/lib/chat/sync/chat-history-cursor";
import {
  hasOrderedChatMutationFeed, recordPrivateChatSeen, subscribeChatMutationProjection, wakeOwnerChatMutationSync,
} from "@/lib/chat/sync/chat-owner-mutation-sync";
import { ENCRYPTED_MEDIA_OVERHEAD_BYTES, encryptMediaBytes, getOrCreateDeviceKeypair } from "@/lib/e2ee";
import { decideIntentRequestOfflineSafe } from "@/lib/intents/offline-actions";
import { computeConversationSignalLabel, computeFirstReplyHours, computeInterestOverlapRatio } from "@/lib/match/match-score";
import { isLikelyNetworkError } from "@/lib/network";
import {
  formatChatLastSeen,
  getAuthoritativePresenceDisplay,
  getChatThreadPresenceKind,
  resolveLatestPeerActivityAt,
} from "@/lib/presence";
import { fetchViewedMomentIds } from "@/lib/moments-views";
import {
  cacheOfflineImage,
  getOfflineImageUri,
  peekOfflineImageUri,
  rememberOfflineImageUri,
  removeOfflineImage,
} from "@/lib/offline/image-store";
import {
  cacheOfflineAttachment,
  findOfflineAttachment,
} from "@/lib/offline/attachment-file-store";
import {
  buildChatPeerStoreKey,
  buildChatThreadStoreKey,
  migrateLegacyChatThreadSnapshot,
  peekOfflineSnapshot,
  readOfflineSnapshot,
  removeStagedOfflineChatUpload,
  stageEncryptedOfflineChatUpload,
  subscribeOfflineSnapshot,
  stageOfflineChatUpload,
  writeOfflineSnapshot,
} from "@/lib/offline/chat-store";
import {
  enqueueChatReactionSyncMutation,
  subscribeToOfflineMutationEvents,
} from "@/lib/offline/mutation-queue";
import {
  cacheOfflineVideo,
  getOfflineVideoUri,
  peekOfflineVideoUri,
  rememberOfflineVideoUri,
  removeOfflineVideo,
} from "@/lib/offline/video-store";
import { showOpenSettingsPrompt } from "@/lib/permission-prompts";
import { getMediaModerationCapabilities } from '@/lib/safety/media-moderation-capabilities';
import { getSafeRemoteImageUri, getUserFacingDisplayName, hasLeftBetweener } from "@/lib/profile/display-name";
import { useResponsiveMetrics } from "@/lib/responsive";
import { supabase } from "@/lib/supabase";
import type { Database } from "@/supabase/types/database";
import { fetchUserPresence } from "@/lib/user-presence";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { addEventListener as addNetInfoListener, fetch as fetchNetInfo } from "@react-native-community/netinfo";
import DateTimePicker, { type DateTimePickerChangeEvent } from "@react-native-community/datetimepicker";
import * as Calendar from "expo-calendar";
import {
  AudioPlayer,
  createAudioPlayer,
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
} from "expo-audio";
import type { AudioRecorder } from "expo-audio";
import { BlurView } from "expo-blur";
import * as Clipboard from "expo-clipboard";
import * as DocumentPicker from "expo-document-picker";
import { Image as ExpoImage } from "expo-image";
import * as FileSystem from "expo-file-system/legacy";
import * as Haptics from 'expo-haptics';
import * as WebBrowser from "expo-web-browser";
import * as ImagePicker from "expo-image-picker";
import { LinearGradient } from "expo-linear-gradient";
import * as Location from "expo-location";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import type { FlashListRef } from "@shopify/flash-list";
import type { ComponentProps } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
    ActivityIndicator,
    Alert,
    AppState,
    Animated,
    Easing,
    Image,
    Keyboard,
    KeyboardAvoidingView,
    Modal,
    Platform,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    TextInput,
    TouchableOpacity,
    View,
} from "react-native";
import { State } from "react-native-gesture-handler";
import { scheduleIdleTask } from "@/lib/scheduling/idle-task";
import {
  chatMessageToLocalRow,
  deserializeCachedMessages,
  localRowToChatMessage,
  serializeCachedMessages,
  type CachedMessageType,
  type MessageDatabaseRow,
} from '@/lib/chat/message-mappers';
import MapView, { type Region } from "react-native-maps";
import { useSafeAreaInsets } from "react-native-safe-area-context";

const resolvePreparedMediaDimension = (
  prepared: unknown,
  dimension: 'width' | 'height',
  fallback: number | null | undefined,
) => {
  if (!prepared || typeof prepared !== 'object') return fallback ?? null;
  const value = (prepared as Record<string, unknown>)[dimension];
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : fallback ?? null;
};

// Message type definition
type BetweenerVenueRow = Database["public"]["Tables"]["betweener_venues"]["Row"];
type DatePlanRow = Database["public"]["Tables"]["date_plans"]["Row"];


type MediaUploadStatus = {
  id: number;
  title: string;
  subtitle: string;
  icon: ComponentProps<typeof MaterialCommunityIcons>['name'];
};

type PreparingMediaBubble = {
  message: MessageType;
  attachmentIds: string[];
  mediaGroupId: string | null;
};

const isGuardedPendingMessage = (message: MessageType) =>
  message.id.startsWith('temp-') && !message.isViewOnce && isTextOutboxMessage(message);

const getReportEvidencePreview = (message?: MessageType | null) => {
  if (!message) return null;
  if (message.deletedForAll) return 'Deleted message';
  if (message.isViewOnce) return 'View-once message';
  if (message.type === 'text') return message.text || 'Text message';
  if (message.type === 'image') return 'Image message';
  if (message.type === 'video') return 'Video message';
  if (message.type === 'voice') return 'Voice message';
  if (message.type === 'document') return message.document?.name ? `Document: ${message.document.name}` : 'Document message';
  if (message.type === 'location') return message.location?.label ? `Location: ${message.location.label}` : 'Location message';
  if (message.type === 'date_plan') return message.dateInvite?.placeName ? `Date plan: ${message.dateInvite.placeName}` : 'Date plan message';
  if (message.type === 'mood_sticker') return message.sticker?.name ? `Sticker: ${message.sticker.name}` : 'Sticker message';
  return 'Message evidence';
};

type SystemMessageRow = {
  id: string;
  user_id: string;
  peer_user_id: string;
  text: string;
  created_at: string;
  event_type?: string | null;
  intent_request_id?: string | null;
  metadata?: any;
};

type IntentRequestSummary = {
  id: string;
  actor_id: string;
  recipient_id: string;
  type: 'connect' | 'date_request' | 'like_with_note' | 'circle_intro';
  message?: string | null;
  expires_at: string;
  status: 'pending' | 'accepted' | 'passed' | 'expired' | 'cancelled' | 'matched';
};

type ReactionRow = {
  id?: string;
  message_id: string;
  user_id: string;
  emoji: string;
  created_at?: string | null;
};

const EMPTY_THREAD_MESSAGES: MessageType[] = [];

type MessageRenderMeta = {
  isMyMessage: boolean;
  showAvatar: boolean;
  showAvatarSpacer: boolean;
  isGroupedWithPrev: boolean;
  isGroupedWithNext: boolean;
  showDateSeparator: boolean;
  timeLabel: string;
  imageSize?: { width: number; height: number };
  cachedImageUrl?: string;
  cachedVideoUrl?: string;
  mediaUrisByPath?: Readonly<Record<string, string>>;
  mediaFailure?: ChatMediaAccessFailure;
  viewOnceViewedByMe: boolean;
  viewOnceViewedByPeer: boolean;
  isActionPinned: boolean;
};

const confirmSecureViewOncePolicy = () => new Promise<boolean>((resolve) => {
  let settled = false;
  const finish = (accepted: boolean) => {
    if (settled) return;
    settled = true;
    resolve(accepted);
  };
  Alert.alert(
    SECURE_VIEW_ONCE_POLICY_TITLE,
    SECURE_VIEW_ONCE_POLICY_MESSAGE,
    [
      { text: 'Cancel', style: 'cancel', onPress: () => finish(false) },
      { text: 'I understand', onPress: () => finish(true) },
    ],
    { cancelable: true, onDismiss: () => finish(false) },
  );
});



// SQLite owns local outgoing state. Older snapshots can contain provisional
// bubbles or an interrupted enqueue from before the atomic write existed.
const canonicalThreadSnapshot = <T extends Pick<MessageType, 'id' | 'status'>,>(messages: T[]) =>
  messages.filter((message) => typeof message.id === 'string' && !message.id.startsWith('temp-') &&
    message.status !== 'queued' && message.status !== 'sending' && message.status !== 'failed');

export default function ChatScreen() {
  const { user } = useAuth();
  const admission = useChatRecoveryAdmission(user?.id);
  const offlineRead = useChatOfflineReadAdmission(user?.id, admission);
  const localReadLease = offlineRead.lease?.phase === 'NORMAL' ? offlineRead.lease : null;
  if (user && !admission.permitted) {
    if (localReadLease) return <ConversationScreen localReadLease={localReadLease} />;
    return <ChatRecoveryStatus phase={admission.phase} onBack={() => router.back()} />;
  }
  return <ConversationScreen key={user?.id ?? 'signed-out'} localReadLease={null} />;
}

function ConversationScreen({ localReadLease }: { localReadLease: ChatOfflineReadLease | null }) {
  const insets = useSafeAreaInsets();
  const { user: signedInUser, profile: signedInProfile } = useAuth();
  const admission = useChatRecoveryAdmission(signedInUser?.id);
  const hasLocalReadContinuity = Boolean(
    localReadLease?.phase === 'NORMAL' && isChatOfflineReadLeaseSessionCurrent(localReadLease)
  );
  const usesLegacyChatProjection = (admission.permitted && admission.phase === 'NORMAL') || hasLocalReadContinuity;
  // Keep the production Chat projection mounted for a verified owner-bound
  // local lease. Transport and server mutations remain separately admitted.
  const user = usesLegacyChatProjection ? signedInUser : null;
  const profile = usesLegacyChatProjection ? signedInProfile : null;
  const colorScheme = useColorScheme();
  const theme = Colors[colorScheme ?? 'light'];
  const isDark = (colorScheme ?? 'light') === 'dark';
  const responsive = useResponsiveMetrics();
  const attachmentSheetHeight = useMemo(() => {
    const safeVerticalSpace = Math.max(0, responsive.height - insets.top - 140);
    const preferredHeight = Math.round(safeVerticalSpace * ATTACHMENT_SHEET_SCREEN_RATIO);
    return Math.max(
      ATTACHMENT_SHEET_MIN_HEIGHT,
      Math.min(ATTACHMENT_SHEET_MAX_HEIGHT, preferredHeight)
    );
  }, [insets.top, responsive.height]);
  const styles = useMemo(
    () => createChatScreenStyles(theme, isDark, responsive, attachmentSheetHeight, insets.bottom),
    [attachmentSheetHeight, insets.bottom, isDark, responsive, theme]
  );
  const params = useLocalSearchParams();
  const hasPlacesKey = Boolean(GOOGLE_MAPS_WEB_API_KEY);
  const isChatInstanceMountedRef = useRef(true);
  // Get conversation data from params
  const routeId = params.id as string;
  const routePeerUserId = typeof params.peerUserId === 'string' ? String(params.peerUserId) : '';
  const routePeerProfileId = typeof params.peerProfileId === 'string' ? String(params.peerProfileId) : '';
  const routeRequiresProfileResolution = !routePeerUserId;
  const [peerUserId, setPeerUserId] = useState<string>(routePeerUserId || (routeRequiresProfileResolution ? '' : routeId));
  const [peerProfileId, setPeerProfileId] = useState<string | null>(routePeerProfileId || null);
  const [peerResolved, setPeerResolved] = useState(Boolean(routePeerUserId) || !routeRequiresProfileResolution);
  const userName = params.userName as string;
  const userAvatar = getSafeRemoteImageUri(typeof params.userAvatar === 'string' ? params.userAvatar : null);
  const currentUserAvatar = getSafeRemoteImageUri(profile?.avatar_url ?? null);
  const prefillParam = typeof (params as any)?.prefill === 'string' ? String((params as any).prefill) : '';
  const lastSeenParam = params.lastSeen;
  const initialLastSeen =
    typeof lastSeenParam === 'string' ? new Date(lastSeenParam) : null;
  const initialOnline =
    params.isOnline === 'true' &&
    getAuthoritativePresenceDisplay(
      true,
      initialLastSeen && Number.isFinite(initialLastSeen.getTime()) ? initialLastSeen.toISOString() : null,
    ).online;

  const { momentUsers } = useMoments({
    currentUserId: user?.id,
    currentUserProfile: profile
      ? { full_name: profile.full_name, avatar_url: profile.avatar_url }
      : null,
  });

  // Resolve peer ids: many entry points pass profile.id, but chat tables use auth.users ids.
  // Keep both in state so we can query messages by user id and still open profile-view by profile id.
  useEffect(() => {
    isChatInstanceMountedRef.current = true;
    return () => {
      isChatInstanceMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setPeerUserId(routePeerUserId || (routeRequiresProfileResolution ? '' : routeId));
    setPeerProfileId(routePeerProfileId || null);
    setPeerResolved(Boolean(routePeerUserId) || !routeRequiresProfileResolution);
  }, [routeId, routePeerProfileId, routePeerUserId, routeRequiresProfileResolution]);

  useEffect(() => {
    if (!user?.id) return;
    if (routePeerUserId) return;
    if (!routeId) return;
    let cancelled = false;
    const t = routeRequiresProfileResolution ? null : setTimeout(() => {
      // If we couldn't resolve (profile row missing or slow network), assume routeId is an auth user id.
      if (!cancelled) {
        setPeerResolved(true);
      }
    }, 900);
    (async () => {
      try {
        if (user?.id) {
          const localThread =
            (await ChatRepository.getThreadById(user.id, routeId)) ??
            (await ChatRepository.getThreadByPeerProfileId(user.id, routeId));

          if (!cancelled && localThread?.peer_user_id) {
            setPeerProfileId(localThread.peer_profile_id ?? (routePeerProfileId || null));
            setPeerUserId(localThread.peer_user_id);
            setPeerResolved(true);
            if (t) clearTimeout(t);
            return;
          }
        }

        // 1) routeId is a profile id
        const byProfile = await supabase
          .from('profiles')
          .select('id,user_id')
          .eq('id', routeId)
          .maybeSingle();
        if (!cancelled && byProfile.data?.user_id) {
          setPeerProfileId(String((byProfile.data as any).id));
          setPeerUserId(String((byProfile.data as any).user_id));
          setPeerResolved(true);
          if (t) clearTimeout(t);
          return;
        }

        // 2) routeId is an auth user id
        const byUser = await supabase
          .from('profiles')
          .select('id,user_id')
          .eq('user_id', routeId)
          .maybeSingle();
        if (!cancelled && byUser.data?.user_id) {
          setPeerProfileId(String((byUser.data as any).id));
          setPeerUserId(String((byUser.data as any).user_id));
          setPeerResolved(true);
          if (t) clearTimeout(t);
        }
      } catch (_e) {
        // best-effort; fall back to routeId
      }
    })();
    return () => {
      cancelled = true;
      if (t) clearTimeout(t);
    };
  }, [routeId, routePeerProfileId, routePeerUserId, routeRequiresProfileResolution, user?.id]);

  // For historical readability, most of this screen uses `conversationId` for the peer auth user id.
  const conversationId = user?.id ? peerUserId : '';
  const chatPrefsPeerUserId = peerResolved && conversationId ? conversationId : null;
  const resolvedPeerAuthUserId = chatPrefsPeerUserId;
  const activePeerMessageUserId = routeRequiresProfileResolution ? resolvedPeerAuthUserId : conversationId;
  const { rows: localObservedMessageRows, hasLoadedLocal: hasLoadedLocalThreadRows } = useChatMessages({
    ownerUserId: user?.id ?? null,
    threadId: activePeerMessageUserId ?? null,
    limit: PAGE_SIZE,
  });

  const momentUsersWithContent = useMemo(
    () => momentUsers.filter((entry) => entry.moments.length > 0),
    [momentUsers]
  );
  const [viewedMomentIds, setViewedMomentIds] = useState<Set<string>>(new Set());
  const [viewedMomentIdsReady, setViewedMomentIdsReady] = useState(false);

  const peerHasMoment = useMemo(() => {
    if (!conversationId) return false;
    const peer = momentUsers.find((entry) => entry.userId === conversationId);
    return (peer?.moments.length ?? 0) > 0;
  }, [conversationId, momentUsers]);
  const peerHasUnseenMoment = useMemo(() => {
    if (!conversationId || !viewedMomentIdsReady) return false;
    const peer = momentUsers.find((entry) => entry.userId === conversationId);
    if (!peer || peer.isOwn || peer.moments.length === 0) return false;
    return peer.moments.some((moment) => !viewedMomentIds.has(String(moment.id)));
  }, [conversationId, momentUsers, viewedMomentIds, viewedMomentIdsReady]);

  const [messages, setMessages] = useState<MessageType[]>([]);
  const [messagesLoaded, setMessagesLoaded] = useState(false);
  const attachmentFailureAlertsReadyRef = useRef(false);
  const announcedAttachmentFailuresRef = useRef<Set<string>>(new Set());
  const [threadBootstrapSettled, setThreadBootstrapSettled] = useState(false);
  const [remoteMessagesChecked, setRemoteMessagesChecked] = useState(false);
  const [chatSafetyVisible, setChatSafetyVisible] = useState(false);
  const [networkReady, setNetworkReady] = useState(true);
  const [albumCaptionEditorMessage, setAlbumCaptionEditorMessage] = useState<MessageType | null>(null);
  const [albumCaptionSaving, setAlbumCaptionSaving] = useState(false);

  useEffect(() => {
    if (!messagesLoaded || !user?.id) return;
    const failedAttachments = messages.filter((message) =>
      message.senderId === user.id &&
      message.status === 'failed' &&
      (message.type === 'image' || message.type === 'video') &&
      message.sendErrorCode !== CHAT_MEDIA_OUTCOME_UNRESOLVED &&
      !isChatMediaModerationRejection(message.sendErrorCode),
    );
    if (!attachmentFailureAlertsReadyRef.current) {
      failedAttachments.forEach((message) => announcedAttachmentFailuresRef.current.add(message.id));
      attachmentFailureAlertsReadyRef.current = true;
      return;
    }
    const newlyFailed = failedAttachments.filter(
      (message) => !announcedAttachmentFailuresRef.current.has(message.id),
    );
    if (newlyFailed.length === 0) return;
    newlyFailed.forEach((message) => announcedAttachmentFailuresRef.current.add(message.id));
    const failure = getChatAttachmentFailurePresentation(
      newlyFailed[newlyFailed.length - 1]?.sendErrorCode,
    );
    Alert.alert(failure.title, failure.message);
  }, [messages, messagesLoaded, user?.id]);
  const mediaSessionOwner = getApplicationChatSession().owner;
  const mediaSession = useSyncExternalStore(mediaSessionOwner.subscribe, mediaSessionOwner.snapshot, () => null);
  const isCurrentLocalProjection = useCallback(() => (
    admission.permitted && admission.phase === 'NORMAL' && getChatGenerationAdmission(signedInUser?.id) === admission
  ) || Boolean(localReadLease && isChatOfflineReadLeaseSessionCurrent(localReadLease)), [
    admission,
    localReadLease,
    signedInUser?.id,
  ]);
  const mediaOwner = useMemo(() => {
    const owner = user?.id && mediaSession?.userId === user.id ? capturePrivateMediaOwner(user.id) : null;
    const scopedOwner = owner ?? (
      user?.id && localReadLease?.ownerUserId === user.id
        ? captureChatOfflinePrivateMediaReadOwner(localReadLease)
        : null
    );
    if (!scopedOwner) return null;
    return {
      ...scopedOwner,
      isCurrent: () => scopedOwner.isCurrent() && isCurrentLocalProjection(),
    };
  }, [isCurrentLocalProjection, localReadLease, mediaSession, user?.id]);
  const signChatMediaUrl = useCallback(async (storagePath: string) => {
    if (!mediaOwner?.isCurrent()) return null;
    const dispatch = beginChatOutboxDispatch(mediaOwner.userId);
    if (!dispatch) return null;
    const { data, error } = await dispatch.client.storage
      .from(CHAT_MEDIA_BUCKET)
      .createSignedUrl(storagePath, 3600);
    if (!mediaOwner.isCurrent()) return null;
    if (error) throw error;
    return data?.signedUrl ?? null;
  }, [mediaOwner]);
  const findOfflineChatMediaUri = useCallback(async (storagePath: string) => {
    if (!mediaOwner?.isCurrent()) return null;
    const imageUri = await getOfflineImageUri(storagePath, mediaOwner);
    if (!mediaOwner.isCurrent()) return null;
    if (imageUri) return imageUri;
    return getOfflineVideoUri(storagePath, mediaOwner);
  }, [mediaOwner]);
  const peekOfflineChatMediaUri = useCallback((storagePath: string) => (
    mediaOwner?.isCurrent()
      ? peekOfflineImageUri(mediaOwner.userId, storagePath, mediaOwner)
        ?? peekOfflineVideoUri(mediaOwner.userId, storagePath, mediaOwner)
      : null
  ), [mediaOwner]);
  const {
    urisByPath: chatMediaUrisByPath,
    failuresByPath: chatMediaFailures,
    reportLoadError: reportChatMediaLoadError,
    retry: retryChatMediaPath,
    resolvePath: resolveChatMediaPath,
  } = useChatMediaAccess({
    owner: mediaOwner,
    messages,
    online: networkReady,
    signUrl: signChatMediaUrl,
    findLocalUri: findOfflineChatMediaUri,
    peekLocalUri: peekOfflineChatMediaUri,
  });
  const [peerOnline, setPeerOnline] = useState(initialOnline);
  const [peerThreadActive, setPeerThreadActive] = useState(false);
  const peerThreadActiveRef = useRef(false);
  const networkReadyRef = useRef(true);
  // Public-read provenance treats unknown reachability as unverified.
  const readConnectivityVerifiedRef = useRef(false);
  const refreshOutgoingReceiptStatesRef = useRef<() => void>(() => {});
  const [peerLastSeen, setPeerLastSeen] = useState<Date | null>(initialLastSeen);
  const peerLastSeenRef = useRef<Date | null>(initialLastSeen);
  const [resolvedPeerProfile, setPeerProfile] = useState<{
    id: string;
    user_id: string;
    verification_level?: number | null;
    full_name?: string | null;
    avatar_url?: string | null;
    city?: string | null;
    region?: string | null;
    location?: string | null;
    online?: boolean | null;
    last_active?: string | null;
    account_state?: string | null;
    deleted_at?: string | null;
  } | null>(null);
  const peerProfile = user ? resolvedPeerProfile : null;
  useEffect(() => {
    if (!peerProfile?.id) return;
    setPeerProfileId((prev) => (prev === peerProfile.id ? prev : peerProfile.id));
  }, [peerProfile?.id]);
  const [peerInterests, setPeerInterests] = useState<string[]>([]);
  const [myInterests, setMyInterests] = useState<string[]>([]);
  const [matchAccepted, setMatchAccepted] = useState(false);
  const [conversationSignal, setConversationSignal] = useState<string | null>(null);
  const [pendingIntentRequest, setPendingIntentRequest] = useState<IntentRequestSummary | null>(null);
  const [_pendingIntentLoading, setPendingIntentLoading] = useState(false);
  const [betweenerVenues, setBetweenerVenues] = useState<DatePlaceOption[]>([]);
  const [_datePlanStateById, setDatePlanStateById] = useState<Record<string, DatePlanRow>>({});
  const [datePlannerVisible, setDatePlannerVisible] = useState(false);
  const [datePlannerMode, setDatePlannerMode] = useState<DatePlannerMode>('new');
  const [datePlannerParentPlanId, setDatePlannerParentPlanId] = useState<string | null>(null);
  const [datePlannerBaselineInvite, setDatePlannerBaselineInvite] = useState<NonNullable<MessageType['dateInvite']> | null>(null);
  const [datePlannerTab, setDatePlannerTab] = useState<'picks' | 'nearby' | 'search' | 'preferred'>('picks');
  const [datePlannerDate, setDatePlannerDate] = useState(() => {
    const base = new Date();
    base.setDate(base.getDate() + 1);
    base.setHours(19, 0, 0, 0);
    return base;
  });
  const [datePickerMode, setDatePickerMode] = useState<'date' | 'time' | null>(null);
  const [dateNote, setDateNote] = useState('');
  const [dateSearchQuery, setDateSearchQuery] = useState('');
  const [dateSuggestions, setDateSuggestions] = useState<PlaceSuggestion[]>([]);
  const [dateSelectedPlace, setDateSelectedPlace] = useState<DatePlaceOption | null>(null);
  const [dateSending, setDateSending] = useState(false);
  const [datePlanActionId, setDatePlanActionId] = useState<string | null>(null);
  const [datePlanCalendarActionId, setDatePlanCalendarActionId] = useState<string | null>(null);
  const [dateVenueDetailPlace, setDateVenueDetailPlace] = useState<DatePlaceOption | null>(null);
  const [datePlanConciergeVisible, setDatePlanConciergeVisible] = useState(false);
  const [datePlanConciergePlanId, setDatePlanConciergePlanId] = useState<string | null>(null);
  const [datePlanConciergeSelections, setDatePlanConciergeSelections] = useState<string[]>([]);
  const [datePlanConciergeNote, setDatePlanConciergeNote] = useState('');
  const [dateEligibleMeta, setDateEligibleMeta] = useState<{
    hasAcceptedConnectIntent: boolean;
    hasGuessInterest: boolean;
  }>({
    hasAcceptedConnectIntent: false,
    hasGuessInterest: false,
  });
  const [inputText, setInputTextState] = useState('');
  const inputTextRef = useRef('');
  const inputTextRevisionRef = useRef(0);
  const setInputText = useCallback((value: string | ((previous: string) => string)) => {
    const next = typeof value === 'function' ? value(inputTextRef.current) : value;
    if (next !== inputTextRef.current) inputTextRevisionRef.current += 1;
    inputTextRef.current = next;
    setInputTextState(next);
  }, []);
  const prefillConsumedRef = useRef(false);
  const [isTyping, setIsTyping] = useState(false);
  const chatSafetyThreadKey = conversationId || routeId;
  const chatSafetyStorageKey = useMemo(
    () => (user?.id && chatSafetyThreadKey ? `${CHAT_SAFETY_SEEN_KEY}:${user.id}:${chatSafetyThreadKey}` : null),
    [chatSafetyThreadKey, user?.id],
  );
  const chatThreadCacheKey = useMemo(
    () => (user?.id && conversationId ? buildChatThreadStoreKey(user.id, conversationId) : null),
    [conversationId, user?.id],
  );
  const chatPeerStoreKey = useMemo(
    () => (user?.id && conversationId ? buildChatPeerStoreKey(user.id, conversationId) : null),
    [conversationId, user?.id],
  );
  const chatThreadCacheLoadedKeyRef = useRef<string | null>(null);
  const chatThreadLocalLoadedKeyRef = useRef<string | null>(null);
  const chatThreadLocalAppliedRevisionRef = useRef<string | null>(null);
  const subscribeWarmThreadSnapshot = useCallback(
    (onStoreChange: () => void) =>
      chatThreadCacheKey ? subscribeOfflineSnapshot(chatThreadCacheKey, onStoreChange) : () => {},
    [chatThreadCacheKey],
  );
  const getWarmThreadSnapshot = useCallback(
    () => (chatThreadCacheKey ? peekOfflineSnapshot<CachedMessageType[]>(chatThreadCacheKey) : null),
    [chatThreadCacheKey],
  );
  const warmThreadSnapshot = useSyncExternalStore<CachedMessageType[] | null>(
    subscribeWarmThreadSnapshot,
    getWarmThreadSnapshot,
    () => null,
  );

  useLayoutEffect(() => {
    // When switching threads, allow the safety prompt to re-evaluate (but it will still be deduped via AsyncStorage).
    setMessages([]);
    setHasMore(false);
    setOldestTimestamp(null);
    historyPagingRef.current = null;
    setMessagesLoaded(false);
    setThreadBootstrapSettled(false);
    setRemoteMessagesChecked(false);
    setChatSafetyVisible(false);
    setMediaSafetyNotice(null);
    seededMessageAnimationsRef.current = false;
    animatedMessageIdsRef.current.clear();
  }, [activePeerMessageUserId, routeId, user?.id]);

  useEffect(() => {
    if (prefillConsumedRef.current) return;
    if (!prefillParam) return;
    setInputText((prev) => (prev ? prev : prefillParam));
    prefillConsumedRef.current = true;
  }, [prefillParam]);
  const [showReactions, setShowReactions] = useState<string | null>(null);
  const [showMoodStickers, setShowMoodStickers] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isVoicePreviewReady, setIsVoicePreviewReady] = useState(false);
  const [isVoicePreviewPlaying, setIsVoicePreviewPlaying] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [isUploadingVoice, setIsUploadingVoice] = useState(false);
  const [mediaUploadStatus, setMediaUploadStatus] = useState<MediaUploadStatus | null>(null);
  const [mediaPreparationRecoveryScan, setMediaPreparationRecoveryScan] = useState(0);
  const mediaPreparationPromptedRef = useRef(new Set<string>());
  const [mediaSafetyNotice, setMediaSafetyNotice] = useState<ChatMediaRejectionNotice | null>(null);
  const [isInputFocused, setIsInputFocused] = useState(false);
  const [playingVoiceId, setPlayingVoiceId] = useState<string | null>(null);
  const [showImagePicker, setShowImagePicker] = useState(false);
  const [imageSendQuality, setImageSendQuality] = useState<ChatImageSendQuality>('standard');
  const [replyingTo, setReplyingTo] = useState<MessageType | null>(null);
  const [editingMessage, setEditingMessage] = useState<MessageType | null>(null);
  const composerDraftBeforeEditRef = useRef('');
  const composerDraftScope = user?.id && activePeerMessageUserId
    ? `${user.id}:${activePeerMessageUserId}`
    : null;
  const previousComposerDraftScopeRef = useRef<string | null>(null);
  const [hydratedComposerDraftScope, setHydratedComposerDraftScope] = useState<string | null>(null);

  useEffect(() => {
    if (!user?.id || !activePeerMessageUserId || !composerDraftScope) {
      previousComposerDraftScopeRef.current = null;
      setHydratedComposerDraftScope(null);
      return;
    }
    const previousScope = previousComposerDraftScopeRef.current;
    previousComposerDraftScopeRef.current = composerDraftScope;
    setHydratedComposerDraftScope(null);
    if (previousScope && previousScope !== composerDraftScope) {
      setInputText('');
    }

    let cancelled = false;
    void ChatComposerDraftRepository.get(user.id, activePeerMessageUserId)
      .then((draft) => {
        if (cancelled || previousComposerDraftScopeRef.current !== composerDraftScope) return;
        if (!inputTextRef.current && draft?.text) setInputText(draft.text);
        setHydratedComposerDraftScope(composerDraftScope);
      })
      .catch((error) => {
        if (cancelled) return;
        console.warn('[chat][draft] hydrate failed', error);
        setHydratedComposerDraftScope(composerDraftScope);
      });
    return () => {
      cancelled = true;
    };
  }, [activePeerMessageUserId, composerDraftScope, setInputText, user?.id]);

  useEffect(() => {
    if (
      !user?.id ||
      !activePeerMessageUserId ||
      hydratedComposerDraftScope !== composerDraftScope ||
      editingMessage
    ) return;
    void ChatComposerDraftRepository.save(user.id, activePeerMessageUserId, inputText)
      .catch((error) => console.warn('[chat][draft] persist failed', error));
  }, [activePeerMessageUserId, composerDraftScope, editingMessage, hydratedComposerDraftScope, inputText, user?.id]);
  const [viewOnceMode, setViewOnceMode] = useState(false);
  const [viewOnceStatus, setViewOnceStatus] = useState<Record<string, { viewedByMe: boolean; viewedByPeer: boolean }>>({});
  const [focusedMessageId, setFocusedMessageId] = useState<string | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [, setOldestTimestamp] = useState<Date | null>(null);
  const historyPagingRef = useRef<{ key: string; before: ChatHistoryCursor | null; hasMore: boolean } | null>(null);
  const mutationHiddenIdsRef = useRef(new Set<string>());
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const [keyboardInset, setKeyboardInset] = useState(0);
  const [imageViewerUrl, setImageViewerUrl] = useState<string | null>(null);
  const [imageViewerVisible, setImageViewerVisible] = useState(false);
  const [imageViewerLoading, setImageViewerLoading] = useState(false);
  const [imageViewerError, setImageViewerError] = useState(false);
  const [imageViewerAlbumIndex, setImageViewerAlbumIndex] = useState(0);
  const [imageViewerAlbumCount, setImageViewerAlbumCount] = useState(1);
  const [videoViewerUrl, setVideoViewerUrl] = useState<string | null>(null);
  const [cachedImageUris, setCachedImageUris] = useState<Record<string, string>>({});
  const [cachedVideoUris, setCachedVideoUris] = useState<Record<string, string>>({});
  const [documentViewer, setDocumentViewer] = useState<
    (PreparedChatDocumentPreview & { title: string }) | null
  >(null);
  const documentViewerRef = useRef<
    (PreparedChatDocumentPreview & { title: string }) | null
  >(null);
  const [locationModalVisible, setLocationModalVisible] = useState(false);
  const [locationViewerMessageId, setLocationViewerMessageId] = useState<string | null>(null);
  const [locationSearchQuery, setLocationSearchQuery] = useState('');
  const [locationSuggestions, setLocationSuggestions] = useState<PlaceSuggestion[]>([]);
  const [nearbyPlaces, setNearbyPlaces] = useState<PlaceResult[]>([]);
  const [placesLoading, setPlacesLoading] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [locationStatus, setLocationStatus] = useState<Location.PermissionStatus | null>(null);
  const [locationLoading, setLocationLoading] = useState(false);
  const [currentCoords, setCurrentCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [selectedPlace, setSelectedPlace] = useState<PlaceResult | null>(null);
  const [liveDurationMinutes, setLiveDurationMinutes] = useState(60);
  const [nowTick, setNowTick] = useState(Date.now());
  const [showHeaderHint, setShowHeaderHint] = useState(false);
  const [chatSearchQuery, setChatSearchQuery] = useState('');
  const [hiddenMessageIds, setHiddenMessageIds] = useState<string[]>([]);
  const [pinnedMessageIds, setPinnedMessageIds] = useState<string[]>([]);
  const [pinnedMessageMap, setPinnedMessageMap] = useState<Record<string, MessageType>>({});
  const [chatActionToast, setChatActionToast] = useState<{
    label: string;
    icon: ComponentProps<typeof MaterialCommunityIcons>['name'];
  } | null>(null);
  const [reactionProfiles, setReactionProfiles] = useState<Record<string, { name: string; avatar?: string | null }>>({});
  const [reactionProfilesLoading, setReactionProfilesLoading] = useState(false);
  const pendingReadTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const visibleReadInFlightRef = useRef(new Map<string, ChatOutboxDispatch>());
  // Legacy RPC submission counts are ambiguous and never establish public Read.
  const unresolvedVisibleReadIdsRef = useRef(new Set<string>());
  const privateSeenVisibleIdsRef = useRef(new Set<string>());
  const visibleReadRetryRef = useRef<ChatVisibleReadRetryQueue | null>(null);
  // Only currently viewable, already-dwelled reads can wait for a retry slot.
  const visibleReadRetryOverflowRef = useRef(new Map<string, () => Promise<'done' | 'retry'>>());
  const viewableReadCandidateIdsRef = useRef<Set<string>>(new Set());
  const pendingReceiptSyncTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const textSendInFlightRef = useRef(false);
  const voiceSendInFlightRef = useRef(false);
  const sendThreadScope = useMemo(() => ({ ownerUserId: user?.id, activePeerMessageUserId, routeId, admission }), [
    activePeerMessageUserId,
    admission,
    routeId,
    user?.id,
  ]);
  const committedSendThreadScopeRef = useRef<typeof sendThreadScope | null>(null);
  useLayoutEffect(() => {
    committedSendThreadScopeRef.current = sendThreadScope;
    return () => {
      committedSendThreadScopeRef.current = null;
    };
  }, [sendThreadScope]);
  const isCurrentSendThread = useCallback(
    () => Boolean(sendThreadScope.ownerUserId) &&
      committedSendThreadScopeRef.current === sendThreadScope &&
      isCurrentLocalProjection(),
    [isCurrentLocalProjection, sendThreadScope],
  );

  const chatTransportReady = admission.permitted && admission.phase === 'NORMAL';
  const requireChatTransport = useCallback((action: string) => {
    if (chatTransportReady && networkReady) return true;
    Alert.alert('Available when reconnected', `${action} needs a verified connection.`);
    return false;
  }, [chatTransportReady, networkReady]);

  useLayoutEffect(() => setMediaSafetyNotice(null), [mediaOwner]);

  const [recoveredMediaRejection, setRecoveredMediaRejection] = useState<{
    id: string;
    owner: typeof mediaOwner;
    scope: typeof sendThreadScope;
  } | null>(null);
  const dismissedRecoveredMediaRejectionRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    dismissedRecoveredMediaRejectionRef.current = null;
    setRecoveredMediaRejection(null);
  }, [activePeerMessageUserId, isCurrentSendThread, mediaOwner]);

  useEffect(() => {
    mediaPreparationPromptedRef.current.clear();
  }, [activePeerMessageUserId, user?.id]);

  useEffect(() => {
    if (!mediaOwner?.isCurrent() || !activePeerMessageUserId) return;
    let retired = false;
    let read = 0;
    const refreshRecoveredMediaRejection = () => {
      const currentRead = ++read;
      void ChatRepository.getLatestRecoveredMediaRejection(mediaOwner.userId, activePeerMessageUserId)
        .then((row) => {
          if (retired || currentRead !== read || !mediaOwner.isCurrent() || !isCurrentSendThread()) return;
          const id = row?.local_message_id ?? null;
          setRecoveredMediaRejection(id && id !== dismissedRecoveredMediaRejectionRef.current
            ? { id, owner: mediaOwner, scope: sendThreadScope }
            : null);
        }).catch(() => undefined);
    };
    const unsubscribe = ChatRepository.observeMessages(mediaOwner.userId, activePeerMessageUserId, refreshRecoveredMediaRejection);
    refreshRecoveredMediaRejection();
    return () => {
      retired = true;
      unsubscribe();
    };
  }, [activePeerMessageUserId, isCurrentSendThread, mediaOwner, sendThreadScope]);

  useEffect(() => subscribeChatMediaRejectionNotices((notice) => {
    const isNoticeCurrent = () => mediaOwner?.isCurrent() &&
      notice.ownerUserId === mediaOwner.userId &&
      notice.threadId === activePeerMessageUserId && isCurrentSendThread();
    if (!isNoticeCurrent()) return;
    setMessages((current) => {
      if (!isNoticeCurrent()) return current;
      const remaining = current.filter((message) => !(
        message.senderId === notice.ownerUserId && message.type === notice.attachmentType &&
        (message.status === 'sending' || message.status === 'queued' || message.status === 'failed') &&
        getOptimisticChatClientId(message) === notice.localMessageId
      ));
      return remaining.length === current.length ? current : remaining;
    });
    setMediaSafetyNotice((current) => isNoticeCurrent() ? notice : current);
  }), [activePeerMessageUserId, isCurrentSendThread, mediaOwner]);

  const showDurableOutgoingMessage = useCallback((message: MessageType, replacesId = message.id) => {
    if (!isCurrentSendThread()) return;
    setMessages((current) => {
      const sameOperation = (entry: MessageType) => entry.id === replacesId || (
        Boolean(message.clientMessageId) && entry.clientMessageId === message.clientMessageId &&
        entry.senderId === message.senderId
      );
      if (current.some((entry) => sameOperation(entry) && !entry.id.startsWith('temp-') && (
        entry.status === 'sent' || entry.status === 'delivered' || entry.status === 'read'
      ))) return current;
      const existing = current.find(sameOperation);
      if (!existing) return appendMessage(current, message);
      return current.map((entry) => entry === existing ? message : entry);
    });
  }, [isCurrentSendThread]);

  const flushQueuedSend = useCallback((ownerUserId: string) => {
    if (!networkReady || !chatTransportReady) return;
    void ChatOutboxService.flushPending(ownerUserId).catch((error) => {
      if (!isLikelyNetworkError(error)) console.log('[chat] flush send outbox error', error);
    });
  }, [chatTransportReady, networkReady]);

  const flushQueuedViewOnceSend = useCallback(async (
    ownerUserId: string,
    threadId: string,
    localMessageId: string,
  ) => {
    if (!networkReady || !chatTransportReady) return;
    try {
      await ChatOutboxService.flushPending(ownerUserId);
      const blocker = await ChatRepository.getOldestUnresolvedMediaOutboxItem(
        ownerUserId,
        threadId,
        localMessageId,
      );
      if (!blocker || !isCurrentSendThread()) return;
      Alert.alert(
        'Earlier attachment needs attention',
        'This view-once item is safely queued behind an earlier attachment whose server result is still unknown.',
        [
          { text: 'Keep waiting', style: 'cancel' },
          {
            text: 'Cancel earlier & continue',
            style: 'destructive',
            onPress: () => {
              void (async () => {
                const cancelled = await ChatOutboxService.cancelMessage(
                  ownerUserId,
                  blocker.local_message_id,
                );
                if (!cancelled || !isCurrentSendThread()) {
                  if (isCurrentSendThread()) {
                    Alert.alert(
                      'Unable to continue yet',
                      'The earlier attachment could not be safely cancelled. Check your connection and try again.',
                    );
                  }
                  return;
                }
                await ChatRepository.deleteMessages(
                  ownerUserId,
                  threadId,
                  [blocker.local_message_id],
                );
                if (isCurrentSendThread()) void ChatOutboxService.flushPending(ownerUserId);
              })();
            },
          },
        ],
      );
    } catch (error) {
      if (!isLikelyNetworkError(error)) {
        console.log('[chat] flush view-once outbox error', error);
      }
    }
  }, [chatTransportReady, isCurrentSendThread, networkReady]);

  const commitOutgoingText = useCallback(async (message: MessageType, retryMessageId?: string) => {
    if (!user?.id || !activePeerMessageUserId || !isCurrentSendThread() || textSendInFlightRef.current) return false;
    if (isMediaReservationInserting(user.id, activePeerMessageUserId)) {
      Alert.alert('Preparing photo', 'Please wait a moment while the photo is added to the send queue.');
      return false;
    }
    textSendInFlightRef.current = true;
    try {
      const localMessageId = message.clientMessageId ?? message.id;
      const existingRetry = retryMessageId ? await ChatRepository.getOutboxItem(user.id, localMessageId) : null;
      let committed: MessageType;
      if (existingRetry) {
        if (existingRetry.thread_id !== activePeerMessageUserId || !isCurrentSendThread()) return false;
        const { requeued } = await ChatOutboxService.retryMessage(user.id, localMessageId, { flush: false });
        if (!requeued) return false;
        committed = { ...message, status: 'queued', sendErrorCode: undefined };
      } else {
        if (!isCurrentSendThread()) return false;
        committed = await enqueueLocalTextMessage({
          ownerUserId: user.id,
          threadId: activePeerMessageUserId,
          message,
        });
      }
      showDurableOutgoingMessage(committed, retryMessageId);
      flushQueuedSend(user.id);
      return isCurrentSendThread();
    } catch {
      if (isCurrentSendThread()) {
        Alert.alert('Message could not be saved', 'Your message did not send. Please try again.');
      }
      return false;
    } finally {
      textSendInFlightRef.current = false;
    }
  }, [activePeerMessageUserId, flushQueuedSend, isCurrentSendThread, showDurableOutgoingMessage, user?.id]);
  const chatActionToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showLocationLoading = locationLoading && !currentCoords && !locationError;
  const audioRecorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const peerTypingClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const peerThreadActiveLeaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const peerThreadLastActivityAtRef = useRef(0);
  const clearPeerThreadActiveLeaseTimer = useCallback(() => {
    if (!peerThreadActiveLeaseTimerRef.current) return;
    clearTimeout(peerThreadActiveLeaseTimerRef.current);
    peerThreadActiveLeaseTimerRef.current = null;
  }, []);
  const markPeerThreadInactive = useCallback(() => {
    clearPeerThreadActiveLeaseTimer();
    peerThreadLastActivityAtRef.current = 0;
    peerThreadActiveRef.current = false;
    setPeerThreadActive(false);
    setNowTick(Date.now());
  }, [clearPeerThreadActiveLeaseTimer, resolvedPeerAuthUserId]);
  const markPeerThreadActive = useCallback(() => {
    const activityAt = Date.now();
    peerThreadLastActivityAtRef.current = activityAt;
    peerThreadActiveRef.current = true;
    setPeerThreadActive(true);
    setNowTick(activityAt);
    clearPeerThreadActiveLeaseTimer();
    peerThreadActiveLeaseTimerRef.current = setTimeout(() => {
      peerThreadActiveLeaseTimerRef.current = null;
      if (isPeerThreadActivityLeaseFresh(peerThreadLastActivityAtRef.current)) return;
      peerThreadLastActivityAtRef.current = 0;
      peerThreadActiveRef.current = false;
      setPeerThreadActive(false);
      setNowTick(Date.now());
    }, THREAD_ACTIVITY_LEASE_MS + 50);
  }, [clearPeerThreadActiveLeaseTimer, resolvedPeerAuthUserId]);

  const setPeerTypingUntil = useCallback((typingUntilValue?: string | null) => {
    if (peerTypingClearTimerRef.current) {
      clearTimeout(peerTypingClearTimerRef.current);
      peerTypingClearTimerRef.current = null;
    }

    const typingUntil = typingUntilValue ? new Date(typingUntilValue).getTime() : 0;
    const isPeerTyping = Number.isFinite(typingUntil) && typingUntil > Date.now();
    setIsTyping(isPeerTyping);
    if (isPeerTyping) {
      peerTypingClearTimerRef.current = setTimeout(() => {
        setIsTyping(false);
        peerTypingClearTimerRef.current = null;
      }, Math.max(250, typingUntil - Date.now()));
    }
    return isPeerTyping;
  }, []);

  const applyBackendPresence = useCallback((row?: { online?: boolean | null; last_active?: string | null } | null) => {
    if (!row) return;
    const incomingLastActive = row.last_active ? new Date(row.last_active) : null;
    const currentLastSeen = peerLastSeenRef.current;
    if (incomingLastActive && Number.isFinite(incomingLastActive.getTime())) {
      if (!currentLastSeen || incomingLastActive.getTime() >= currentLastSeen.getTime()) {
        peerLastSeenRef.current = incomingLastActive;
        setPeerLastSeen(incomingLastActive);
      }
    }
    setPeerOnline(row.online === true);
    setNowTick(Date.now());
  }, [resolvedPeerAuthUserId]);

  const refreshPeerStatus = useCallback(async () => {
    if (!resolvedPeerAuthUserId) return;
    const presenceResult = await fetchUserPresence(resolvedPeerAuthUserId);

    if (!presenceResult.error) {
      applyBackendPresence(presenceResult.data as { online?: boolean | null; last_active?: string | null } | null);
    } else if (!isLikelyNetworkError(presenceResult.error)) {
      console.log('[chat] peer presence refresh error', presenceResult.error);
    }
  }, [applyBackendPresence, resolvedPeerAuthUserId]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const state = await fetchNetInfo();
      if (!cancelled) {
        const nextReady = Boolean(state.isConnected) && state.isInternetReachable !== false;
        const readVerified = Boolean(state.isConnected) && state.isInternetReachable === true;
        readConnectivityVerifiedRef.current = readVerified;
        networkReadyRef.current = nextReady;
        setNetworkReady(nextReady);
      }
    })();
    const unsubscribe = addNetInfoListener((state) => {
      const nextReady = Boolean(state.isConnected) && state.isInternetReachable !== false;
      const readVerified = Boolean(state.isConnected) && state.isInternetReachable === true;
      readConnectivityVerifiedRef.current = readVerified;
      const wasReady = networkReadyRef.current;
      networkReadyRef.current = nextReady;
      setNetworkReady(nextReady);
      if (!nextReady) {
        setIsTyping(false);
        return;
      }
      if (!wasReady && AppState.currentState === 'active') {
        void refreshPeerStatus();
        refreshOutgoingReceiptStatesRef.current();
      }
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [refreshPeerStatus]);

  useEffect(() => {
    networkReadyRef.current = networkReady;
  }, [networkReady]);

  useEffect(() => {
    peerLastSeenRef.current = peerLastSeen;
  }, [peerLastSeen]);

  useEffect(() => {
    peerThreadActiveRef.current = peerThreadActive;
  }, [peerThreadActive]);

  useEffect(() => {
    if (!chatPeerStoreKey) return;
    let cancelled = false;
    (async () => {
      const cachedPeer = await readOfflineSnapshot<typeof peerProfile>(chatPeerStoreKey);
      if (cancelled || !cachedPeer) return;
      setPeerProfile((prev) => prev ?? cachedPeer);
    })();
    return () => {
      cancelled = true;
    };
  }, [chatPeerStoreKey]);

  useEffect(() => {
    let cancelled = false;
    const fetchPeerProfile = async () => {
      if (!resolvedPeerAuthUserId) {
        setPeerProfile(null);
        return;
      }
      const [{ data, error }, presenceResult] = await Promise.all([
        supabase
          .from('profiles')
          .select('id,user_id,verification_level,full_name,avatar_url,city,region,location,online,last_active,account_state,deleted_at')
          .eq('user_id', resolvedPeerAuthUserId)
          .maybeSingle(),
        fetchUserPresence(resolvedPeerAuthUserId),
      ]);
      if (error) {
        console.log('[chat] fetch peer profile error', error);
        if (isLikelyNetworkError(error)) {
          return;
        }
      }
      if (!cancelled && data) {
        const mergedProfile = {
          ...data,
          online:
            typeof (presenceResult.data as any)?.online === 'boolean'
              ? Boolean((presenceResult.data as any)?.online)
              : (data as any)?.online ?? null,
          last_active: (presenceResult.data as any)?.last_active ?? (data as any)?.last_active ?? null,
        };
        setPeerProfile(mergedProfile);
        applyBackendPresence(mergedProfile as { online?: boolean | null; last_active?: string | null });
        if (chatPeerStoreKey) {
          void writeOfflineSnapshot(chatPeerStoreKey, mergedProfile);
        }
      } else if (!cancelled && !error) {
        setPeerProfile(null);
      }
    };
    void fetchPeerProfile();
    return () => {
      cancelled = true;
    };
  }, [applyBackendPresence, chatPeerStoreKey, resolvedPeerAuthUserId]);

  useEffect(() => {
    if (!user?.id || !resolvedPeerAuthUserId) return;
    const isCurrentScope = captureOrdinaryChatRealtimeScope(user.id);
    if (!isCurrentScope) return;
    let cancelled = false;

    if (peerProfile) {
      applyBackendPresence(peerProfile);
    }

    const channel = supabase
      .channel(`user_presence:${resolvedPeerAuthUserId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'user_presence',
          filter: `user_id=eq.${resolvedPeerAuthUserId}`,
        },
        (payload) => {
          if (cancelled || !isCurrentScope()) return;
          applyBackendPresence(payload.new as { online?: boolean | null; last_active?: string | null });
        },
      )
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [applyBackendPresence, peerProfile, resolvedPeerAuthUserId, user?.id]);

  useEffect(() => {
    let cancelled = false;
    const fetchInterests = async () => {
      if (!profile?.id && !peerProfile?.id) {
        setMyInterests([]);
        setPeerInterests([]);
        return;
      }
      const ids = [profile?.id, peerProfile?.id].filter(Boolean) as string[];
      if (ids.length === 0) return;
      const { data } = await supabase
        .from('profile_interests')
        .select('profile_id, interests!inner(name)')
        .in('profile_id', ids);
      if (cancelled) return;
      const map: Record<string, string[]> = {};
      (data || []).forEach((row: any) => {
        const pid = row?.profile_id;
        if (!pid) return;
        let names: string[] = [];
        if (Array.isArray(row.interests)) {
          names = row.interests.map((i: any) => i?.name).filter(Boolean);
        } else if (row.interests?.name) {
          names = [row.interests.name];
        }
        if (!map[pid]) map[pid] = [];
        map[pid] = [...map[pid], ...names];
      });
      setMyInterests(profile?.id && map[profile.id] ? map[profile.id] : []);
      setPeerInterests(peerProfile?.id && map[peerProfile.id] ? map[peerProfile.id] : []);
    };
    void fetchInterests();
    return () => {
      cancelled = true;
    };
  }, [peerProfile?.id, profile?.id]);

  useEffect(() => {
    if (!usesLegacyChatProjection) return;
    let cancelled = false;
    const loadBetweenerVenues = async () => {
      const { data, error } = await supabase
        .from('betweener_venues')
        .select('id,name,address,city,lat,lng,badges,summary,sort_order,metadata')
        .eq('is_active', true)
        .order('sort_order', { ascending: true })
        .order('name', { ascending: true });
      if (error) {
        console.log('[chat] load betweener venues error', error);
        return;
      }
      if (cancelled) return;
      const mapped = ((data as BetweenerVenueRow[] | null) ?? []).map((venue) => ({
        id: venue.id,
        venueId: venue.id,
        name: venue.name,
        address: venue.address,
        city: venue.city,
        lat: venue.lat,
        lng: venue.lng,
        badges: Array.isArray(venue.badges)
          ? venue.badges.filter((value): value is string => typeof value === 'string')
          : [],
        summary: venue.summary,
        source: 'betweener_pick' as const,
        metadata:
          venue.metadata && typeof venue.metadata === 'object' && !Array.isArray(venue.metadata)
            ? (venue.metadata as Record<string, unknown>)
            : null,
      }));
      setBetweenerVenues(mapped);
    };
    void loadBetweenerVenues();
    return () => {
      cancelled = true;
    };
  }, [usesLegacyChatProjection]);

  useEffect(() => {
    let cancelled = false;
    const checkAccepted = async () => {
      if (!profile?.id || !peerProfile?.id) {
        setMatchAccepted(false);
        return;
      }
      const { data } = await supabase
        .from('matches')
        .select('id')
        .or(
          `and(user1_id.eq.${profile.id},user2_id.eq.${peerProfile.id},status.eq.ACCEPTED),and(user1_id.eq.${peerProfile.id},user2_id.eq.${profile.id},status.eq.ACCEPTED)`,
        )
        .limit(1);
      if (!cancelled) setMatchAccepted(!!(data && data.length > 0));
    };
    void checkAccepted();
    return () => {
      cancelled = true;
    };
  }, [peerProfile?.id, profile?.id]);

  const refreshPendingIntent = useCallback(async () => {
    if (!profile?.id || !peerProfile?.id) {
      setPendingIntentRequest(null);
      return;
    }
    if (!chatTransportReady || !networkReady) return;
    setPendingIntentLoading(true);
    try {
      await supabase.rpc('rpc_mark_expired_intent_requests');
      const { data } = await supabase
        .from('intent_requests')
        .select('id,actor_id,recipient_id,type,message,expires_at,status')
        .eq('status', 'pending')
        .eq('actor_id', peerProfile.id)
        .eq('recipient_id', profile.id)
        .order('created_at', { ascending: false })
        .limit(1);
      const row = (data && data[0]) as IntentRequestSummary | undefined;
      const expired = row?.expires_at ? Date.parse(row.expires_at) < Date.now() : false;
      setPendingIntentRequest(row && !expired ? row : null);
    } finally {
      setPendingIntentLoading(false);
    }
  }, [chatTransportReady, networkReady, peerProfile?.id, profile?.id]);

  useEffect(() => {
    void refreshPendingIntent();
  }, [refreshPendingIntent]);

  useFocusEffect(
    useCallback(() => {
      void refreshPendingIntent();
    }, [refreshPendingIntent]),
  );

  useFocusEffect(
    useCallback(() => {
      if (!conversationId || !user?.id) return () => {};
      void refreshPeerStatus();
      return () => {};
    }, [conversationId, refreshPeerStatus, user?.id]),
  );

  useEffect(() => {
    let cancelled = false;
    const loadDateEligibilityMeta = async () => {
      if (!profile?.id || !peerProfile?.id) {
        if (!cancelled) {
          setDateEligibleMeta({
            hasAcceptedConnectIntent: false,
            hasGuessInterest: false,
          });
        }
        return;
      }
      const { data, error } = await supabase
        .from('intent_requests')
        .select('type,status,metadata')
        .or(
          `and(actor_id.eq.${profile.id},recipient_id.eq.${peerProfile.id}),and(actor_id.eq.${peerProfile.id},recipient_id.eq.${profile.id})`,
        )
        .limit(24);
      if (error) {
        console.log('[chat] date eligibility fetch error', error);
        return;
      }
      if (cancelled) return;
      const rows = (data as { type: string; status: string; metadata?: Record<string, unknown> | null }[] | null) ?? [];
      setDateEligibleMeta({
        hasAcceptedConnectIntent: rows.some(
          (row) => row.type === 'connect' && (row.status === 'accepted' || row.status === 'matched'),
        ),
        hasGuessInterest: rows.some(
          (row) =>
            row.type === 'connect' &&
            String((row.metadata as any)?.source || '').toLowerCase() === 'guess_prompt',
        ),
      });
    };
    void loadDateEligibilityMeta();
    return () => {
      cancelled = true;
    };
  }, [peerProfile?.id, profile?.id]);

  const acceptPendingIntent = useCallback(async () => {
    if (!pendingIntentRequest || !profile?.id) return;
    const expired = pendingIntentRequest.expires_at
      ? Date.parse(pendingIntentRequest.expires_at) < Date.now()
      : false;
    if (expired) {
      setPendingIntentRequest(null);
      return;
    }
    const result = await decideIntentRequestOfflineSafe({
      requestId: pendingIntentRequest.id,
      decision: 'accept',
      insertAcceptanceSystemMessages: true,
      snapshotOwnerIds: [profile?.id ?? null, user?.id ?? null],
    });
    if (result.status === 'queued') return;
    setPendingIntentRequest(null);
    setMatchAccepted(true);
  }, [pendingIntentRequest, profile?.id, user?.id]);

  const passPendingIntent = useCallback(async () => {
    if (!pendingIntentRequest) return;
    const result = await decideIntentRequestOfflineSafe({
      requestId: pendingIntentRequest.id,
      decision: 'pass',
      snapshotOwnerIds: [profile?.id ?? null, user?.id ?? null],
    });
    if (result.status === 'queued') return;
    setPendingIntentRequest(null);
  }, [pendingIntentRequest]);

  useEffect(() => {
    if (!matchAccepted || !user?.id || !conversationId) {
      setConversationSignal(null);
      return;
    }
    let cancelled = false;
    const fetchMatchScore = async () => {
      const { data, count } = await supabase
        .from('messages')
        .select('created_at,sender_id', { count: 'exact' })
        .or(
          `and(sender_id.eq.${user.id},receiver_id.eq.${conversationId}),and(sender_id.eq.${conversationId},receiver_id.eq.${user.id})`,
        )
        .order('created_at', { ascending: true })
        .limit(50);
      if (cancelled) return;
      const messageRows = (data as any[] | null) ?? [];
      const messageCount = typeof count === 'number' ? count : messageRows.length;
      const firstReplyHours = computeFirstReplyHours(messageRows as any, user.id, conversationId);
      const interestOverlapRatio = computeInterestOverlapRatio(myInterests, peerInterests) ?? undefined;
      const bothVerified =
        (profile?.verification_level ?? 0) >= 1 && (peerProfile?.verification_level ?? 0) >= 1;
      const signal = computeConversationSignalLabel({
        rows: messageRows as any,
        userId: user.id,
        peerId: conversationId,
        messageCount,
        firstReplyHours,
        bothVerified,
        interestOverlapRatio,
      });
      setConversationSignal(signal);
    };
    void fetchMatchScore();
    return () => {
      cancelled = true;
    };
  }, [
    conversationId,
    matchAccepted,
    myInterests,
    peerInterests,
    peerProfile?.verification_level,
    profile?.verification_level,
    user?.id,
  ]);

  const peerLocationLabel = useMemo(
    () =>
      [peerProfile?.city, peerProfile?.location, peerProfile?.region]
        .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
        .join(' · '),
    [peerProfile?.city, peerProfile?.location, peerProfile?.region],
  );

  const recommendedDatePicks = useMemo(() => {
    const availablePicks = betweenerVenues.length > 0 ? betweenerVenues : [...FALLBACK_BETWEENER_DATE_PICKS];
    const preferredCity = (peerProfile?.city || peerProfile?.location || peerProfile?.region || '').toLowerCase();
    if (!preferredCity) return [...availablePicks];
    const prioritized = availablePicks.filter((venue) =>
      preferredCity.includes(venue.city.toLowerCase()),
    );
    return prioritized.length > 0
      ? [...prioritized, ...availablePicks.filter((venue) => !prioritized.includes(venue))]
      : [...availablePicks];
  }, [betweenerVenues, peerProfile?.city, peerProfile?.location, peerProfile?.region]);

  const preferredDatePicks = useMemo(() => {
    const availablePicks = betweenerVenues.length > 0 ? betweenerVenues : [...FALLBACK_BETWEENER_DATE_PICKS];
    const preferredCity = (peerProfile?.city || peerProfile?.location || peerProfile?.region || '').toLowerCase();
    if (!preferredCity) return [];
    return availablePicks.filter((venue) => preferredCity.includes(venue.city.toLowerCase()));
  }, [betweenerVenues, peerProfile?.city, peerProfile?.location, peerProfile?.region]);

  const renderedMessages = useMemo(
    () => dedupeChatThreadMessages(messages, user?.id).filter(
      (message) => !(
        message.senderId === user?.id && message.status === 'failed' &&
        getOptimisticChatClientId(message) !== null &&
        (message.type === 'image' || message.type === 'video') &&
        isChatMediaModerationRejection(message.sendErrorCode)
      ),
    ),
    [messages, user?.id],
  );
  const shouldDismissMediaSafetyNotice = useMemo(
    () => Boolean(mediaSafetyNotice && renderedMessages.some((message) =>
      message.senderId === user?.id &&
      message.timestamp.getTime() > mediaSafetyNotice.createdAt &&
      message.status !== 'sending' &&
      message.status !== 'queued' &&
      message.status !== 'failed',
    )),
    [mediaSafetyNotice, renderedMessages, user?.id],
  );
  const pinnedMessageIdSet = useMemo(() => new Set(pinnedMessageIds), [pinnedMessageIds]);
  const chatMessageCount = useMemo(
    () => renderedMessages.filter((message) => !message.isSystem).length,
    [renderedMessages],
  );

  const hasActiveChat = chatMessageCount > 0;
  const hasStrongMutualSignals = Boolean(conversationSignal) && chatMessageCount >= 6;
  const canPlanDate =
    matchAccepted ||
    dateEligibleMeta.hasAcceptedConnectIntent ||
    hasActiveChat ||
    dateEligibleMeta.hasGuessInterest ||
    hasStrongMutualSignals;

  const datePlanUnlockReason = useMemo(() => {
    if (matchAccepted) return 'Unlocked because you are already matched.';
    if (dateEligibleMeta.hasAcceptedConnectIntent) return 'Unlocked because a connect request has already been accepted.';
    if (hasActiveChat) return 'Unlocked because this conversation is already active.';
    if (dateEligibleMeta.hasGuessInterest) return 'Unlocked because a prompt win already turned into interest.';
    if (hasStrongMutualSignals) return 'Unlocked because the conversation already shows strong mutual signals.';
    return 'Keep warming the connection first, then plan the date from chat.';
  }, [dateEligibleMeta.hasAcceptedConnectIntent, dateEligibleMeta.hasGuessInterest, hasActiveChat, hasStrongMutualSignals, matchAccepted]);

  const selectedDateMapUrl = useMemo(() => {
    if (!dateSelectedPlace) return null;
    return getStaticMapUrl(dateSelectedPlace.lat, dateSelectedPlace.lng);
  }, [dateSelectedPlace]);
  const dateQuickSlots = useMemo(() => buildDateQuickSlots(new Date()), [datePlannerVisible]);
  const selectedDateExperience = useMemo(() => getDatePlaceExperience(dateSelectedPlace), [dateSelectedPlace]);
  const dateVenueDetailExperience = useMemo(() => getDatePlaceExperience(dateVenueDetailPlace), [dateVenueDetailPlace]);
  const conciergePlanSummary = useMemo(
    () => (datePlanConciergePlanId ? _datePlanStateById[datePlanConciergePlanId] ?? null : null),
    [_datePlanStateById, datePlanConciergePlanId],
  );
  const datePlannerTitle = useMemo(() => {
    if (datePlannerMode === 'counter_time') return 'Suggest another time';
    if (datePlannerMode === 'counter_place') return 'Suggest another place';
    if (datePlannerMode === 'counter_both') return 'Suggest both';
    if (datePlannerMode === 'reschedule') return 'Reschedule date';
    return 'Suggest a real plan';
  }, [datePlannerMode]);
  const datePlannerSubtitle = useMemo(() => {
    if (datePlannerMode === 'counter_time') {
      return 'Keep the plan warm by proposing a time that works better.';
    }
    if (datePlannerMode === 'counter_place') {
      return 'Keep the momentum and offer a place that feels right.';
    }
    if (datePlannerMode === 'counter_both') {
      return 'Update the time and place together so the plan lands better.';
    }
    if (datePlannerMode === 'reschedule') {
      return 'Propose an updated plan without overwriting the one you already agreed on.';
    }
    return datePlanUnlockReason;
  }, [datePlanUnlockReason, datePlannerMode]);
  const visibleDatePlanIds = useMemo(
    () =>
      Array.from(
        new Set(
          renderedMessages
            .map((message) => message.dateInvite?.planId)
            .filter((value): value is string => Boolean(value)),
        ),
      ),
    [renderedMessages],
  );

  const upsertDatePlanRows = useCallback((rows: DatePlanRow[]) => {
    if (rows.length === 0) return;
    setDatePlanStateById((prev) => {
      const next = { ...prev };
      rows.forEach((row) => {
        next[row.id] = row;
      });
      return next;
    });
    setMessages((prev) =>
      prev.map((message) => {
        const planId = message.dateInvite?.planId;
        if (!planId) return message;
        const row = rows.find((entry) => entry.id === planId);
        if (!row || !message.dateInvite) return message;
        return {
          ...message,
          dateInvite: mergeDateInviteWithPlanRow(message.dateInvite, row),
        };
      }),
    );
  }, []);

  const refreshDatePlan = useCallback(async (planId: string) => {
    const { data, error } = await supabase
      .from('date_plans')
      .select('*')
      .eq('id', planId)
      .single();
    if (error || !data) {
      console.log('[chat] refresh date plan error', error);
      return;
    }
    upsertDatePlanRows([data as DatePlanRow]);
  }, [upsertDatePlanRows]);

  const messagesRef = useRef<MessageType[]>([]);
  const activePeerMessageUserIdRef = useRef<string | null>(null);
  const activeThreadTokenRef = useRef<symbol | null>(null);
  const fetchMessagesInFlightRef = useRef<{
    key: string;
    promise: Promise<void>;
    isCurrent: () => boolean;
  } | null>(null);
  const isScreenFocusedRef = useRef(false);
  const flatListRef = useRef<FlashListRef<MessageType>>(null);
  const messageListViewabilityConfig = useRef({ viewAreaCoveragePercentThreshold: 50 }).current;
  const animatedMessageIdsRef = useRef<Set<string>>(new Set());
  const seededMessageAnimationsRef = useRef(false);
  const imageScaleBase = useRef(new Animated.Value(1)).current;
  const imagePinchScale = useRef(new Animated.Value(1)).current;
  const imageScaleRef = useRef(1);
  const imageViewerRequestRef = useRef(0);
  const voicePlaybackRequestRef = useRef(0);
  const documentViewerRequestRef = useRef(0);
  const imageViewerSourceRef = useRef<{
    message: MessageType;
    renderedUrl: string;
    albumIndex: number;
  } | null>(null);
  const imageScale = useMemo(
    () => Animated.multiply(imageScaleBase, imagePinchScale),
    [imagePinchScale, imageScaleBase]
  );
  const typingAnimation = useRef(new Animated.Value(0)).current;
  const recordingAnimation = useRef(new Animated.Value(0)).current;
  const recordingRef = useRef<AudioRecorder | null>(null);
  const recordingDraftRef = useRef<{ uri: string; durationSeconds: number; preserveOnDiscard?: boolean } | null>(null);
  const recordingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordingPulseRef = useRef<Animated.CompositeAnimation | null>(null);
  const voiceButtonScale = useRef(new Animated.Value(1)).current;
  const voiceSoundRef = useRef<AudioPlayer | null>(null);
  const voicePreviewSoundRef = useRef<AudioPlayer | null>(null);
  const mapRef = useRef<MapView>(null);
  const inputRef = useRef<TextInput>(null);
  const inputSelectionRef = useRef<TextSelection>({ start: 0, end: 0 });
  const reconnectToastOpacity = useRef(new Animated.Value(0)).current;
  const chatActionToastOpacity = useRef(new Animated.Value(0)).current;
  const momentPulse = useRef(new Animated.Value(0)).current;
  const momentPulseLoop = useRef<Animated.CompositeAnimation | null>(null);
  const headerHintOpacity = useRef(new Animated.Value(0)).current;
  const headerHintDismissedRef = useRef(false);
  const hiddenMessageIdsRef = useRef<Set<string>>(new Set());
  const pinnedMessageIdsRef = useRef<Set<string>>(new Set());
  const attachmentAnim = useRef(new Animated.Value(0)).current;
  const locationSheetAnim = useRef(new Animated.Value(0)).current;
  const suppressDateSuggestionRef = useRef(false);
  const pinnedBannerAnim = useRef(new Animated.Value(0)).current;
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const threadPresenceSessionRef = useRef<ReturnType<typeof startThreadPresenceSession> | null>(null);
  const threadSyncCoordinatorRef = useRef<ReturnType<typeof startThreadSyncCoordinator> | null>(null);
  const lastTypingBroadcastAtRef = useRef(0);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const hasAutoScrolledRef = useRef(false);
  const keyboardVisibleRef = useRef(false);
  const listMetricsRef = useRef({
    contentHeight: 0,
    layoutHeight: 0,
    offsetY: 0,
  });
  const listInteractionRef = useRef({
    dragging: false,
    momentum: false,
  });
  const wasAtBottomRef = useRef(true);
  const loadingEarlierRef = useRef(false);
  const paginationUserInitiatedRef = useRef(false);
  const scrollRequestRef = useRef<number | null>(null);
  const bottomViewabilityRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jumpSettleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jumpVisibleRef = useRef(false);
  const suppressSuggestionRef = useRef(false);
  const viewOnceStatusRef = useRef(viewOnceStatus);
  const initialAutoScrollDoneRef = useRef(false);
  const initialAutoScrollAttemptsRef = useRef(0);
  const lockAutoScrollUntilRef = useRef(0);

  const forceScrollToBottom = useCallback(() => {
    if (!flatListRef.current || !initialAutoScrollDoneRef.current) return;
    scheduleIdleTask(() => {
      flatListRef.current?.scrollToEnd({ animated: false });
    });
  }, []);

  useEffect(() => {
    loadingEarlierRef.current = false;
    paginationUserInitiatedRef.current = false;
    initialAutoScrollDoneRef.current = false;
    initialAutoScrollAttemptsRef.current = 0;
    lockAutoScrollUntilRef.current = Date.now() + 2500;
    hasAutoScrolledRef.current = false;
    shouldAutoScrollRef.current = true;
    wasAtBottomRef.current = true;
    listMetricsRef.current = { contentHeight: 0, layoutHeight: 0, offsetY: 0 };
    setShowJumpToBottom(false);
  }, [routeId]);

  const liveShareRef = useRef<{
    messageId: string;
    expiresAt: number;
    label: string;
    address?: string | null;
    watch?: Location.LocationSubscription | null;
  } | null>(null);

  const updateHiddenMessageIds = useCallback((ids: string[]) => {
    hiddenMessageIdsRef.current = new Set(ids);
    setHiddenMessageIds(ids);
  }, []);

  const updatePinnedMessageIds = useCallback((ids: string[]) => {
    pinnedMessageIdsRef.current = new Set(ids);
    setPinnedMessageIds(ids);
  }, []);

  const {
    isChatMuted,
    isChatPinned,
    blockStatus,
    setBlockStatus,
    chatPrefsStateRef,
    applyChatPrefsState,
    refreshLocalChatPrefs,
    fetchHiddenMessages,
    syncMessageReactions,
    hydrateLocalViewOnceStatus,
    syncViewOnceStatus,
    applyReactionUpdate,
    fetchBlockStatus,
  } = useChatThreadStateSync({
    userId: user?.id,
    routeId,
    conversationId,
    chatPrefsPeerUserId,
    activePeerMessageUserId,
    peerResolved,
    chatPrefsStorageKey: CHAT_PREFS_STORAGE_KEY,
    blockedByMeValue: BLOCKED_BY_ME,
    blockedByThemValue: BLOCKED_BY_THEM,
    hiddenMessageIds,
    hiddenMessageIdsRef,
    updateHiddenMessageIds,
    setMessages,
    setViewOnceStatus,
    viewOnceStatusRef,
    remoteSyncEnabled: chatTransportReady && networkReady,
  });

  const {
    messageActionsVisible,
    actionMessage,
    isActionPinned,
    canEditAction,
    canRetryActionMessage,
    canReportActionMessage,
    viewOnceModalMessage,
    viewOnceMediaUri,
    viewOnceDecrypting,
    editHistoryVisible,
    editHistoryMessage,
    editHistoryEntries,
    editHistoryLoading,
    reactionSheetVisible,
    reactionSheetEmoji,
    setReactionSheetEmoji,
    reactionSheetMessage,
    reactionSummary,
    reactionSheetList,
    openReactionSheet,
    closeReactionSheet,
    openEditHistory,
    closeEditHistory,
    openViewOnceMessage,
    closeViewOnceMessage,
    closeMessageActions,
    handleLongPress,
  } = useChatThreadMessageUi({
    currentUserId: user?.id,
    isChatProjectionCurrent: isCurrentSendThread,
    conversationId,
    renderedMessages,
    pinnedMessageIds,
    setShowReactions,
    viewOnceStatusRef,
    setViewOnceStatus,
    _chatMediaBucket: CHAT_MEDIA_BUCKET,
  });

  const isBlockedByMe = blockStatus === BLOCKED_BY_ME;
  const isBlockedByThem = blockStatus === BLOCKED_BY_THEM;
  const isChatBlocked = isBlockedByMe || isBlockedByThem;
  const peerHasLeftBetweener = hasLeftBetweener(peerProfile);
  const headerDisplayName = getUserFacingDisplayName(peerProfile, userName || 'Your match');
  const showMoments = peerHasUnseenMoment && !isChatBlocked && !peerHasLeftBetweener;
  const liveStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const liveUpdateRef = useRef<{ lastSentAt: number }>({ lastSentAt: 0 });

const resolveQueuedVideoUri = async (
  url: string,
  networkReady: boolean,
  owner: PrivateMediaOwner,
): Promise<string> => {
  if (!url) return url;
  if (url.startsWith('file://')) return url;
  const cached = await getOfflineVideoUri(url, owner);
  if (cached) return cached;
  if (!networkReady || !url.startsWith('http')) return url;
  const downloaded = await cacheOfflineVideo(url, url, owner);
  return downloaded || url;
};
  const latestPeerMessageAt = useMemo(() => {
    if (!resolvedPeerAuthUserId) return null;
    let latestTimestamp = 0;
    messages.forEach((message) => {
      if (message.senderId !== resolvedPeerAuthUserId || message.deletedForAll) return;
      latestTimestamp = Math.max(latestTimestamp, message.timestamp.getTime());
    });
    return latestTimestamp > 0 ? new Date(latestTimestamp).toISOString() : null;
  }, [messages, resolvedPeerAuthUserId]);
  const effectivePeerLastActiveAt = resolveLatestPeerActivityAt(
    peerLastSeen?.toISOString() ?? null,
    latestPeerMessageAt,
    nowTick,
  );
  const effectivePeerLastSeen = effectivePeerLastActiveAt
    ? new Date(effectivePeerLastActiveAt)
    : null;
  const peerPresenceDisplay = getAuthoritativePresenceDisplay(
    peerOnline,
    effectivePeerLastActiveAt,
    nowTick,
  );
  const peerThreadPresenceKind = getChatThreadPresenceKind(
    peerOnline,
    effectivePeerLastActiveAt,
    peerThreadActive,
    nowTick,
  );
  const headerStatusLabel = peerHasLeftBetweener
    ? 'No longer on Betweener'
    : isChatBlocked
      ? isBlockedByMe
        ? 'Blocked privately'
        : 'Messaging unavailable'
      : isTyping
        ? 'Typing...'
      : peerThreadPresenceKind === 'active_now'
          ? 'Active now'
      : peerThreadPresenceKind === 'recently_active'
        ? 'Recently active'
          : effectivePeerLastSeen
            ? `Last seen ${formatChatLastSeen(effectivePeerLastSeen, nowTick)}`
            : 'Last seen unavailable';

  useEffect(() => {
  }, [
    headerStatusLabel,
    isTyping,
    effectivePeerLastActiveAt,
    peerOnline,
    peerPresenceDisplay.label,
    peerThreadActive,
    resolvedPeerAuthUserId,
  ]);
  const needsRouteIdentityResolution = routeRequiresProfileResolution && !peerResolved;
  const showThreadBootstrapLoader = false;

  useEffect(() => {
    if (!locationModalVisible) {
      locationSheetAnim.setValue(0);
      return;
    }
    Animated.timing(locationSheetAnim, {
      toValue: 1,
      duration: 320,
      useNativeDriver: true,
    }).start();
  }, [locationModalVisible, locationSheetAnim]);

  useFocusEffect(
    useCallback(() => {
      lockAutoScrollUntilRef.current = Date.now() + 2500;
      void refreshLocalChatPrefs();
      forceScrollToBottom();
      return () => {};
    }, [conversationId, forceScrollToBottom, refreshLocalChatPrefs])
  );

  useEffect(() => {
    let isMounted = true;
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    const maybeShowHint = async () => {
      try {
        const seen = await AsyncStorage.getItem(HEADER_HINT_STORAGE_KEY);
        if (!isMounted || seen || headerHintDismissedRef.current) return;
        setShowHeaderHint(true);
        Animated.timing(headerHintOpacity, {
          toValue: 1,
          duration: 220,
          useNativeDriver: true,
        }).start();
        hideTimer = setTimeout(() => {
          Animated.timing(headerHintOpacity, {
            toValue: 0,
            duration: 220,
            useNativeDriver: true,
          }).start(() => {
            if (isMounted) setShowHeaderHint(false);
          });
        }, 3200);
        await AsyncStorage.setItem(HEADER_HINT_STORAGE_KEY, '1');
      } catch {
        // Ignore storage failures for hint.
      }
    };
    void maybeShowHint();
    return () => {
      isMounted = false;
      if (hideTimer) clearTimeout(hideTimer);
    };
  }, [headerHintOpacity]);

  useEffect(() => {
    if (!peerHasUnseenMoment) {
      momentPulseLoop.current?.stop();
      momentPulse.setValue(0);
      return;
    }
    momentPulseLoop.current?.stop();
    momentPulse.setValue(0);
    momentPulseLoop.current = Animated.loop(
      Animated.sequence([
        Animated.timing(momentPulse, {
          toValue: 1,
          duration: 180,
          useNativeDriver: true,
        }),
        Animated.timing(momentPulse, {
          toValue: 0.35,
          duration: 160,
          useNativeDriver: true,
        }),
        Animated.timing(momentPulse, {
          toValue: 0.85,
          duration: 140,
          useNativeDriver: true,
        }),
        Animated.timing(momentPulse, {
          toValue: 0,
          duration: 260,
          useNativeDriver: true,
        }),
        Animated.delay(900),
      ])
    );
    momentPulseLoop.current.start();
    return () => {
      momentPulseLoop.current?.stop();
    };
  }, [momentPulse, peerHasUnseenMoment]);
  useEffect(() => {
    let cancelled = false;
    const syncViewedMomentIds = async () => {
      const momentIds = momentUsersWithContent.flatMap((entry) => entry.moments.map((moment) => String(moment.id))).filter(Boolean);
      if (momentIds.length === 0) {
        if (!cancelled) {
          setViewedMomentIds(new Set());
          setViewedMomentIdsReady(true);
        }
        return;
      }
      if (!cancelled) setViewedMomentIdsReady(false);
      const nextViewedIds = await fetchViewedMomentIds(momentIds);
      if (cancelled) return;
      setViewedMomentIds(nextViewedIds);
      setViewedMomentIdsReady(true);
    };
    void syncViewedMomentIds();
    return () => {
      cancelled = true;
    };
  }, [momentUsersWithContent]);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      const syncViewedMomentIds = async () => {
        const momentIds = momentUsersWithContent.flatMap((entry) => entry.moments.map((moment) => String(moment.id))).filter(Boolean);
        if (momentIds.length === 0) {
          if (!cancelled) {
            setViewedMomentIds(new Set());
            setViewedMomentIdsReady(true);
          }
          return;
        }
        if (!cancelled) setViewedMomentIdsReady(false);
        const nextViewedIds = await fetchViewedMomentIds(momentIds);
        if (cancelled) return;
        setViewedMomentIds(nextViewedIds);
        setViewedMomentIdsReady(true);
      };
      void syncViewedMomentIds();
      return () => {
        cancelled = true;
      };
    }, [momentUsersWithContent]),
  );

  const mapRowToMessage = useCallback(
    (row: MessageDatabaseRow) => mapCanonicalChatMessage(row, user?.id ?? ''),
    [user?.id],
  );

  const mapSystemRowToMessage = useCallback((row: SystemMessageRow): MessageType => {
    return {
      id: `system:${row.id}`,
      text: row.text,
      senderId: 'system',
      timestamp: new Date(row.created_at),
      type: 'system',
      reactions: [],
      status: 'read',
      deletedForAll: false,
      isSystem: true,
    };
  }, []);

  const linkReplies = useCallback((items: MessageType[], additionalTargets: MessageType[] = []) => {
    if (items.length === 0) return items;
    const map = new Map(additionalTargets.map((msg) => [msg.id, msg]));
    items.forEach((msg) => map.set(msg.id, msg));
    return items.map((msg) => {
      if (!msg.replyToId) return msg;
      const target = map.get(msg.replyToId);
      if (mutationHiddenIdsRef.current.has(msg.replyToId)) {
        return msg.replyTo ? { ...msg, replyTo: undefined } : msg;
      }
      if (!target || msg.replyTo === target) return msg;
      if (msg.replyTo && getChatMessageRevisionKey(msg.replyTo) === getChatMessageRevisionKey(target)) return msg;
      return { ...msg, replyTo: target };
    });
  }, []);

  const localThreadState = useChatThreadLocalState({
    rows: localObservedMessageRows,
    ownerUserId: user?.id,
    threadId: activePeerMessageUserId,
    hasLoadedLocal: hasLoadedLocalThreadRows,
    pageSize: PAGE_SIZE,
    currentMessages: isCurrentSendThread() ? messages : EMPTY_THREAD_MESSAGES,
    mapRow: localRowToChatMessage,
    mergeOfflineMediaIntoMessage,
    linkReplies,

    getMessageRevisionKey: getChatMessageRevisionKey,
  });
  const localThreadStateRef = useRef(localThreadState);
  localThreadStateRef.current = localThreadState;

  const localHydrationActionRefs = useRef<{
    fetchHiddenMessages: () => Promise<void>;
    fetchBlockStatus: () => Promise<void>;
    fetchPinnedMessages: () => Promise<void>;
    fetchMessages: () => Promise<void>;
  }>({
    fetchHiddenMessages: async () => {},
    fetchBlockStatus: async () => {},
    fetchPinnedMessages: async () => {},
    fetchMessages: async () => {},
  });

  useLayoutEffect(() => {
    const ownerUserId = user?.id;
    const peerId = activePeerMessageUserId;
    mutationHiddenIdsRef.current = new Set();
    if (!ownerUserId || !peerId) return;
    const hidden = mutationHiddenIdsRef.current;
    void ChatRepository.getMutationHiddenMessageIds(ownerUserId, peerId).then((ids) => {
      if (!isCurrentSendThread() || hidden !== mutationHiddenIdsRef.current) return;
      ids.forEach((id) => hidden.add(id));
      if (ids.length) setMessages((previous) => linkReplies(previous.filter((message) => !hidden.has(message.id))));
    }).catch(() => undefined);
    return subscribeChatMutationProjection(ownerUserId, ({ upserts, removals }) => {
      if (!isCurrentSendThread() || hidden !== mutationHiddenIdsRef.current) return;
      const removed = removals.filter((row) => row.threadId === peerId);
      const changed = upserts.filter((row) => row.thread_id === peerId);
      if (!removed.length && !changed.length) return;
      removed.forEach((row) => hidden.add(row.messageId));
      const projectedMessages = changed.filter((row) => !hidden.has(row.id))
        .map(localRowToChatMessage);
      const updatedById = new Map(projectedMessages.map((message) => [message.id, message]));
      setMessages((previous) => {
        if (!isCurrentSendThread()) return previous;
        const visiblePrevious = previous.filter((message) => !hidden.has(message.id));
        const next = linkReplies(mergeIncrementalThreadMessages(
          visiblePrevious,
          projectedMessages,
          ownerUserId,
        ));
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.info(`[chat][public-read] mutation-projection ${JSON.stringify({
            updates: projectedMessages.length,
            incomingUpdates: projectedMessages.filter((message) =>
              message.senderId === activePeerMessageUserId && !message.canonicalReceipt?.readAt,
            ).length,
            previousRows: visiblePrevious.length,
            nextRows: next.length,
          })}`);
        }
        return next;
      });
      setPinnedMessageMap((previous) => {
        let next = previous;
        for (const id of Object.keys(previous)) {
          if (!hidden.has(id) && !updatedById.has(id)) continue;
          if (next === previous) next = { ...previous };
          if (hidden.has(id)) delete next[id];
          else next[id] = updatedById.get(id)!;
        }
        return next;
      });
      const viewedIds = changed.filter((row) => row.is_view_once && !hidden.has(row.id)).map((row) => row.id);
      if (viewedIds.length) void syncViewOnceStatus(viewedIds);
    });
  }, [activePeerMessageUserId, isCurrentSendThread, linkReplies, syncViewOnceStatus, user?.id]);

  const hydrateCachedThreadMessages = useCallback(
    async (cached: CachedMessageType[]) => {
      if (!user?.id || !activePeerMessageUserId) return false;
      if (await ChatRepository.hasMutationBaseline(user.id).catch(() => true)) return false;
      const fenced = await ChatRepository.getMutationHiddenMessageIds(user.id, activePeerMessageUserId).catch(() => null);
      if (!fenced || !isCurrentSendThread()) return false;
      const hidden = new Set([...fenced, ...mutationHiddenIdsRef.current]);
      const hydrated = linkReplies(
        deserializeCachedMessages(canonicalThreadSnapshot(cached), undefined, user.id)
          .filter((message) => !hidden.has(message.id))
          .map((message) => message.replyToId && hidden.has(message.replyToId) ? { ...message, replyTo: undefined } : message),
      );
      if (hydrated.length === 0) {
        return false;
      }
      setMessages((prev) => (prev.length === 0 ? hydrated : prev));
      setMessagesLoaded(true);
      setThreadBootstrapSettled(true);
      setHasMore(hydrated.length >= PAGE_SIZE);
      setOldestTimestamp(hydrated[0]?.timestamp ?? null);
      return true;
    },
    [activePeerMessageUserId, isCurrentSendThread, linkReplies, user?.id],
  );

  useLayoutEffect(() => {
    const localSnapshot = localThreadStateRef.current;
    if (!user?.id || !activePeerMessageUserId) return;
    if (!isScreenFocusedRef.current) return;
    if (!localSnapshot.mergedMessages || localSnapshot.mergedMessages.length === 0) return;
    if (!localSnapshot.revision) return;

    const localKey = `${user.id}:${activePeerMessageUserId}`;
    const applyRevision = `${localKey}:${remoteMessagesChecked ? 'remote' : 'local'}:${localSnapshot.revision}`;
    if (chatThreadLocalAppliedRevisionRef.current === applyRevision) return;
    chatThreadLocalAppliedRevisionRef.current = applyRevision;
    const isFirstLocalApply = chatThreadLocalLoadedKeyRef.current !== localKey;
    const hasMessageChanges = messagesRef.current !== localSnapshot.mergedMessages;
    if (isFirstLocalApply) {
      chatThreadLocalLoadedKeyRef.current = localKey;
    }

    if (isFirstLocalApply || hasMessageChanges) {
      if (__DEV__) {
        console.log('[chat][thread][local] observer-apply', {
          messageCount: localSnapshot.mergedMessages.length,
          hasMore: localSnapshot.hasMore,
          remoteMessagesChecked,
        });
      }
    }

    if (hasMessageChanges) {
      setMessages((prev) => {
        const prevKey = prev.map(getChatMessageRevisionKey).join("|");
        const nextKey = localSnapshot.mergedMessages!
          .map(getChatMessageRevisionKey)
          .join("|");
        return prevKey === nextKey ? prev : localSnapshot.mergedMessages!;
      });
    }
    const localViewOnceIds = localSnapshot.mergedMessages
      .filter((message) => message.isViewOnce)
      .map((message) => message.id);
    if (localViewOnceIds.length > 0) {
      void hydrateLocalViewOnceStatus(localViewOnceIds);
    }
    setMessagesLoaded((prev) => (prev ? prev : true));
    setThreadBootstrapSettled((prev) => (prev ? prev : true));
    if (!remoteMessagesChecked) {
      setHasMore((prev) => (prev === localSnapshot.hasMore ? prev : localSnapshot.hasMore));
    }
    setOldestTimestamp((prev) => {
      const prevTime = prev?.getTime() ?? null;
      const nextTime = localSnapshot.oldestTimestamp?.getTime() ?? null;
      return prevTime === nextTime ? prev : localSnapshot.oldestTimestamp;
    });
  }, [
    activePeerMessageUserId,
    localThreadState.revision,
    remoteMessagesChecked,
    hydrateLocalViewOnceStatus,
    user?.id,
  ]);

  useLayoutEffect(() => {
    if (!chatThreadCacheKey) return;
    if (!warmThreadSnapshot || warmThreadSnapshot.length === 0) return;
    chatThreadCacheLoadedKeyRef.current = chatThreadCacheKey;
    void hydrateCachedThreadMessages(warmThreadSnapshot);
  }, [chatThreadCacheKey, hydrateCachedThreadMessages, warmThreadSnapshot]);

  useEffect(() => {
    if (!chatThreadCacheKey) return;
    if (chatThreadCacheLoadedKeyRef.current === chatThreadCacheKey) return;
    chatThreadCacheLoadedKeyRef.current = chatThreadCacheKey;

    let cancelled = false;
    (async () => {
      const cached =
        (await readOfflineSnapshot<CachedMessageType[]>(chatThreadCacheKey)) ??
        (user?.id && conversationId
          ? await migrateLegacyChatThreadSnapshot<CachedMessageType[]>(user.id, conversationId)
          : null);
      if (cancelled || !cached) return;
      void hydrateCachedThreadMessages(cached);
    })();

    return () => {
      cancelled = true;
    };
  }, [chatThreadCacheKey, conversationId, hydrateCachedThreadMessages, user?.id]);

  useEffect(() => {
    if (!chatThreadCacheKey) return;
    if (!messagesLoaded) return;
    void writeOfflineSnapshot(chatThreadCacheKey, serializeCachedMessages(canonicalThreadSnapshot(messages)));
  }, [chatThreadCacheKey, messages, messagesLoaded]);

  // Media is cached only when opened. Expo Image handles lightweight bubble
  // caching; eager full-thread downloads waste bandwidth and duplicate signed URLs.

  const fetchPinnedMessages = useCallback(async () => {
    if (!user?.id || !conversationId) return;
    const { data, error } = await supabase
      .from('message_pins')
      .select('message_id')
      .eq('user_id', user.id)
      .eq('peer_id', conversationId);
    if (error) {
      console.log('[chat] fetch pinned messages error', error);
      return;
    }
    const ids = (data || []).map((row: { message_id: string }) => row.message_id);
    updatePinnedMessageIds(ids);
    if (ids.length === 0) {
      setPinnedMessageMap({});
      return;
    }
    const { data: messageRows, error: messageError } = await supabase
      .from('messages')
      .select(MESSAGE_SELECT_FIELDS)
      .in('id', ids);
    if (messageError) {
      console.log('[chat] fetch pinned message rows error', messageError);
      return;
    }
    const mapped = linkReplies(
      (messageRows || []).map((row: MessageDatabaseRow) => mapRowToMessage(row))
    );
    setPinnedMessageMap((prev) => {
      const next: Record<string, MessageType> = { ...prev };
      const idSet = new Set(ids);
      Object.keys(next).forEach((id) => {
        if (!idSet.has(id)) delete next[id];
      });
      mapped.forEach((msg) => {
        next[msg.id] = msg;
      });
      return next;
    });
  }, [conversationId, linkReplies, mapRowToMessage, updatePinnedMessageIds, user?.id]);

  const fetchCanonicalRealtimeMessageRow = useCallback(async (row: MessageDatabaseRow, dispatch: ChatOutboxDispatch) => {
    const requiresCanonicalHydration = Boolean(
      row?.id &&
        (
          row.recipient_delivered_at ||
          row.recipient_read_at ||
          row.is_view_once ||
          row.encrypted_media ||
          row.storage_path ||
          row.message_type === 'image' ||
          row.message_type === 'video' ||
          row.message_type === 'document'
        )
    );
    if (!requiresCanonicalHydration) {
      return row;
    }
    const { data, error } = await selectWithCanonicalReceipts(MESSAGE_SELECT_FIELDS, (fields) => dispatch.client
      .from('messages')
      .select(fields)
      .eq('id', row.id)
      .maybeSingle());
    if (error) {
      console.log('[chat] canonical realtime hydration error', error);
    }
    return (data as unknown as MessageDatabaseRow | null) ?? {
      ...row,
      recipient_delivered_at: null,
      recipient_read_at: null,
    };
  }, []);

  const locationViewerMessage = useMemo(() => {
    if (!locationViewerMessageId) return null;
    return renderedMessages.find((msg) => msg.id === locationViewerMessageId) ?? null;
  }, [locationViewerMessageId, renderedMessages]);
  const shouldTickLocationViewer = Boolean(
    locationModalVisible &&
      locationViewerMessage?.location?.live &&
      locationViewerMessage.location.expiresAt &&
      locationViewerMessage.location.expiresAt.getTime() > nowTick,
  );
  useEffect(() => {
    if (!peerLastSeen) return;
    const interval = setInterval(() => setNowTick(Date.now()), 30000);
    return () => clearInterval(interval);
  }, [peerLastSeen]);

  useEffect(() => {
    if (!shouldTickLocationViewer) return;
    const interval = setInterval(() => {
      setNowTick(Date.now());
    }, 30000);
    return () => clearInterval(interval);
  }, [shouldTickLocationViewer]);

  const fetchNearbyPlaces = useCallback(
    async (coords: { lat: number; lng: number }) => {
      if (!hasPlacesKey) return;
      setPlacesLoading(true);
      try {
        const params = new URLSearchParams({
          key: GOOGLE_MAPS_WEB_API_KEY ?? '',
          location: `${coords.lat},${coords.lng}`,
          radius: '1500',
          type: 'point_of_interest',
        });
        const res = await fetch(`https://maps.googleapis.com/maps/api/place/nearbysearch/json?${params.toString()}`);
        const json = await res.json();
        if (!Array.isArray(json?.results)) {
          setNearbyPlaces([]);
          return;
        }
        const mapped: PlaceResult[] = json.results.slice(0, 10).map((result: any) => ({
          id: result.place_id,
          name: result.name,
          address: result.vicinity || result.formatted_address || null,
          lat: result.geometry?.location?.lat,
          lng: result.geometry?.location?.lng,
        })).filter((place: PlaceResult) => typeof place.lat === 'number' && typeof place.lng === 'number');
        setNearbyPlaces(mapped);
      } catch (error) {
        console.log('[chat] nearby places error', error);
      } finally {
        setPlacesLoading(false);
      }
    },
    [hasPlacesKey]
  );

  const fetchPlaceSuggestions = useCallback(
    async (query: string, coords?: { lat: number; lng: number } | null) => {
      if (!hasPlacesKey || !query.trim()) return;
      setSearchLoading(true);
      try {
        const params = new URLSearchParams({
          key: GOOGLE_MAPS_WEB_API_KEY ?? '',
          input: query,
          types: 'establishment',
        });
        if (coords) {
          params.set('location', `${coords.lat},${coords.lng}`);
          params.set('radius', '8000');
        }
        const res = await fetch(`https://maps.googleapis.com/maps/api/place/autocomplete/json?${params.toString()}`);
        const json = await res.json();
        if (!Array.isArray(json?.predictions)) {
          setLocationSuggestions([]);
          return;
        }
        const mapped: PlaceSuggestion[] = json.predictions.slice(0, 6).map((prediction: any) => ({
          id: prediction.place_id,
          primary: prediction.structured_formatting?.main_text || prediction.description,
          secondary: prediction.structured_formatting?.secondary_text || null,
        }));
        setLocationSuggestions(mapped);
      } catch (error) {
        console.log('[chat] place suggestions error', error);
      } finally {
        setSearchLoading(false);
      }
    },
    [hasPlacesKey]
  );

  const fetchPlaceDetails = useCallback(
    async (placeId: string) => {
      if (!hasPlacesKey || !placeId) return null;
      try {
        const params = new URLSearchParams({
          key: GOOGLE_MAPS_WEB_API_KEY ?? '',
          place_id: placeId,
          fields: 'geometry,name,formatted_address',
        });
        const res = await fetch(`https://maps.googleapis.com/maps/api/place/details/json?${params.toString()}`);
        const json = await res.json();
        const details = json?.result;
        if (!details?.geometry?.location) return null;
        return {
          id: placeId,
          name: details.name || 'Selected place',
          address: details.formatted_address || null,
          lat: details.geometry.location.lat,
          lng: details.geometry.location.lng,
        } as PlaceResult;
      } catch (error) {
        console.log('[chat] place details error', error);
        return null;
      }
    },
    [hasPlacesKey]
  );

  const selectPlace = useCallback((place: PlaceResult) => {
    suppressSuggestionRef.current = true;
    setSelectedPlace(place);
    setLocationSearchQuery(place.name);
    setLocationSuggestions([]);
    setLocationError(null);
  }, []);

  const handleSuggestionPress = useCallback(
    async (suggestion: PlaceSuggestion) => {
      const details = await fetchPlaceDetails(suggestion.id);
      if (!details) return;
      selectPlace(details);
    },
    [fetchPlaceDetails, selectPlace]
  );

  const handleMapPress = useCallback(
    async (event: any) => {
      const { latitude, longitude } = event.nativeEvent.coordinate || {};
      if (typeof latitude !== 'number' || typeof longitude !== 'number') return;
      let label = 'Pinned location';
      let address: string | null = null;
      if (locationStatus === 'granted') {
        try {
          const [place] = await Location.reverseGeocodeAsync({ latitude, longitude });
          const street = [place?.streetNumber, place?.street].filter(Boolean).join(' ');
          label = place?.name || street || place?.city || label;
          address = [street, place?.city, place?.region].filter(Boolean).join(', ') || null;
        } catch (error) {
          console.log('[chat] reverse geocode error', error);
        }
      }
      selectPlace({
        id: `pin-${Date.now()}`,
        name: label,
        address,
        lat: latitude,
        lng: longitude,
      });
    },
    [locationStatus, selectPlace]
  );

  const handleOpenDatePlanner = useCallback(() => {
    if (!canPlanDate) {
      Alert.alert('Suggest a date', datePlanUnlockReason);
      return;
    }
    const defaultPick = recommendedDatePicks[0];
    setDatePlannerMode('new');
    setDatePlannerParentPlanId(null);
    setDatePlannerBaselineInvite(null);
    setDatePlannerTab(defaultPick ? 'picks' : hasPlacesKey ? 'search' : 'preferred');
    setDateSearchQuery('');
    setDateSuggestions([]);
    setDateNote('');
    setDatePickerMode(null);
    setDateSelectedPlace(
      defaultPick
        ? {
            ...defaultPick,
            badges: [...defaultPick.badges],
          }
        : null,
    );
    setDatePlannerVisible(true);
  }, [canPlanDate, datePlanUnlockReason, hasPlacesKey, recommendedDatePicks]);

  const openDatePlannerUnlocked = useCallback(() => {
    const defaultPick = recommendedDatePicks[0];
    setDatePlannerMode('new');
    setDatePlannerParentPlanId(null);
    setDatePlannerBaselineInvite(null);
    setDatePlannerTab(defaultPick ? 'picks' : hasPlacesKey ? 'search' : 'preferred');
    setDateSearchQuery('');
    setDateSuggestions([]);
    setDateNote('');
    setDatePickerMode(null);
    setDateSelectedPlace(
      defaultPick
        ? {
            ...defaultPick,
            badges: [...defaultPick.badges],
          }
        : null,
    );
    setDatePlannerVisible(true);
  }, [hasPlacesKey, recommendedDatePicks]);

  const openCounterDatePlanner = useCallback(
    (invite: MessageType['dateInvite'], mode: Extract<DatePlannerMode, 'counter_time' | 'counter_place' | 'counter_both'>) => {
      if (!invite?.planId) return;
      const draft = createDatePlanDraftFromInvite({ invite, mode });
      setDatePlannerMode(draft.mode);
      setDatePlannerParentPlanId(draft.parentPlanId);
      setDatePlannerBaselineInvite(draft.baselineInvite);
      setDateNote(draft.note);
      setDateSuggestions([]);
      setDateSearchQuery('');
      setDatePickerMode(null);
      setDatePlannerDate(draft.plannerDate);
      setDateSelectedPlace(draft.selectedPlace);
      setDatePlannerTab(draft.plannerTab);
      setDatePlannerVisible(true);
    },
    [],
  );
  const handleSuggestAnotherTime = useCallback((invite: MessageType['dateInvite']) => {
    openCounterDatePlanner(invite, 'counter_time');
  }, [openCounterDatePlanner]);
  const handleSuggestAnotherPlace = useCallback((invite: MessageType['dateInvite']) => {
    openCounterDatePlanner(invite, 'counter_place');
  }, [openCounterDatePlanner]);
  const handleSuggestBoth = useCallback((invite: MessageType['dateInvite']) => {
    openCounterDatePlanner(invite, 'counter_both');
  }, [openCounterDatePlanner]);

  const openRescheduleDatePlanner = useCallback((invite: MessageType['dateInvite']) => {
    if (!invite?.planId) return;
    const draft = createDatePlanDraftFromInvite({ invite, mode: 'reschedule' });
    setDatePlannerMode(draft.mode);
    setDatePlannerParentPlanId(draft.parentPlanId);
    setDatePlannerBaselineInvite(draft.baselineInvite);
    setDateNote(draft.note);
    setDateSuggestions([]);
    setDateSearchQuery('');
    setDatePickerMode(null);
    setDatePlannerDate(draft.plannerDate);
    setDateSelectedPlace(draft.selectedPlace);
    setDatePlannerTab(draft.plannerTab);
    setDatePlannerVisible(true);
  }, []);

  const handleCloseDatePlanner = useCallback(() => {
    Keyboard.dismiss();
    setDatePickerMode(null);
    setDatePlannerMode('new');
    setDatePlannerParentPlanId(null);
    setDatePlannerBaselineInvite(null);
    setDatePlannerVisible(false);
  }, []);

  const handleDatePickerChange = useCallback(
    (_event: DateTimePickerChangeEvent, selected: Date) => {
      if (Platform.OS !== 'ios') {
        setDatePickerMode(null);
      }
      setDatePlannerDate((prev) => {
        const next = new Date(prev);
        if (datePickerMode === 'date') {
          next.setFullYear(selected.getFullYear(), selected.getMonth(), selected.getDate());
        } else {
          next.setHours(selected.getHours(), selected.getMinutes(), 0, 0);
        }
        return next;
      });
    },
    [datePickerMode],
  );

  const selectDatePlace = useCallback((place: DatePlaceOption) => {
    suppressDateSuggestionRef.current = true;
    setDateSelectedPlace(place);
    setDateSearchQuery(place.name);
    setDateSuggestions([]);
  }, []);

  const handleDateSuggestionPress = useCallback(
    async (suggestion: PlaceSuggestion) => {
      const details = await fetchPlaceDetails(suggestion.id);
      if (!details) return;
      selectDatePlace({
        ...details,
        source: 'search',
      });
    },
    [fetchPlaceDetails, selectDatePlace],
  );

  const seedPreferredAreaSearch = useCallback(() => {
    if (!peerLocationLabel) return;
    setDatePlannerTab('search');
    setDateSearchQuery(`${peerLocationLabel} restaurant`);
    setDateSuggestions([]);
  }, [peerLocationLabel]);

  const sendDateInvitation = useCallback(async () => {
    if (!dateSelectedPlace || !user?.id || !conversationId || isBlockedByMe || isChatBlocked || dateSending) {
      return;
    }
    if (!requireChatTransport('Sending a date suggestion')) return;
    const scheduledFor = datePlannerDate;
    if (scheduledFor.getTime() <= Date.now()) {
      Alert.alert('Suggest a date', 'Choose a future time for the suggestion.');
      return;
    }
    let responseKind: DatePlanResponseKind = 'initial';
    if (datePlannerParentPlanId && datePlannerBaselineInvite) {
      const resolvedResponseKind = resolveDatePlanResponseKind({
        baselineInvite: datePlannerBaselineInvite,
        scheduledFor,
        selectedPlace: dateSelectedPlace,
      });
      if (!resolvedResponseKind) {
        Alert.alert(
          datePlannerMode === 'reschedule' ? 'Reschedule date' : 'Update suggestion',
          'Change the time, the place, or both before sending the update.',
        );
        return;
      }
      responseKind = resolvedResponseKind;
    }
    setDateSending(true);
    const tempId = `temp-date-${createChatAttachmentId()}`;
    const text = buildDateInvitePayload({
      parentPlanId: datePlannerParentPlanId,
      scheduledFor,
      place: dateSelectedPlace,
      note: dateNote,
      responseKind,
    });
    const dateInvite = parseDateInviteMessage(text);
    setMessages((prev) => [
      ...prev,
      {
        id: tempId,
        text,
        senderId: user.id,
        timestamp: new Date(),
        type: 'date_plan',
        reactions: [],
        status: 'sending',
        dateInvite: dateInvite ?? undefined,
        replyToId: replyingTo?.id ?? null,
        replyTo: replyingTo || undefined,
      },
    ]);
    setReplyingTo(null);
    try {
      if (!peerProfile?.id) {
        throw new Error('Unable to resolve the person you are chatting with.');
      }
      const { data: sendData, error: sendError } = await ChatThreadRemoteService.sendDatePlan({
        recipientProfileId: peerProfile.id,
        scheduledForIso: scheduledFor.toISOString(),
        placeName: dateSelectedPlace.name,
        placeAddress: dateSelectedPlace.address ?? null,
        placeSource: dateSelectedPlace.source,
        placeBadges: dateSelectedPlace.badges ?? [],
        placeSummary: dateSelectedPlace.summary ?? null,
        city: dateSelectedPlace.city ?? null,
        lat: dateSelectedPlace.lat,
        lng: dateSelectedPlace.lng,
        note: dateNote.trim() || null,
        venueId: dateSelectedPlace.venueId ?? null,
        parentPlanId: datePlannerParentPlanId,
        responseKind,
        replyToMessageId: replyingTo?.id ?? null,
      });
      const created = sendData?.[0];
      if (sendError || !created?.message_id) {
        console.log('[chat] send date invitation error', sendError);
        setMessages((prev) => prev.filter((message) => message.id !== tempId));
        Alert.alert('Suggest a date', sendError?.message || 'Unable to send the suggestion right now.');
        return;
      }
      const { data: messageData, error: messageError } = await supabase
        .from('messages')
        .select(MESSAGE_SELECT_FIELDS)
        .eq('id', created.message_id)
        .single();
      if (messageError || !messageData) {
        console.log('[chat] fetch created date message error', messageError);
        setMessages((prev) => prev.filter((message) => message.id !== tempId));
        Alert.alert('Suggest a date', 'The suggestion was created, but chat could not refresh it yet.');
        return;
      }
      setMessages((prev) =>
        linkReplies(prev.map((message) => (message.id === tempId ? mapRowToMessage(messageData as MessageDatabaseRow) : message))),
      );
      handleCloseDatePlanner();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } catch (error) {
      console.log('[chat] unexpected date invitation error', error);
      setMessages((prev) => prev.filter((message) => message.id !== tempId));
      Alert.alert('Suggest a date', error instanceof Error ? error.message : 'Unable to send the suggestion right now.');
    } finally {
      setDateSending(false);
    }
  }, [dateNote, datePlannerBaselineInvite, datePlannerDate, datePlannerMode, datePlannerParentPlanId, dateSelectedPlace, dateSending, handleCloseDatePlanner, isBlockedByMe, isChatBlocked, linkReplies, mapRowToMessage, peerProfile?.id, replyingTo, requireChatTransport, user?.id]);

  const handleAcceptDatePlan = useCallback(async (planId: string) => {
    if (datePlanActionId === planId) return;
    if (!requireChatTransport('Accepting a date suggestion')) return;
    setDatePlanActionId(planId);
    try {
      const { error } = await ChatThreadRemoteService.acceptDatePlan({
        planId,
      });
      if (error) {
        console.log('[chat] accept date plan error', error);
        Alert.alert('Date suggestion', error.message || 'Unable to accept this suggestion right now.');
        return;
      }
      await refreshDatePlan(planId);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } finally {
      setDatePlanActionId((current) => (current === planId ? null : current));
    }
  }, [datePlanActionId, refreshDatePlan, requireChatTransport]);

  const handleCancelDatePlan = useCallback(async (planId: string) => {
    if (datePlanActionId === planId) return;
    if (!requireChatTransport('Cancelling a date suggestion')) return;
    setDatePlanActionId(planId);
    try {
      const { error } = await ChatThreadRemoteService.cancelDatePlan({
        planId,
      });
      if (error) {
        console.log('[chat] cancel date plan error', error);
        Alert.alert('Date suggestion', error.message || 'Unable to cancel this plan right now.');
        return;
      }
      await refreshDatePlan(planId);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } finally {
      setDatePlanActionId((current) => (current === planId ? null : current));
    }
  }, [datePlanActionId, refreshDatePlan, requireChatTransport]);

  const handleRequestDatePlanConcierge = useCallback((planId: string) => {
    setDatePlanConciergePlanId(planId);
    setDatePlanConciergeSelections([]);
    setDatePlanConciergeNote('');
    setDatePlanConciergeVisible(true);
  }, []);

  const handleAddDatePlanToCalendar = useCallback(async (invite: MessageType['dateInvite']) => {
    if (!invite) return;
    if (Platform.OS === 'web') {
      Alert.alert('Add to Calendar', 'Calendar saving is available in the iOS and Android app.');
      return;
    }

    const actionId = invite.planId ?? `${invite.placeName}-${invite.scheduledFor.toISOString()}`;

    try {
      setDatePlanCalendarActionId(actionId);

      const startDate = new Date(invite.scheduledFor);
      const endDate = new Date(startDate);
      endDate.setHours(endDate.getHours() + 2);

      const noteParts = [
        invite.summary?.trim() || null,
        invite.note?.trim() ? `Note: ${invite.note.trim()}` : null,
        invite.mapLink ? `Maps: ${invite.mapLink}` : null,
      ].filter(Boolean);

      const result = await Calendar.createEventInCalendarAsync({
        title: userName ? `Date with ${userName}` : 'Betweener date plan',
        startDate,
        endDate,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        location: invite.placeAddress || invite.placeName,
        notes: noteParts.length ? noteParts.join('\n\n') : undefined,
        url: invite.mapLink ?? undefined,
      });

      if (result.action === Calendar.CalendarDialogResultActions.saved || result.action === Calendar.CalendarDialogResultActions.done) {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      }
    } catch (error: any) {
      console.log('[chat] add date plan to calendar error', error);
      Alert.alert('Add to Calendar', error?.message || 'Unable to open your calendar right now.');
    } finally {
      setDatePlanCalendarActionId(null);
    }
  }, [userName]);

  const handleCloseDatePlanConcierge = useCallback(() => {
    setDatePlanConciergeVisible(false);
    setDatePlanConciergePlanId(null);
    setDatePlanConciergeSelections([]);
    setDatePlanConciergeNote('');
  }, []);

  const toggleDatePlanConciergeSelection = useCallback((optionId: string) => {
    setDatePlanConciergeSelections((prev) =>
      prev.includes(optionId) ? prev.filter((value) => value !== optionId) : [...prev, optionId],
    );
  }, []);

  const submitDatePlanConciergeRequest = useCallback(async () => {
    const planId = datePlanConciergePlanId;
    if (!planId) return;
    if (datePlanActionId === planId) return;
    if (datePlanConciergeSelections.length === 0 && !datePlanConciergeNote.trim()) {
      Alert.alert('Betweener help', 'Choose at least one way Betweener can help or add a short note.');
      return;
    }
    if (!requireChatTransport('Requesting Betweener help')) return;
    setDatePlanActionId(planId);
    try {
      const selectedLabels = CONCIERGE_SERVICE_OPTIONS.filter((option) =>
        datePlanConciergeSelections.includes(option.id),
      ).map((option) => option.title);
      const conciergeBrief = [
        selectedLabels.length > 0 ? `Services: ${selectedLabels.join(', ')}` : null,
        datePlanConciergeNote.trim() ? `Member note: ${datePlanConciergeNote.trim()}` : null,
      ]
        .filter(Boolean)
        .join('\n');

      const { error } = await ChatThreadRemoteService.requestDatePlanConcierge({
        planId,
        note: conciergeBrief || null,
      });
      if (error) {
        console.log('[chat] concierge request error', error);
        Alert.alert('Betweener help', error.message || 'Unable to ask Betweener to help right now.');
        return;
      }
      await refreshDatePlan(planId);
      handleCloseDatePlanConcierge();
      Alert.alert('Betweener help', 'The Betweener team has been notified to help plan this date.');
    } finally {
      setDatePlanActionId((current) => (current === planId ? null : current));
    }
  }, [datePlanActionId, datePlanConciergeNote, datePlanConciergePlanId, datePlanConciergeSelections, handleCloseDatePlanConcierge, refreshDatePlan, requireChatTransport]);

  useEffect(() => {
    if (!(locationModalVisible || datePlannerVisible) || currentCoords) return;
    let isActive = true;
    const init = async () => {
      setLocationLoading(true);
      setLocationError(null);
      try {
        const permission = await Location.requestForegroundPermissionsAsync();
        if (!isActive) return;
        setLocationStatus(permission.status);
        if (permission.status !== 'granted') {
          setLocationError('Enable location to show nearby places.');
          showOpenSettingsPrompt(
            'Location access',
            'Turn on location access in Settings so Betweener can show nearby places and share your location.',
          );
          return;
        }
        const position = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
        if (!isActive) return;
        const coords = { lat: position.coords.latitude, lng: position.coords.longitude };
        setCurrentCoords(coords);
        if (locationModalVisible && !selectedPlace) {
          let label = 'Current location';
          let address: string | null = null;
          try {
            const [place] = await Location.reverseGeocodeAsync({
              latitude: coords.lat,
              longitude: coords.lng,
            });
            const street = [place?.streetNumber, place?.street].filter(Boolean).join(' ');
            label = place?.name || street || place?.city || label;
            address = [street, place?.city, place?.region].filter(Boolean).join(', ') || null;
          } catch (error) {
            console.log('[chat] reverse geocode error', error);
          }
          setSelectedPlace({
            id: 'current',
            name: label,
            address,
            lat: coords.lat,
            lng: coords.lng,
          });
        }
      } catch (error) {
        console.log('[chat] location init error', error);
        setLocationError('Unable to fetch your location.');
      } finally {
        setLocationLoading(false);
      }
    };
    void init();
    return () => {
      isActive = false;
    };
  }, [currentCoords, datePlannerVisible, locationModalVisible, selectedPlace]);

  useEffect(() => {
    if (!(locationModalVisible || datePlannerVisible) || !currentCoords) return;
    void fetchNearbyPlaces(currentCoords);
  }, [currentCoords, datePlannerVisible, fetchNearbyPlaces, locationModalVisible]);

  useEffect(() => {
    if (!locationModalVisible) return;
    const query = locationSearchQuery.trim();
    if (suppressSuggestionRef.current) {
      suppressSuggestionRef.current = false;
      setLocationSuggestions([]);
      return;
    }
    if (query.length < 2) {
      setLocationSuggestions([]);
      return;
    }
    const timer = setTimeout(() => {
      void fetchPlaceSuggestions(query, currentCoords);
    }, 350);
    return () => clearTimeout(timer);
  }, [currentCoords, fetchPlaceSuggestions, locationModalVisible, locationSearchQuery]);

  useEffect(() => {
    if (!datePlannerVisible) return;
    const query = dateSearchQuery.trim();
    if (suppressDateSuggestionRef.current) {
      suppressDateSuggestionRef.current = false;
      setDateSuggestions([]);
      return;
    }
    if (query.length < 2) {
      setDateSuggestions([]);
      return;
    }
    const timer = setTimeout(async () => {
      if (!hasPlacesKey) return;
      setSearchLoading(true);
      try {
        const params = new URLSearchParams({
          key: GOOGLE_MAPS_WEB_API_KEY ?? '',
          input: query,
          types: 'establishment',
        });
        if (currentCoords) {
          params.set('location', `${currentCoords.lat},${currentCoords.lng}`);
          params.set('radius', '8000');
        }
        const res = await fetch(`https://maps.googleapis.com/maps/api/place/autocomplete/json?${params.toString()}`);
        const json = await res.json();
        const mapped: PlaceSuggestion[] = Array.isArray(json?.predictions)
          ? json.predictions.slice(0, 6).map((prediction: any) => ({
              id: prediction.place_id,
              primary: prediction.structured_formatting?.main_text || prediction.description,
              secondary: prediction.structured_formatting?.secondary_text || null,
            }))
          : [];
        setDateSuggestions(mapped);
      } catch (error) {
        console.log('[chat] date place suggestions error', error);
      } finally {
        setSearchLoading(false);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [currentCoords, datePlannerVisible, dateSearchQuery, hasPlacesKey]);

  useEffect(() => {
    if (!selectedPlace) return;
    const region: Region = {
      latitude: selectedPlace.lat,
      longitude: selectedPlace.lng,
      latitudeDelta: 0.012,
      longitudeDelta: 0.012,
    };
    mapRef.current?.animateToRegion(region, 350);
  }, [selectedPlace]);

  const mapInitialRegion = useMemo<Region>(() => {
    if (selectedPlace) {
      return {
        latitude: selectedPlace.lat,
        longitude: selectedPlace.lng,
        latitudeDelta: 0.012,
        longitudeDelta: 0.012,
      };
    }
    if (currentCoords) {
      return {
        latitude: currentCoords.lat,
        longitude: currentCoords.lng,
        latitudeDelta: 0.02,
        longitudeDelta: 0.02,
      };
    }
    return {
      latitude: 0,
      longitude: 0,
      latitudeDelta: 60,
      longitudeDelta: 60,
    };
  }, [currentCoords, selectedPlace]);

  const ensureOwnKeypair = useCallback(async () => {
    if (!user?.id || !chatTransportReady || !networkReady) return null;
    const keypair = await getOrCreateDeviceKeypair();
    const { data, error } = await supabase
      .from('profiles')
      .select('public_key')
      .eq('user_id', user.id)
      .maybeSingle();
    if (error) {
      console.log('[chat] fetch own public key error', error);
    }
    if (!data?.public_key || data.public_key !== keypair.publicKeyB64) {
      const { error: updateError } = await supabase
        .from('profiles')
        .update({ public_key: keypair.publicKeyB64 })
        .eq('user_id', user.id);
      if (updateError) {
        console.log('[chat] update public key error', updateError);
      }
    }
    return keypair;
  }, [chatTransportReady, networkReady, user?.id]);

  const fetchPeerPublicKey = useCallback(async () => {
    if (!conversationId || !chatTransportReady || !networkReady) return null;
    const { data, error } = await supabase
      .from('profiles')
      .select('public_key')
      .eq('user_id', conversationId)
      .maybeSingle();
    if (error) {
      console.log('[chat] fetch peer public key error', error);
      return null;
    }
    return data?.public_key ?? null;
  }, [chatTransportReady, conversationId, networkReady]);

  const ensureViewOnceKeys = useCallback(async () => {
    if (!user?.id || !conversationId) return null;
    const keypair = await ensureOwnKeypair();
    if (!keypair?.publicKeyB64) {
      Alert.alert('View once unavailable', 'Your secure keys could not be created.');
      return null;
    }
    const recipientPublicKey = await fetchPeerPublicKey();
    if (!recipientPublicKey) {
      Alert.alert(
        'View once unavailable',
        'The other user has not enabled secure media yet. Ask them to open the app once.'
      );
      return null;
    }
    return { keypair, recipientPublicKey };
  }, [conversationId, ensureOwnKeypair, fetchPeerPublicKey, user?.id]);

  const sendEncryptedMediaAttachment = useCallback(async ({
    uri,
    fileName,
    contentType,
    kind,
  }: {
    uri: string;
    fileName: string;
    contentType: string;
    kind: 'image' | 'video';
  }) => {
    if (isChatBlocked) {
      console.log('[chat][view-once-send] blocked', {
        kind,
        isBlockedByMe,
        isChatBlocked,
      });
      Alert.alert('Messaging unavailable', isBlockedByMe ? 'Unblock to send messages.' : 'You can\'t message this user.');
      return;
    }
    if (!user?.id || !conversationId || !isCurrentSendThread()) {
      console.log('[chat][view-once-send] missing-user-or-conversation', {
        kind,
        hasUserId: Boolean(user?.id),
        hasConversationId: Boolean(conversationId),
      });
      return;
    }
    const startedAt = Date.now();
    console.log('[chat][view-once-send] start', {
      kind,
      userId: user.id,
      conversationId,
      activePeerMessageUserId,
      fileName,
      contentType,
      replyingToId: replyingTo?.id ?? null,
    });

    const keys = await ensureViewOnceKeys();
    if (!keys || !isCurrentSendThread()) {
      console.log('[chat][view-once-send] keys-unavailable', {
        kind,
        userId: user.id,
        conversationId,
        durationMs: Date.now() - startedAt,
      });
      return;
    }
    const { keypair, recipientPublicKey } = keys;
    console.log('[chat][view-once-send] keys-ready', {
      kind,
      hasSenderPublicKey: Boolean(keypair.publicKeyB64),
      hasRecipientPublicKey: Boolean(recipientPublicKey),
      durationMs: Date.now() - startedAt,
    });

    const tempId = `temp-viewonce-${createChatAttachmentId()}`;
    const clientMessageId = tempId;
    const attachmentId = createChatAttachmentId();
    const replyToMessage = replyingTo || undefined;
    const optimisticBase = createViewOnceOptimisticMessage({
      id: tempId,
      senderId: user.id,
      kind,
      replyTo: replyToMessage,
    });

    let encryptedLocalUri: string | null = null;
    // Once enqueue starts, its outcome can be uncertain even if the caller
    // observes an error. A committed outbox row may still reference this file.
    let enqueueMayHaveStarted = false;
    try {
      const prepared = await prepareDurableViewOnceAttachment({
        kind,
        uri,
        fileName,
        contentType,
        receiverPublicKey: recipientPublicKey,
        imageLimitBytes: CHAT_ATTACHMENT_LIMITS.imageBytes - ENCRYPTED_MEDIA_OVERHEAD_BYTES,
        videoLimitBytes: CHAT_ATTACHMENT_LIMITS.viewOnceVideoBytes,
        getFileSize: async (sourceUri) => {
          const fileInfo = await FileSystem.getInfoAsync(sourceUri);
          return fileInfo.exists && 'size' in fileInfo && typeof fileInfo.size === 'number' ? fileInfo.size : 0;
        },
        readBytes: async (sourceUri) => new Uint8Array(await (await fetch(sourceUri)).arrayBuffer()),
        encrypt: async ({ plainBytes, receiverPublicKey }) => encryptMediaBytes({
          plainBytes,
          senderKeypair: keypair,
          receiverPublicKeyB64: receiverPublicKey,
        }),
        persistCiphertext: ({ bytes, fileName: encryptedFileName }) =>
          stageEncryptedOfflineChatUpload(user.id, bytes, encryptedFileName),
      });
      encryptedLocalUri = prepared.encryptedLocalUri;
      if (!isCurrentSendThread()) {
        await removeStagedOfflineChatUpload(encryptedLocalUri);
        return;
      }
      const optimistic: MessageType = {
        ...optimisticBase,
        status: 'queued',
        encryptedKeySender: prepared.encryptedKeySenderB64,
        encryptedKeyReceiver: prepared.encryptedKeyReceiverB64,
        encryptedKeyNonce: prepared.keyNonceB64,
        encryptedMediaNonce: prepared.mediaNonceB64,
        encryptedMediaAlg: 'nacl-secretbox',
        encryptedMediaMime: contentType,
        encryptedMediaSize: prepared.encryptedByteSize,
      };
      enqueueMayHaveStarted = true;
      await ChatRepository.enqueueMessageWithOutbox(
        user.id,
        activePeerMessageUserId,
        chatMessageToLocalRow(user.id, activePeerMessageUserId, optimistic),
        createQueuedViewOnceOutboxRow({
          ownerUserId: user.id,
          threadId: activePeerMessageUserId,
          message: optimistic,
          attachment: {
            localUri: prepared.encryptedLocalUri,
            fileName: prepared.encryptedFileName,
            contentType,
            attachmentId,
            byteSize: prepared.encryptedByteSize,
            attachmentType: kind,
            encryptedKeySender: prepared.encryptedKeySenderB64,
            encryptedKeyReceiver: prepared.encryptedKeyReceiverB64,
            encryptedKeyNonce: prepared.keyNonceB64,
            encryptedMediaNonce: prepared.mediaNonceB64,
            senderPublicKey: keypair.publicKeyB64,
            policyVersion: SECURE_VIEW_ONCE_POLICY_VERSION,
            senderPolicyAttested: true,
          },
        }),
      );
      void flushQueuedViewOnceSend(user.id, activePeerMessageUserId, clientMessageId);
      if (!isCurrentSendThread()) return;
      showDurableOutgoingMessage(optimistic);
      setReplyingTo((current) => current === replyingTo ? null : current);
      setEditingMessage(null);
      setViewOnceMode(false);
      console.log('[chat][view-once-send] queued', {
        kind,
        attachmentId,
        clientMessageId,
        durationMs: Date.now() - startedAt,
      });
    } catch (err) {
      if (encryptedLocalUri && !enqueueMayHaveStarted) {
        await removeStagedOfflineChatUpload(encryptedLocalUri);
      }
      if (!isCurrentSendThread()) return;
      console.log('[chat][view-once-send] error', {
        kind,
        attachmentId,
        clientMessageId,
        durationMs: Date.now() - startedAt,
        code: (err as { code?: string })?.code ?? null,
        message: err instanceof Error ? err.message : String(err),
      }, err);
      Alert.alert(
        'View once',
        enqueueMayHaveStarted
          ? 'We could not confirm whether this media was queued. Check this conversation before trying again.'
          : getViewOnceUploadErrorMessage(kind, err),
      );
    }
  }, [activePeerMessageUserId, conversationId, ensureViewOnceKeys, flushQueuedViewOnceSend, isBlockedByMe, isChatBlocked, isCurrentSendThread, replyingTo, showDurableOutgoingMessage, user?.id]);

  const beginPreparingMediaBubble = useCallback((items: {
    localUri: string;
    mediaType: 'image' | 'video';
    contentType?: string | null;
    width?: number | null;
    height?: number | null;
    byteSize?: number | null;
    durationMs?: number | null;
  }[], caption = '', mediaKind: MessageType['mediaKind'] = null): PreparingMediaBubble | null => {
    if (!user?.id || items.length === 0 || !isCurrentSendThread()) return null;
    const attachmentIds = items.map(() => createChatAttachmentId());
    const mediaGroupId = items.length > 1 ? createChatAttachmentId() : null;
    const clientMessageId = mediaGroupId
      ? `temp-album-${mediaGroupId}`
      : `temp-${items[0].mediaType}-${attachmentIds[0]}`;
    const message = {
      ...createPreparingMediaMessage({
        id: clientMessageId,
        senderId: user.id,
        caption,
        mediaGroupId,
        replyTo: replyingTo || undefined,
        items: items.map((item, index) => ({
          attachmentId: attachmentIds[index],
          type: item.mediaType,
          localUri: item.localUri,
          mimeType: item.contentType ?? null,
          width: item.width ?? null,
          height: item.height ?? null,
          byteSize: item.byteSize ?? null,
          durationMs: item.durationMs ?? null,
        })),
      }),
      mediaKind,
    };
    setMessages((current) => appendMessage(current, message));
    requestAnimationFrame(() => flatListRef.current?.scrollToEnd({ animated: true }));
    return { message, attachmentIds, mediaGroupId };
  }, [isCurrentSendThread, replyingTo, user?.id]);

  const discardPreparingMediaBubble = useCallback((bubble: PreparingMediaBubble | null) => {
    if (!bubble || !isCurrentSendThread()) return;
    setMessages((current) => current.filter((message) => message.id !== bubble.message.id));
  }, [isCurrentSendThread]);

  const queueMediaAttachment = useCallback(async ({
    localUri,
    fileName,
    contentType,
    mediaType,
    documentSizeLabel,
    documentTypeLabel,
    byteSize,
    width,
    height,
    durationMs,
    preparingBubble,
    mediaKind,
    reservation,
  }: {
    localUri: string;
    fileName: string;
    contentType: string;
    mediaType: 'image' | 'video' | 'document';
    documentSizeLabel?: string | null;
    documentTypeLabel?: string | null;
    byteSize?: number | null;
    width?: number | null;
    height?: number | null;
    durationMs?: number | null;
    preparingBubble?: PreparingMediaBubble | null;
    mediaKind?: MessageType['mediaKind'];
    reservation?: { scope: ChatMediaReservationScope; assertActive: () => void };
  }) => {
    if (!user?.id || !conversationId || !isCurrentSendThread()) return false;
    const stagedUri = await stageOfflineChatUpload(user.id, localUri, fileName);
    const attachmentId = preparingBubble?.attachmentIds[0] ?? createChatAttachmentId();
    let preview: Awaited<ReturnType<typeof createChatAttachmentPreview>>;
    try {
      preview = await createChatAttachmentPreview({
        ownerUserId: user.id,
        attachmentId,
        kind: mediaType,
        localUri: stagedUri,
        width,
        height,
      });
    } catch (error) {
      await removeStagedOfflineChatUpload(stagedUri);
      throw error;
    }
    const tempId = preparingBubble?.message.id ?? `temp-${mediaType}-${attachmentId}`;
    const clientMessageId = tempId;
    const queuedMessage: MessageType = { ...createQueuedMediaMessage({
      id: clientMessageId,
      senderId: user.id,
      mediaType,
      stagedUri,
      fileName,
      replyTo: preparingBubble ? preparingBubble.message.replyTo : replyingTo ?? undefined,
      documentSizeLabel,
      documentTypeLabel,
      previewUri: preview?.localUri ?? null,
    }), ...(preparingBubble ? { replyToId: preparingBubble.message.replyToId ?? null } : {}) };
    const optimistic: MessageType = mediaType === 'image' || mediaType === 'video'
      ? {
          ...queuedMessage,
          mediaKind: mediaKind ?? preparingBubble?.message.mediaKind ?? null,
          mediaItems: [{
            attachmentId,
            index: 0,
            type: mediaType,
            storagePath: '',
            mimeType: contentType,
            width: width ?? null,
            height: height ?? null,
            byteSize: byteSize ?? null,
            durationMs: durationMs ?? null,
            localUri: stagedUri,
            localPreviewUri: preview?.localUri ?? null,
            transferState: 'queued',
            uploadProgress: 0,
          }],
          mediaExpectedCount: 1,
        }
      : queuedMessage;

    let enqueueMayHaveStarted = false;
    try {
      if (!isCurrentSendThread()) {
        await Promise.all([removeStagedOfflineChatUpload(stagedUri), removeChatAttachmentPreview(preview?.localUri)]);
        return false;
      }
      const localMessage = chatMessageToLocalRow(user.id, activePeerMessageUserId, optimistic);
      const outboxItem = createQueuedMediaOutboxRow({
          ownerUserId: user.id,
          threadId: activePeerMessageUserId,
          message: optimistic,
          file: {
            localUri: stagedUri,
            fileName,
            contentType,
            attachmentId,
            byteSize,
            width,
            height,
            durationMs,
            previewLocalUri: preview?.localUri ?? null,
            previewContentType: preview?.mimeType ?? null,
            previewByteSize: preview?.byteSize ?? null,
            previewWidth: preview?.width ?? null,
            previewHeight: preview?.height ?? null,
          },
          mediaType,
          documentSizeLabel: documentSizeLabel ?? null,
          documentTypeLabel: documentTypeLabel ?? null,
        });
      if (reservation) {
        enqueueMayHaveStarted = true;
        const promoted = await ChatRepository.promoteMediaPreparation(
          reservation.scope, localMessage, outboxItem, reservation.assertActive,
        );
        if (!promoted) throw new Error('chat_media_reservation_no_longer_active');
      } else {
        enqueueMayHaveStarted = true;
        await ChatRepository.enqueueMessageWithOutbox(user.id, activePeerMessageUserId, localMessage, outboxItem);
      }
    } catch (error) {
      if (!reservation && isCurrentSendThread()) discardPreparingMediaBubble(preparingBubble ?? null);
      // SQLite may have committed before a native transaction completion
      // error surfaced. Keep the source until a later reconciler proves it is
      // unreferenced; even a readback may race a late native completion.
      if (!enqueueMayHaveStarted) await Promise.all([
        removeStagedOfflineChatUpload(stagedUri),
        removeChatAttachmentPreview(preview?.localUri),
      ]);
      if (enqueueMayHaveStarted) throw new Error('chat_media_enqueue_outcome_uncertain');
      throw error;
    }
    flushQueuedSend(user.id);
    if (!isCurrentSendThread()) return false;
    showDurableOutgoingMessage(optimistic);
    setReplyingTo((current) => current === replyingTo ? null : current);
    setEditingMessage(null);
    setViewOnceMode(false);
    setTimeout(() => {
      if (isCurrentSendThread()) flatListRef.current?.scrollToEnd({ animated: true });
    }, 100);
    return true;
  }, [activePeerMessageUserId, conversationId, discardPreparingMediaBubble, flushQueuedSend, isCurrentSendThread, replyingTo, showDurableOutgoingMessage, user?.id]);

  const queueMediaAlbum = useCallback(async (items: {
    localUri: string;
    fileName: string;
    contentType: string;
    mediaType: 'image' | 'video';
    byteSize?: number | null;
    width?: number | null;
    height?: number | null;
    durationMs?: number | null;
  }[], caption = '', preparingBubble?: PreparingMediaBubble | null) => {
    if (!user?.id || !activePeerMessageUserId || items.length < 2 || !isCurrentSendThread()) return false;
    const selectedItems = items.slice(0, 10);
    const stagedItems: {
      localUri: string;
      fileName: string;
      contentType: string;
      byteSize?: number | null;
      width?: number | null;
      height?: number | null;
      attachmentId: string;
      previewLocalUri: string | null;
      previewContentType: 'image/jpeg' | null;
      previewByteSize: number | null;
      previewWidth: number | null;
      previewHeight: number | null;
      mediaType: 'image' | 'video';
      durationMs?: number | null;
    }[] = [];
    try {
      for (let index = 0; index < selectedItems.length; index += 1) {
        const mediaItem = selectedItems[index];
        const attachmentId = preparingBubble?.attachmentIds[index] ?? createChatAttachmentId();
        const localUri = await stageOfflineChatUpload(user.id, mediaItem.localUri, `${index}-${mediaItem.fileName}`);
        try {
          const preview = await createChatAttachmentPreview({
            ownerUserId: user.id,
            attachmentId,
            kind: mediaItem.mediaType,
            localUri,
            width: mediaItem.width,
            height: mediaItem.height,
          });
          stagedItems.push({
            ...mediaItem,
            localUri,
            attachmentId,
            previewLocalUri: preview?.localUri ?? null,
            previewContentType: preview?.mimeType ?? null,
            previewByteSize: preview?.byteSize ?? null,
            previewWidth: preview?.width ?? null,
            previewHeight: preview?.height ?? null,
          });
        } catch (error) {
          if (__DEV__) {
            console.log('[chat][album] staging-failed', {
              attachmentIndex: index,
              attachmentId,
              stage: 'preview_generation',
              code: error instanceof Error ? error.message : String(error),
            });
          }
          await removeStagedOfflineChatUpload(localUri);
          throw error;
        }
      }
    } catch (error) {
      await Promise.all(stagedItems.flatMap((mediaItem) => [
        removeStagedOfflineChatUpload(mediaItem.localUri),
        removeChatAttachmentPreview(mediaItem.previewLocalUri),
      ]));
      throw error;
    }
    const mediaGroupId = preparingBubble?.mediaGroupId ?? createChatAttachmentId();
    const clientMessageId = preparingBubble?.message.id ?? `temp-album-${mediaGroupId}`;
    const mediaItems: ChatMediaItem[] = stagedItems.map((mediaItem, index) => ({
      attachmentId: mediaItem.attachmentId,
      index,
      type: mediaItem.mediaType,
      storagePath: '',
      mimeType: mediaItem.contentType,
      width: mediaItem.width ?? null,
      height: mediaItem.height ?? null,
      byteSize: mediaItem.byteSize ?? null,
      localUri: mediaItem.localUri,
      localPreviewUri: mediaItem.previewLocalUri,
      transferState: 'queued',
      uploadProgress: 0,
    }));
    const optimistic: MessageType = {
      id: clientMessageId,
      clientMessageId,
      text: caption.trim(),
      senderId: user.id,
      timestamp: new Date(),
      // Album bubbles use the image container while each tile retains its own
      // image/video type and opens the correct viewer.
      type: 'image',
      reactions: [],
      status: 'queued',
      imageUrl: stagedItems[0].localUri,
      offlineImageUri: stagedItems[0].localUri,
      mediaItems,
      mediaExpectedCount: stagedItems.length,
      mediaGroupId,
      mediaCaption: caption.trim() || null,
      replyToId: preparingBubble?.message.replyToId ?? replyingTo?.id ?? null,
      replyTo: preparingBubble?.message.replyTo ?? replyingTo ?? undefined,
    };
    let enqueueMayHaveStarted = false;
    try {
      if (!isCurrentSendThread()) {
        await Promise.all(stagedItems.flatMap((mediaItem) => [
          removeStagedOfflineChatUpload(mediaItem.localUri),
          removeChatAttachmentPreview(mediaItem.previewLocalUri),
        ]));
        return false;
      }
      enqueueMayHaveStarted = true;
      await ChatRepository.enqueueMessageWithOutbox(
        user.id,
        activePeerMessageUserId,
        chatMessageToLocalRow(user.id, activePeerMessageUserId, optimistic),
        createQueuedMediaOutboxRow({
          ownerUserId: user.id,
          threadId: activePeerMessageUserId,
          message: optimistic,
          file: {
            localUri: stagedItems[0].localUri,
            fileName: stagedItems[0].fileName,
            contentType: stagedItems[0].contentType,
            attachmentId: stagedItems[0].attachmentId,
            byteSize: stagedItems[0].byteSize ?? null,
            width: stagedItems[0].width ?? null,
            height: stagedItems[0].height ?? null,
            durationMs: stagedItems[0].durationMs ?? null,
            mediaType: stagedItems[0].mediaType,
          },
          mediaType: stagedItems[0].mediaType,
          albumItems: stagedItems,
          mediaGroupId,
          albumCaption: caption.trim() || null,
        }),
      );
    } catch (error) {
      if (isCurrentSendThread()) discardPreparingMediaBubble(preparingBubble ?? null);
      if (!enqueueMayHaveStarted) await Promise.all(
        stagedItems.flatMap((mediaItem) => [
          removeStagedOfflineChatUpload(mediaItem.localUri),
          removeChatAttachmentPreview(mediaItem.previewLocalUri),
        ]),
      );
      if (enqueueMayHaveStarted) throw new Error('chat_media_enqueue_outcome_uncertain');
      throw error;
    }
    flushQueuedSend(user.id);
    if (!isCurrentSendThread()) return false;
    showDurableOutgoingMessage(optimistic);
    setReplyingTo((current) => current === replyingTo ? null : current);
    setEditingMessage(null);
    setViewOnceMode(false);
    setTimeout(() => {
      if (isCurrentSendThread()) flatListRef.current?.scrollToEnd({ animated: true });
    }, 100);
    return true;
  }, [activePeerMessageUserId, discardPreparingMediaBubble, flushQueuedSend, isCurrentSendThread, replyingTo, showDurableOutgoingMessage, user?.id]);

  const sendLocationMessage = useCallback(async ({
    lat,
    lng,
    label,
    address,
    live,
    expiresAt,
  }: {
    lat: number;
    lng: number;
    label: string;
    address?: string | null;
    live?: boolean;
    expiresAt?: Date | null;
  }) => {
    if (isChatBlocked) {
      Alert.alert('Messaging unavailable', isBlockedByMe ? 'Unblock to send messages.' : 'You can\'t message this user.');
      return null;
    }
    if (!user?.id || !activePeerMessageUserId || !isCurrentSendThread()) return null;
    const clientMessageId = `temp-location-${createChatAttachmentId()}`;
    const text = buildLocationMessageText({ lat, lng, label, address, live, expiresAt });
    const mapUrl = getStaticMapUrl(lat, lng);
    const mapLink = buildMapsLink(lat, lng);
    const message: MessageType = {
      id: clientMessageId,
      clientMessageId,
      text,
      senderId: user.id,
      timestamp: new Date(),
      type: 'location',
      reactions: [],
      status: 'sending',
      location: {
        lat,
        lng,
        label,
        address: address || undefined,
        mapUrl: mapUrl || undefined,
        mapLink,
        live: Boolean(live),
        expiresAt: live ? expiresAt ?? null : null,
      },
      replyToId: replyingTo?.id ?? null,
      replyTo: replyingTo || undefined,
    };

    if (!live) {
      if (await commitOutgoingText(message)) {
        setReplyingTo((current) => current === replyingTo ? null : current);
      }
      return null;
    }

    const dispatch = networkReady ? beginChatOutboxDispatch(user.id) : null;
    if (!dispatch) {
      Alert.alert('Live location', 'Live location needs an active connection.');
      return null;
    }
    setMessages((current) => appendMessage(current, message));
    try {
      dispatch.assertActive();
      const { data, error } = await dispatch.client
        .from('messages')
        .insert({
          text,
          client_message_id: clientMessageId,
          sender_id: user.id,
          receiver_id: activePeerMessageUserId,
          is_read: false,
          message_type: 'location',
          reply_to_message_id: message.replyToId,
        })
        .select(MESSAGE_SELECT_FIELDS)
        .single();
      dispatch.assertActive();
      if (error || !data) throw error ?? new Error('chat_live_location_unconfirmed');
      if (!isCurrentSendThread()) return null;

      const nextMessage = mapRowToMessage(data as MessageDatabaseRow);
      void ChatRepository.upsertMessages(user.id, activePeerMessageUserId, [
        chatMessageToLocalRow(user.id, activePeerMessageUserId, nextMessage),
      ]).catch((persistError) => console.log('[chat] persist sent live location error', persistError));
      showDurableOutgoingMessage(nextMessage, clientMessageId);
      setReplyingTo((current) => current === replyingTo ? null : current);
      return data.id as string;
    } catch (error) {
      if (isCurrentSendThread()) {
        setMessages((current) => current.filter((entry) => entry.id !== clientMessageId));
      }
      if (dispatch.isCurrent()) console.log('[chat] send live location error', error);
      return null;
    }
  }, [
    activePeerMessageUserId,
    commitOutgoingText,
    isBlockedByMe,
    isChatBlocked,
    isCurrentSendThread,
    mapRowToMessage,
    networkReady,
    replyingTo,
    showDurableOutgoingMessage,
    user?.id,
  ]);

  const updateLiveLocationMessage = useCallback(async ({
    messageId,
    coords,
    label,
    address,
    expiresAt,
  }: {
    messageId: string;
    coords: { lat: number; lng: number };
    label: string;
    address?: string | null;
    expiresAt: Date;
  }) => {
    if (!chatTransportReady || !networkReady) return;
    const text = buildLocationMessageText({
      lat: coords.lat,
      lng: coords.lng,
      label,
      address,
      live: true,
      expiresAt,
    });
    const mapUrl = getStaticMapUrl(coords.lat, coords.lng);
    const mapLink = buildMapsLink(coords.lat, coords.lng);
    const existingMessage = messagesRef.current.find((msg) => msg.id === messageId);
    const nextMessage: MessageType | null = existingMessage
      ? {
          ...existingMessage,
          text,
          location: {
            lat: coords.lat,
            lng: coords.lng,
            label,
            address: address || undefined,
            mapUrl: mapUrl || existingMessage.location?.mapUrl,
            mapLink,
            live: true,
            expiresAt,
          },
        }
      : null;
    setMessages((prev) =>
      prev.map((msg) => {
        if (msg.id !== messageId) return msg;
        return {
          ...msg,
          text,
          location: {
            lat: coords.lat,
            lng: coords.lng,
            label,
            address: address || undefined,
            mapUrl: mapUrl || msg.location?.mapUrl,
            mapLink,
            live: true,
            expiresAt,
          },
        };
      })
    );
    if (user?.id && activePeerMessageUserId && nextMessage) {
      void ChatRepository.upsertMessages(user.id, activePeerMessageUserId, [
        chatMessageToLocalRow(user.id, activePeerMessageUserId, nextMessage),
      ]).catch((persistError) => console.log('[chat] persist live location update error', persistError));
    }
    if (!user?.id) return;
    const { error } = await supabase
      .from('messages')
      .update({ text })
      .eq('id', messageId)
      .eq('sender_id', user.id);
    if (error) {
      console.log('[chat] live location update error', error);
    }
  }, [activePeerMessageUserId, chatTransportReady, networkReady, user?.id]);

  const stopLiveSharing = useCallback(async (messageId?: string) => {
    const liveShare = liveShareRef.current;
    const targetId = messageId ?? liveShare?.messageId;
    if (!targetId) return;
    if (liveShare?.watch && liveShare.messageId === targetId) {
      liveShare.watch.remove();
    }
    if (liveShare?.messageId === targetId) {
      liveShareRef.current = null;
    }
    if (liveStopTimerRef.current && liveShare?.messageId === targetId) {
      clearTimeout(liveStopTimerRef.current);
      liveStopTimerRef.current = null;
    }
    const targetMessage = messagesRef.current.find((msg) => msg.id === targetId);
    const location = targetMessage?.location;
    if (!location) return;
    const expiresAt = new Date();
    await updateLiveLocationMessage({
      messageId: targetId,
      coords: { lat: location.lat, lng: location.lng },
      label: location.label,
      address: location.address,
      expiresAt,
    });
  }, [updateLiveLocationMessage]);

  const startLiveLocationUpdates = useCallback(async ({
    messageId,
    expiresAt,
    label,
    address,
  }: {
    messageId: string;
    expiresAt: Date;
    label: string;
    address?: string | null;
  }) => {
    if (liveShareRef.current?.watch) {
      liveShareRef.current.watch.remove();
    }
    liveShareRef.current = {
      messageId,
      expiresAt: expiresAt.getTime(),
      label,
      address,
      watch: null,
    };
    liveUpdateRef.current.lastSentAt = 0;

    if (liveStopTimerRef.current) {
      clearTimeout(liveStopTimerRef.current);
    }
    liveStopTimerRef.current = setTimeout(() => {
      void stopLiveSharing(messageId);
    }, Math.max(0, expiresAt.getTime() - Date.now()));

    if (locationStatus !== 'granted') return;

    try {
      const watch = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.Balanced,
          timeInterval: 20000,
          distanceInterval: 30,
        },
        (pos) => {
          const now = Date.now();
          if (now > expiresAt.getTime()) {
            void stopLiveSharing(messageId);
            return;
          }
          if (now - liveUpdateRef.current.lastSentAt < 20000) return;
          liveUpdateRef.current.lastSentAt = now;
          void updateLiveLocationMessage({
            messageId,
            coords: { lat: pos.coords.latitude, lng: pos.coords.longitude },
            label,
            address,
            expiresAt,
          });
        }
      );
      liveShareRef.current = {
        messageId,
        expiresAt: expiresAt.getTime(),
        label,
        address,
        watch,
      };
    } catch (error) {
      console.log('[chat] live location watch error', error);
    }
  }, [locationStatus, stopLiveSharing, updateLiveLocationMessage]);

  useEffect(() => {
    return () => {
      if (liveShareRef.current?.watch) {
        liveShareRef.current.watch.remove();
      }
      if (liveStopTimerRef.current) {
        clearTimeout(liveStopTimerRef.current);
      }
    };
  }, []);

  const triggerReconnectToast = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
    }
    Animated.timing(reconnectToastOpacity, {
      toValue: 1,
      duration: 180,
      useNativeDriver: true,
    }).start();
    reconnectTimerRef.current = setTimeout(() => {
      Animated.timing(reconnectToastOpacity, {
        toValue: 0,
        duration: 200,
        useNativeDriver: true,
      }).start();
    }, 1800);
  }, [reconnectToastOpacity]);

  const triggerChatActionToast = useCallback(
    (label: string, icon: ComponentProps<typeof MaterialCommunityIcons>['name']) => {
      if (chatActionToastTimerRef.current) {
        clearTimeout(chatActionToastTimerRef.current);
        chatActionToastTimerRef.current = null;
      }
      setChatActionToast({ label, icon });
      chatActionToastOpacity.stopAnimation();
      chatActionToastOpacity.setValue(0);
      Animated.timing(chatActionToastOpacity, {
        toValue: 1,
        duration: 180,
        useNativeDriver: true,
      }).start();
      chatActionToastTimerRef.current = setTimeout(() => {
        Animated.timing(chatActionToastOpacity, {
          toValue: 0,
          duration: 200,
          useNativeDriver: true,
        }).start(() => {
          setChatActionToast(null);
        });
      }, 1800);
    },
    [chatActionToastOpacity]
  );

  const openAttachmentSheet = useCallback(() => {
    if (isChatBlocked) {
      Alert.alert('Messaging unavailable', isBlockedByMe ? 'Unblock to send messages.' : 'You can\'t message this user.');
      return;
    }
    Keyboard.dismiss();
    setShowImagePicker(true);
    attachmentAnim.setValue(0);
    requestAnimationFrame(() => {
      Animated.timing(attachmentAnim, {
        toValue: 1,
        duration: 220,
        useNativeDriver: true,
      }).start();
    });
  }, [attachmentAnim]);

  const closeAttachmentSheet = useCallback(() => {
    Animated.timing(attachmentAnim, {
      toValue: 0,
      duration: 180,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) {
        setShowImagePicker(false);
        setImageSendQuality('standard');
      }
    });
  }, [attachmentAnim, isBlockedByMe, isChatBlocked]);

  const toggleComposerAttachmentSheet = useCallback(() => {
    if (showImagePicker) {
      closeAttachmentSheet();
      requestAnimationFrame(() => inputRef.current?.focus());
      return;
    }
    openAttachmentSheet();
  }, [closeAttachmentSheet, openAttachmentSheet, showImagePicker]);

  const toggleComposerMoodStickers = useCallback(() => {
    if (showImagePicker) {
      closeAttachmentSheet();
    }
    Keyboard.dismiss();
    setShowMoodStickers((prev) => !prev);
  }, [closeAttachmentSheet, showImagePicker]);

  const beginMediaUploadStatus = useCallback((
    title: string,
    subtitle: string,
    icon: MediaUploadStatus['icon'] = 'cloud-upload-outline'
  ) => {
    const id = Date.now();
    setMediaUploadStatus({ id, title, subtitle, icon });
    return id;
  }, []);

  const updateMediaUploadStatus = useCallback((
    id: number,
    title: string,
    subtitle: string,
    icon: MediaUploadStatus['icon'] = 'cloud-upload-outline'
  ) => {
    setMediaUploadStatus((current) =>
      current?.id === id ? { id, title, subtitle, icon } : current
    );
  }, []);

  const clearMediaUploadStatus = useCallback((id: number) => {
    setMediaUploadStatus((current) => (current?.id === id ? null : current));
  }, []);

  const openLocationModal = useCallback(() => {
    closeAttachmentSheet();
    setLiveDurationMinutes(60);
    setLocationModalVisible(true);
  }, [closeAttachmentSheet]);

  const closeLocationModal = useCallback(() => {
    setLocationModalVisible(false);
    setLocationSearchQuery('');
    setLocationSuggestions([]);
    setLocationError(null);
    setSelectedPlace(null);
    setCurrentCoords(null);
    setNearbyPlaces([]);
  }, []);

  const openLocationViewer = useCallback((message: MessageType) => {
    if (!message.location) return;
    setLocationViewerMessageId(message.id);
  }, []);

  const closeLocationViewer = useCallback(() => {
    setLocationViewerMessageId(null);
  }, []);

  const handleSendLocation = useCallback(async () => {
    if (!selectedPlace) {
      setLocationError('Choose a place to share.');
      return;
    }
    const payload = {
      lat: selectedPlace.lat,
      lng: selectedPlace.lng,
      label: selectedPlace.name,
      address: selectedPlace.address,
    };
    closeLocationModal();
    await sendLocationMessage(payload);
  }, [closeLocationModal, selectedPlace, sendLocationMessage]);

  const handleSendLiveLocation = useCallback(async () => {
    let coords = currentCoords;
    if (!coords) {
      if (locationStatus !== 'granted') {
        setLocationError('Enable location to share live movement.');
        return;
      }
      try {
        const position = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
        coords = { lat: position.coords.latitude, lng: position.coords.longitude };
        setCurrentCoords(coords);
      } catch (error) {
        console.log('[chat] live location start error', error);
        setLocationError('Unable to fetch your current location for live sharing.');
        return;
      }
    }

    if (!coords) {
      setLocationError('Unable to fetch your current location for live sharing.');
      return;
    }

    const expiresAt = new Date(Date.now() + liveDurationMinutes * 60000);
    const payload = {
      lat: coords.lat,
      lng: coords.lng,
      label: 'Live location',
      address: null,
      live: true,
      expiresAt,
    };
    closeLocationModal();
    const messageId = await sendLocationMessage(payload);
    if (messageId) {
      void startLiveLocationUpdates({
        messageId,
        expiresAt,
        label: 'Live location',
        address: null,
      });
    }
  }, [closeLocationModal, currentCoords, liveDurationMinutes, locationStatus, sendLocationMessage, startLiveLocationUpdates]);

  const handleInputFocus = useCallback(() => {
    setIsInputFocused(true);
    setShowMoodStickers(false);
    if (showImagePicker) {
      closeAttachmentSheet();
    }
  }, [closeAttachmentSheet, showImagePicker]);

  const handleInputBlur = useCallback(() => {
    setIsInputFocused(false);
  }, []);

  const fetchSystemMessages = useCallback(async () => {
    if (!user?.id || !activePeerMessageUserId) return [] as MessageType[];
    const startedAt = Date.now();
    try {
      console.log('[chat][thread][system] start', {
        currentUserId: user.id,
        peerUserId: activePeerMessageUserId,
      });
      const { value: rows, timedOut } = await withLocalOperationTimeout(
        fetchRemoteSystemMessages({
          currentUserId: user.id,
          peerUserId: activePeerMessageUserId,
          mapRow: (row) => mapSystemRowToMessage(row as SystemMessageRow),
        }),
        LOCAL_CHAT_OPERATION_TIMEOUT_MS,
        [] as MessageType[],
      );
      if (timedOut) {
        console.log('[chat][thread][system] timeout', {
          currentUserId: user.id,
          peerUserId: activePeerMessageUserId,
          durationMs: Date.now() - startedAt,
          timeoutMs: LOCAL_CHAT_OPERATION_TIMEOUT_MS,
        });
      }
      console.log('[chat][thread][system] success', {
        currentUserId: user.id,
        peerUserId: activePeerMessageUserId,
        durationMs: Date.now() - startedAt,
        rowCount: rows.length,
      });
      return rows;
    } catch (error) {
      console.log('[chat][thread][system] error', {
        currentUserId: user.id,
        peerUserId: activePeerMessageUserId,
        durationMs: Date.now() - startedAt,
      });
      console.log('[chat] fetch system messages error', error);
      return [] as MessageType[];
    }
  }, [activePeerMessageUserId, mapSystemRowToMessage, user?.id]);

  const fetchMessages = useCallback(async () => {
    if (!user?.id || !activePeerMessageUserId) {
      console.log('[chat][thread][remote] skip:missing-user-or-peer', {
        hasUserId: Boolean(user?.id),
        hasPeerUserId: Boolean(activePeerMessageUserId),
      });
      return;
    }
    if (!isScreenFocusedRef.current) {
      console.log('[chat][thread][remote] skip:not-focused', {
        currentUserId: user.id,
        peerUserId: activePeerMessageUserId,
      });
      return;
    }
    const dispatch = beginChatOutboxDispatch(user.id);
    if (!dispatch) return;
    const isCurrent = () => dispatch.isCurrent() && isCurrentSendThread();
    const fetchKey = `${user.id}:${activePeerMessageUserId}`;
    const inFlight = fetchMessagesInFlightRef.current;
    if (inFlight?.key === fetchKey && inFlight.isCurrent()) {
      console.log('[chat][thread][remote] reuse-in-flight', {
        currentUserId: user.id,
        peerUserId: activePeerMessageUserId,
        existingMessageCount: messagesRef.current.length,
      });
      await inFlight.promise;
      return;
    }
    const run = async () => {
      const startedAt = Date.now();
      console.log('[chat][thread][remote] start', {
        currentUserId: user.id,
        peerUserId: activePeerMessageUserId,
        existingMessageCount: messagesRef.current.length,
      });
      // System events are an independent immutable stream. Fetch them beside
      // the canonical message delta so a slower system query cannot extend
      // thread reconciliation by running serially after the message request.
      const systemRowsPromise = fetchSystemMessages();
      const { data, replyTargetRows, error, isIncrementalFetch, threadSyncCursor, nextBefore, hasMore: hasOlder } = await fetchRemoteThreadMessages({
        currentUserId: user.id,
        peerUserId: activePeerMessageUserId,
        pageSize: PAGE_SIZE,
        selectFields: MESSAGE_SELECT_FIELDS,
        fallbackSelectFields: LEGACY_MESSAGE_SELECT_FIELDS,
        currentMessages: messagesRef.current,
        client: dispatch.client,
      });
      const isStaleFetch = !isCurrent() || activePeerMessageUserIdRef.current !== activePeerMessageUserId;
      if (isStaleFetch) {
        console.log('[chat][thread][remote] skip:stale-fetch', {
          currentUserId: user.id,
          peerUserId: activePeerMessageUserId,
          durationMs: Date.now() - startedAt,
        });
        return;
      }
      if (!isChatInstanceMountedRef.current) {
        console.log('[chat][thread][remote] skip:unmounted', {
          currentUserId: user.id,
          peerUserId: activePeerMessageUserId,
          durationMs: Date.now() - startedAt,
        });
        return;
      }

      if (error) {
        void ChatRepository.markSyncFailed(user.id, 'thread_messages', {
          code: (error as { code?: string })?.code ?? null,
          message: error.message || 'Failed to load thread messages',
        }, { threadId: activePeerMessageUserId });
        console.log('[chat][thread][remote] error', {
          currentUserId: user.id,
          peerUserId: activePeerMessageUserId,
          durationMs: Date.now() - startedAt,
          code: (error as { code?: string })?.code ?? null,
          message: error.message || 'Failed to load thread messages',
          isLikelyNetworkError: isLikelyNetworkError(error),
        });
        if (isLikelyNetworkError(error)) {
          if (messagesRef.current.length === 0 && chatThreadCacheKey) {
            const cached =
              (await readOfflineSnapshot<CachedMessageType[]>(chatThreadCacheKey)) ??
              (user?.id && conversationId
                ? await migrateLegacyChatThreadSnapshot<CachedMessageType[]>(user.id, conversationId)
                : null);
            if (cached) {
              if (!isChatInstanceMountedRef.current) {
                return;
              }
              await hydrateCachedThreadMessages(cached);
            }
          }
          if (!isChatInstanceMountedRef.current) {
            return;
          }
          setMessagesLoaded(true);
          setThreadBootstrapSettled(true);
          console.log('[chat][thread][remote] settle:network-error', {
            currentUserId: user.id,
            peerUserId: activePeerMessageUserId,
            finalMessageCount: messagesRef.current.length,
          });
          return;
        }
        setMessagesLoaded(true);
        setThreadBootstrapSettled(true);
        setRemoteMessagesChecked(true);
        console.log('[chat][thread][remote] settle:error', {
          currentUserId: user.id,
          peerUserId: activePeerMessageUserId,
          finalMessageCount: messagesRef.current.length,
        });
        return;
      }

      const ordered = reconcileFetchedThreadRows({
        rows: (data || []) as MessageDatabaseRow[],
        previousMessages: messagesRef.current,
        hiddenMessageIds: new Set([...hiddenMessageIdsRef.current, ...mutationHiddenIdsRef.current]),
        isIncrementalFetch,
        mapRow: mapRowToMessage,
        mergeOfflineMedia: mergeOfflineMediaIntoMessage,
        mergeReceipt: (previous, next) => mergeMessageWithMonotonicReceipt(previous, next, user.id),
      });
      const replyTargetMessages = (replyTargetRows || []).map((row) =>
        mapRowToMessage(row as MessageDatabaseRow),
      );
      const orderedWithReplies = linkReplies(ordered, replyTargetMessages);
      console.log('[chat][thread][remote] success', {
        currentUserId: user.id,
        peerUserId: activePeerMessageUserId,
        durationMs: Date.now() - startedAt,
        remoteRowCount: (data || []).length,
        orderedMessageCount: ordered.length,
        replyTargetCount: replyTargetMessages.length,
        isIncrementalFetch,
      });
      const systemRows = await systemRowsPromise;
      if (!isCurrent() || !isChatInstanceMountedRef.current) {
        console.log('[chat][thread][remote] skip:unmounted-after-system', {
          currentUserId: user.id,
          peerUserId: activePeerMessageUserId,
        });
        return;
      }
      const combined = [...orderedWithReplies, ...systemRows].sort(compareChatHistoryItems);
      const linked = linkReplies(combined, replyTargetMessages);
      let mergedForState: MessageType[] = linked;
      setMessages((prev) => {
        if (!isCurrent()) return prev;
        if (!isIncrementalFetch && linked.length === 0 && prev.length > 0) {
          mergedForState = prev;
          console.log('[chat][thread][remote] state-preserve-existing', {
            currentUserId: user.id,
            peerUserId: activePeerMessageUserId,
            previousMessageCount: prev.length,
          });
          return prev;
        }
        const fetchedMessages = mergeIncrementalThreadMessages(prev, linked, user.id)
          .filter((message) => !mutationHiddenIdsRef.current.has(message.id));
        mergedForState = linkReplies(
          mergeFetchedMessagesWithLocalPending({
            fetchedMessages,
            previousMessages: prev,
            currentUserId: user.id,
          }),
          replyTargetMessages,
        );
        mergedForState = preserveUnchangedMessageReferences(
          prev,
          mergedForState,
          getChatMessageRevisionKey,
        );
        console.log('[chat][thread][remote] state-apply', {
          currentUserId: user.id,
          peerUserId: activePeerMessageUserId,
          previousMessageCount: prev.length,
          nextMessageCount: mergedForState.length,
          linkedMessageCount: linked.length,
          systemMessageCount: systemRows.length,
          isIncrementalFetch,
        });
        return mergedForState;
      });
      setMessagesLoaded(true);
      setThreadBootstrapSettled(true);
      setRemoteMessagesChecked(true);
      console.log('[chat][thread][remote] settle:success', {
        currentUserId: user.id,
        peerUserId: activePeerMessageUserId,
        fetchedMessageCount: linked.length,
        threadSyncCursor,
      });
      if (orderedWithReplies.length > 0) {
        void (async () => {
          try {
            const { timedOut } = await withLocalOperationTimeout(
              ChatRepository.upsertMessages(
                user.id,
                activePeerMessageUserId,
                orderedWithReplies.map((message) =>
                  chatMessageToLocalRow(user.id, activePeerMessageUserId, message),
                ),
                { priority: 'background' },
              ),
              LOCAL_CHAT_OPERATION_TIMEOUT_MS,
              undefined,
            );
            if (timedOut) {
              console.log('[chat][thread][remote] local-persist-timeout', {
                currentUserId: user.id,
                peerUserId: activePeerMessageUserId,
                timeoutMs: LOCAL_CHAT_OPERATION_TIMEOUT_MS,
                messageCount: orderedWithReplies.length,
              });
            } else {
              console.log('[chat][thread][remote] local-persist-success', {
                currentUserId: user.id,
                peerUserId: activePeerMessageUserId,
                messageCount: orderedWithReplies.length,
              });
            }
          } catch (localPersistError) {
            // Remote data remains authoritative and should still render even if
            // the device cache is temporarily unavailable.
            console.log('[chat][thread][remote] local-repair-error', localPersistError);
          }
        })();
      }
      if (chatThreadCacheKey) {
        void writeOfflineSnapshot(chatThreadCacheKey, serializeCachedMessages(canonicalThreadSnapshot(mergedForState)));
      }
      void ChatRepository.markSyncSucceeded(user.id, 'thread_messages', {
        threadId: activePeerMessageUserId,
        cursor: threadSyncCursor,
      });
      void syncMessageReactions(mergedForState.map((msg) => msg.id).filter((id) => !id.startsWith('system:')));
      const viewOnceIds = mergedForState.filter((msg) => msg.isViewOnce).map((msg) => msg.id);
      void syncViewOnceStatus(viewOnceIds);
      if (historyPagingRef.current?.key !== fetchKey) {
        historyPagingRef.current = { key: fetchKey, before: nextBefore, hasMore: hasOlder };
        setHasMore(hasOlder);
        setOldestTimestamp(ordered[0]?.timestamp ?? null);
      }

    };
    const promise = run().catch((error) => {
      if (isCurrent()) console.log('[chat][thread][remote] fetch error', error);
    }).finally(() => {
      if (fetchMessagesInFlightRef.current?.promise === promise) {
        fetchMessagesInFlightRef.current = null;
      }
    });
    fetchMessagesInFlightRef.current = { key: fetchKey, promise, isCurrent };
    await promise;
  }, [activePeerMessageUserId, chatThreadCacheKey, hydrateCachedThreadMessages, isCurrentSendThread, linkReplies, mapRowToMessage, syncMessageReactions, syncViewOnceStatus, user?.id]);

  useEffect(() => {
    localHydrationActionRefs.current = {
      fetchHiddenMessages,
      fetchBlockStatus,
      fetchPinnedMessages,
      fetchMessages,
    };
  }, [fetchBlockStatus, fetchHiddenMessages, fetchMessages, fetchPinnedMessages]);

  useEffect(() => {
    activePeerMessageUserIdRef.current = activePeerMessageUserId ?? null;
  }, [activePeerMessageUserId]);

  useEffect(() => {
    if (!user?.id) return;
    return subscribeToOfflineMutationEvents((event) => {
      if (
        event.type !== 'failed' ||
        event.mutation.kind !== 'chat_reaction_sync' ||
        event.mutation.payload.userId !== user.id
      ) {
        return;
      }
      const failedMessageId = event.mutation.payload.messageId;
      if (!messagesRef.current.some((message) => message.id === failedMessageId)) return;
      void fetchMessages();
      Alert.alert(
        'Reaction not updated',
        'We restored the reaction saved in the conversation. Please try again.',
      );
    });
  }, [fetchMessages, user?.id]);

  const startThreadSynchronization = useCallback(() => {
    if (!user?.id || !activePeerMessageUserId) return;

    if (networkReady) {
      void flushThreadOutboxAndRefresh({
        currentUserId: user.id,
        peerUserId: activePeerMessageUserId,
        fetchMessages,
        onUnexpectedError: (error) => {
          console.log('[chat] local outbox flush error', error);
        },
      }).catch(() => {});
    }

    const coordinator = startThreadSyncCoordinator({
      currentUserId: user.id,
      peerUserId: activePeerMessageUserId,
      networkReady,
      fetchMessages,
      refreshPeerStatus,
      onReconnectRecovered: () => {
        triggerReconnectToast();
      },
      onReconnectPending: () => {},
      onUnexpectedError: (error) => {
        console.log('[chat] resume outbox flush error', error);
      },
    });
    threadSyncCoordinatorRef.current = coordinator;

    return () => {
      if (threadSyncCoordinatorRef.current === coordinator) {
        threadSyncCoordinatorRef.current = null;
      }
      coordinator.stop();
    };
  }, [
    activePeerMessageUserId,
    fetchMessages,
    networkReady,
    refreshPeerStatus,
    triggerReconnectToast,
    user?.id,
  ]);

  const clearPendingReadTimer = useCallback((messageId: string) => {
    const timer = pendingReadTimersRef.current[messageId];
    if (timer) {
      clearTimeout(timer);
      delete pendingReadTimersRef.current[messageId];
    }
  }, []);

  const clearPendingReceiptSyncTimer = useCallback((messageId: string) => {
    const timer = pendingReceiptSyncTimersRef.current[messageId];
    if (timer) {
      clearTimeout(timer);
      delete pendingReceiptSyncTimersRef.current[messageId];
    }
  }, []);

  useEffect(() => {
    const readTimers = pendingReadTimersRef.current;
    const receiptTimers = pendingReceiptSyncTimersRef.current;
    return () => {
      Object.keys(readTimers).forEach((id) => {
        clearTimeout(readTimers[id]);
        delete readTimers[id];
      });
      Object.keys(receiptTimers).forEach((id) => {
        clearTimeout(receiptTimers[id]);
        delete receiptTimers[id];
      });
    };
  }, [sendThreadScope]);

  const syncOutgoingReceiptStates = useCallback(
    async (dispatch: ChatOutboxDispatch, messageIds: string[]) => {
      const isCurrent = () => dispatch.isCurrent() && isCurrentSendThread();
      if (!activePeerMessageUserId || !isCurrent()) return null;
      try {
        const { data, error } = await dispatch.client.from('messages')
          .select('id,recipient_delivered_at,recipient_read_at')
          .eq('sender_id', dispatch.ownerUserId)
          .eq('receiver_id', activePeerMessageUserId)
          .in('id', messageIds);
        if (error || !isCurrent()) return null;

        const receiptRows = new Map(data.map((row) => [row.id, row]));
        setMessages((previous) => {
          if (!isCurrent()) return previous;
          return previous.map((message) => {
            const row = receiptRows.get(message.id);
            if (!row || message.senderId !== dispatch.ownerUserId || message.deletedForAll) return message;
            return mergeMessageWithMonotonicReceipt(message, {
              ...message,
              status: getCanonicalOutgoingReceiptStatus(row),
              canonicalReceipt: getCanonicalReceipt(row),
            }, dispatch.ownerUserId);
          });
        });
        for (const row of data) {
          const proof = getCanonicalReceipt(row);
          if (!proof || !isCurrent()) continue;
          void ChatRepository.mergeOutgoingReceiptProof(
            dispatch.ownerUserId, activePeerMessageUserId, row.id, proof, () => {
              if (!isCurrent()) throw new Error('chat_receipt_scope_expired');
            },
          ).catch(() => {});
        }
        return data;
      } catch {
        return null;
      }
    },
    [activePeerMessageUserId, isCurrentSendThread],
  );

  const scheduleOutgoingReceiptStateSync = useCallback(
    (messageId: string) => {
      if (!user?.id || !isCanonicalReceiptMessageId(messageId) || pendingReceiptSyncTimersRef.current[messageId]) return;
      const dispatch = beginChatOutboxDispatch(user.id);
      if (!dispatch) return;
      pendingReceiptSyncTimersRef.current[messageId] = setTimeout(() => {
        clearPendingReceiptSyncTimer(messageId);
        void syncOutgoingReceiptStates(dispatch, [messageId]);
      }, 900);
    },
    [clearPendingReceiptSyncTimer, syncOutgoingReceiptStates, user?.id],
  );

  const refreshOutgoingReceiptStates = useCallback(() => {
    if (!user?.id || !networkReadyRef.current) return;
    const dispatch = beginChatOutboxDispatch(user.id);
    if (!dispatch) return;
    const ids = messagesRef.current
      .filter((message) => message.senderId === user.id && !message.deletedForAll &&
        isCanonicalReceiptMessageId(message.id) && !message.canonicalReceipt?.readAt)
      .map((message) => message.id);
    void (async () => {
      for (let index = 0; index < ids.length && dispatch.isCurrent() && isCurrentSendThread(); index += 100) {
        if (!await syncOutgoingReceiptStates(dispatch, ids.slice(index, index + 100))) break;
      }
    })();
  }, [isCurrentSendThread, syncOutgoingReceiptStates, user?.id]);

  useEffect(() => {
    refreshOutgoingReceiptStatesRef.current = refreshOutgoingReceiptStates;
  }, [refreshOutgoingReceiptStates]);

  const retryFailedMessage = useCallback(async (message: MessageType) => {
    if (!user?.id || message.senderId !== user.id || !isCurrentSendThread()) return;
    if (message.type === 'text' && message.status === 'queued' &&
      message.sendErrorCode === CHAT_GUARDED_RECONCILE_ONLY) {
      const outcome = await ChatOutboxService.checkGuardedTextOutcome(user.id, message.clientMessageId ?? message.id);
      if (!isCurrentSendThread()) return;
      if (outcome === 'confirmed') {
        Alert.alert('Send confirmed', 'The server has confirmed this message.');
      } else {
        Alert.alert('Send status unknown', 'The message may have been sent. Please check its status again later.');
      }
      return;
    }
    if (message.status !== 'failed') return;
    const restrictionCode = message.sendErrorCode?.trim().toUpperCase();
    if (
      restrictionCode === 'MESSAGING_TEMPORARILY_RESTRICTED'
      || restrictionCode === 'MEDIA_TEMPORARILY_RESTRICTED'
    ) {
      const localMessageId = message.clientMessageId ?? message.id;
      const outboxItem = await ChatRepository.getOutboxItem(user.id, localMessageId).catch(() => null);
      if (!isCurrentSendThread()) return;
      const failure = getChatGuardFailurePresentation({
        action: 'send',
        code: restrictionCode,
      });
      Alert.alert(failure.title, outboxItem?.error_message || failure.message);
      return;
    }
    if (message.sendErrorCode === CHAT_MEDIA_OUTCOME_UNRESOLVED) {
      if (!mediaOwner?.isCurrent()) return;
      const result = await ChatOutboxService.checkMediaPublicationOutcome(user.id, message.clientMessageId ?? message.id);
      if (!mediaOwner.isCurrent() || !isCurrentSendThread()) return;
      if (result === 'storage_unavailable') {
        Alert.alert('Send status not saved', 'Local storage is unavailable. Your draft has not been resent.');
      } else if (result === 'unavailable' || result === 'unresolved') {
        const failure = getChatAttachmentFailurePresentation(CHAT_MEDIA_OUTCOME_UNRESOLVED);
        Alert.alert(failure.title, failure.message);
      }
      return;
    }
    if (isChatBlocked) return;
    if (isTextOutboxMessage(message)) {
      if (!message.text.trim() && !message.providerMedia) return;
      const { sendingMessage } = createTextRetryPlan({ message });
      if (await commitOutgoingText(sendingMessage, message.id)) {
        Haptics.selectionAsync().catch(() => {});
      }
      return;
    }
    if (message.type === 'image' || message.type === 'video') {
      if (
        message.sendErrorCode?.startsWith('caption_') &&
        (Boolean(message.mediaGroupId) || (message.mediaItems?.length ?? 0) > 1)
      ) {
        setAlbumCaptionEditorMessage(message);
        return;
      }
      const failure = getChatAttachmentFailurePresentation(message.sendErrorCode);
      if (!failure.retryable) {
        Alert.alert(failure.title, failure.message);
        return;
      }
    }
    const localMessageId = message.clientMessageId ?? message.id;
    const retryAttachment = async () => {
      if (!isCurrentSendThread()) return;
      try {
        const { requeued } = await ChatOutboxService.retryMessage(user.id, localMessageId, { flush: false });
        if (requeued) flushQueuedSend(user.id);
        if (!isCurrentSendThread()) return;
        if (!requeued) {
          Alert.alert('Retry unavailable', 'This attachment is no longer available on this device.');
          return;
        }
        showDurableOutgoingMessage(transitionMessageLifecycleRecord({
          message: { ...message, sendErrorCode: undefined },
          event: 'retry_requested',
        }));
      } catch (error) {
        if (isCurrentSendThread() && shouldShowAttachmentRetryFailure(isLikelyNetworkError(error))) {
          Alert.alert('Retry failed', 'Unable to resend this attachment right now.');
        }
      }
    };
    if ((message.mediaItems?.length ?? 0) > 1) {
      Alert.alert(
        'Finish this album',
        'Retry only the unfinished items, send the items that are ready, or cancel the album.',
        [
          { text: 'Not now', style: 'cancel' },
          {
            text: 'Cancel album',
            style: 'destructive',
            onPress: () => {
              void ChatOutboxService.cancelMessage(user.id, localMessageId).then(() => {
                if (isCurrentSendThread()) setMessages((current) => current.filter((entry) => entry.id !== message.id));
              });
            },
          },
          {
            text: 'Send ready items',
            onPress: () => {
              void ChatOutboxService.sendRemainingAlbumItems(user.id, localMessageId).then((sent) => {
                if (!sent && isCurrentSendThread()) Alert.alert('Album unchanged', 'At least one unfinished item must be retried or removed first.');
              });
            },
          },
          {
            text: 'Retry unfinished',
            onPress: () => void retryAttachment(),
          },
        ],
      );
      return;
    }
    await retryAttachment();
  }, [commitOutgoingText, flushQueuedSend, isChatBlocked, isCurrentSendThread, mediaOwner, showDurableOutgoingMessage, user?.id]);

  const saveAlbumCaptionAndRetry = useCallback(async (caption: string) => {
    if (!user?.id || !albumCaptionEditorMessage || albumCaptionSaving) return;
    setAlbumCaptionSaving(true);
    const localMessageId = albumCaptionEditorMessage.clientMessageId ?? albumCaptionEditorMessage.id;
    try {
      const requeued = await ChatOutboxService.updateAlbumCaption(user.id, localMessageId, caption);
      if (!requeued) {
        Alert.alert('Caption unchanged', 'This album may already be finalised or is no longer available on this device.');
        return;
      }
      setMessages((current) => current.map((entry) => entry.id === albumCaptionEditorMessage.id
        ? {
            ...entry,
            mediaCaption: caption.trim() || null,
            sendErrorCode: null,
            status: 'queued',
          }
        : entry));
      setAlbumCaptionEditorMessage(null);
    } catch {
      Alert.alert('Unable to update caption', 'Check your connection and try again.');
    } finally {
      setAlbumCaptionSaving(false);
    }
  }, [albumCaptionEditorMessage, albumCaptionSaving, user?.id]);

  const retryFailedMessageById = useCallback(async (messageId: string) => {
    const message = messagesRef.current.find((entry) => entry.id === messageId);
    if (!message) return;
    await retryFailedMessage(message);
  }, [retryFailedMessage]);

  const manageAlbumItem = useChatAlbumActions({
    networkReady,
    setMessages,
    userId: user?.id,
  });

  useEffect(() => {
    if (!messagesLoaded) return;
    if (!remoteMessagesChecked) return;
    if (!chatSafetyStorageKey) return;
    if (chatSafetyVisible) return;

    // Only prompt when the thread has no real user messages yet (system messages don't count as a conversation).
    const hasUserMessages = messages.some((m) => m.type !== 'system' && !String(m.id).startsWith('system:'));
    if (hasUserMessages) return;

    let cancelled = false;
    (async () => {
      try {
        const seen = await AsyncStorage.getItem(chatSafetyStorageKey);
        if (cancelled || seen) return;
        setChatSafetyVisible(true);
      } catch {}
    })();
    return () => {
      cancelled = true;
    };
  }, [chatSafetyStorageKey, chatSafetyVisible, messages, messagesLoaded, remoteMessagesChecked]);

  const dismissChatSafety = useCallback(() => {
    setChatSafetyVisible(false);
    if (chatSafetyStorageKey) {
      AsyncStorage.setItem(chatSafetyStorageKey, '1').catch(() => {});
    }
  }, [chatSafetyStorageKey]);

  const loadEarlier = useCallback(async () => {
    if (!user?.id || !activePeerMessageUserId || loadingEarlierRef.current || !hasMore) return;
    const key = user.id + ':' + activePeerMessageUserId;
    loadingEarlierRef.current = true;
    setLoadingEarlier(true);
    shouldAutoScrollRef.current = false;
    wasAtBottomRef.current = false;
    const applyPage = (items: MessageType[], targets: MessageType[] = []) => {
      if (!items.length) return;
      setMessages((previous) => {
        if (!isCurrentSendThread()) return previous;
        const hidden = mutationHiddenIdsRef.current;
        const canonicalItems = items.filter((message) => !hidden.has(message.id) && !hiddenMessageIdsRef.current.has(message.id));
        return linkReplies(mergeIncrementalThreadMessages(previous, canonicalItems, user.id), targets);
      });
    };
    try {
      const dispatch = networkReadyRef.current ? beginChatOutboxDispatch(user.id) : null;
      if (!dispatch) {
        const oldest = messagesRef.current.find((message) => isChatCanonicalId(message.id));
        const before = oldest && getChatHistoryCursor({
          id: oldest.id, created_at: oldest.serverCreatedAt ?? oldest.timestamp.toISOString(),
        });
        if (!before) return;
        const localRows = await ChatRepository.getMessages(user.id, activePeerMessageUserId, { limit: PAGE_SIZE, before });
        if (!isCurrentSendThread()) return;
        applyPage(localRows.map(localRowToChatMessage));
        setHasMore(localRows.length === PAGE_SIZE || Boolean(historyPagingRef.current?.hasMore));
        return;
      }

      const paging = historyPagingRef.current;
      if (!paging || paging.key !== key) {
        await fetchMessages();
        return;
      }
      if (!paging.before || !paging.hasMore) return;
      const result = await fetchRemoteThreadMessages({
        currentUserId: user.id, peerUserId: activePeerMessageUserId, pageSize: PAGE_SIZE,
        selectFields: MESSAGE_SELECT_FIELDS, fallbackSelectFields: LEGACY_MESSAGE_SELECT_FIELDS,
        currentMessages: messagesRef.current, client: dispatch.client, before: paging.before,
      });
      if (!isCurrentSendThread() || !dispatch.isCurrent() || result.error) return;

      const mapped = result.data.map((row) => mapRowToMessage(row as MessageDatabaseRow));
      const targets = result.replyTargetRows.map((row) => mapRowToMessage(row as MessageDatabaseRow));
      applyPage(mapped, targets);
      historyPagingRef.current = { key, before: result.nextBefore, hasMore: result.hasMore };
      setHasMore(result.hasMore);
      void ChatRepository.upsertMessages(user.id, activePeerMessageUserId,
        mapped.map((message) => chatMessageToLocalRow(user.id, activePeerMessageUserId, message)))
        .catch(() => {});
      void syncMessageReactions(mapped.map((message) => message.id));
      const viewOnceIds = mapped.filter((message) => message.isViewOnce).map((message) => message.id);
      if (viewOnceIds.length) void syncViewOnceStatus(viewOnceIds);
    } catch (error) {
      if (isCurrentSendThread()) console.log('[chat] load earlier error', error);
    } finally {
      loadingEarlierRef.current = false;
      setLoadingEarlier(false);
    }
  }, [activePeerMessageUserId, fetchMessages, hasMore, isCurrentSendThread, linkReplies, mapRowToMessage, syncMessageReactions, syncViewOnceStatus, user?.id]);

  const startFocusedThreadHydration = useCallback(() => {
    if (!user?.id || !activePeerMessageUserId) return () => {};
    void (async () => {
      await localHydrationActionRefs.current.fetchHiddenMessages();
      await localHydrationActionRefs.current.fetchBlockStatus();
      await localHydrationActionRefs.current.fetchPinnedMessages();
      await localHydrationActionRefs.current.fetchMessages();
    })();
    return () => {};
  }, [activePeerMessageUserId, user?.id]);

  const startThreadMessageRealtime = useCallback(() => {
      if (!user?.id || !activePeerMessageUserId) return () => {};
      let stopped = false;
      const handleRealtimeStatus = (status: string) => {
        threadSyncCoordinatorRef.current?.handleRealtimeStatus(status);
        if (status === 'SUBSCRIBED') refreshOutgoingReceiptStates();
      };
      const withReceiptScope = (work: (dispatch: ChatOutboxDispatch, isCurrent: () => boolean) => Promise<void>) => {
        const dispatch = beginChatOutboxDispatch(user.id);
        if (!dispatch || stopped || !isCurrentSendThread() || hasOrderedChatMutationFeed(user.id)) return;
        const isCurrent = () => !stopped && dispatch.isCurrent() && isCurrentSendThread() && !hasOrderedChatMutationFeed(user.id);
        void work(dispatch, isCurrent).catch((error) => {
          if (isCurrent()) console.log('[chat] thread Realtime processing error', error);
        });
      };
      const processCanonicalEvent = (
        row: MessageDatabaseRow,
        dispatch: ChatOutboxDispatch,
        isCurrent: () => boolean,
        map = mapRowToMessage,
      ) => processThreadRealtimeMessage({
        row,
        hydrate: (eventRow) => fetchCanonicalRealtimeMessageRow(eventRow, dispatch),
        map,
        persist: async (message) => {
          if (!isCurrent()) return;
          await ChatRepository.upsertMessages(user.id, activePeerMessageUserId, [
            chatMessageToLocalRow(user.id, activePeerMessageUserId, message),
          ]).catch((error) => console.log('[chat] thread Realtime local persist error', error));
        },
        markSyncSucceeded: (cursor) => isCurrent() ? ChatRepository.markSyncSucceeded(user.id, 'thread_messages', {
          threadId: activePeerMessageUserId, cursor: cursor ?? null,
        }) : undefined,
        getCursor: (message) => message.created_at,
      });

      const stopRealtime = subscribeThreadMessageRealtime({
        currentUserId: user.id,
        peerUserId: activePeerMessageUserId,
        onStatus: handleRealtimeStatus,
        onInboxInsert: (row) => {
          setIsTyping(false);
          withReceiptScope(async (dispatch, isCurrent) => {
            const { canonicalRow, message: incomingMessage } = await processCanonicalEvent(row as MessageDatabaseRow, dispatch, isCurrent);
            if (!isCurrent()) return;
            setMessages((prev) => {
              if (!isCurrent() || hiddenMessageIdsRef.current.has(canonicalRow.id)) return prev;
              if (prev.some((msg) => msg.id === canonicalRow.id)) return prev;
              const next = linkReplies([...prev, incomingMessage]);
              if (typeof __DEV__ !== 'undefined' && __DEV__) {
                console.info('[chat][public-read] live-row', {
                  outcome: 'inserted',
                  previousRows: prev.length,
                  nextRows: next.length,
                });
              }
              return next;
            });
            if (!hiddenMessageIdsRef.current.has(canonicalRow.id)) {
              void syncMessageReactions([canonicalRow.id]);
              if (canonicalRow.is_view_once) {
                void syncViewOnceStatus([canonicalRow.id]);
              }
            }
          });
        },
        onInboxUpdate: (row) => {
          if (hiddenMessageIdsRef.current.has(row.id)) return;
          setIsTyping(false);
          withReceiptScope(async (dispatch, isCurrent) => {
            const previous = messagesRef.current.find((msg) => msg.id === row.id);
            const { canonicalRow, message: nextMessage } = await processCanonicalEvent(
              row as MessageDatabaseRow,
              dispatch,
              isCurrent,
              (eventRow) => mergeOfflineMediaIntoMessage(mapRowToMessage(eventRow), previous),
            );
            if (!isCurrent()) return;
            setMessages((prev) =>
              isCurrent() ? linkReplies(
                prev.map((msg) =>
                  msg.id === canonicalRow.id
                    ? {
                        ...mergeCanonicalChatProjections(msg, nextMessage, user.id),
                        reactions: msg.reactions ?? [],
                        offlineImageUri: msg.offlineImageUri,
                        offlineVideoUri: msg.offlineVideoUri,
                      }
                    : msg
                ),
              ) : prev,
            );
          });
        },
        onSentInsert: (row) => {
          withReceiptScope(async (dispatch, isCurrent) => {
            const { canonicalRow, message: sentMessage } = await processCanonicalEvent(row as MessageDatabaseRow, dispatch, isCurrent);
            if (!isCurrent()) return;
            setMessages((prev) => {
              if (!isCurrent() || hiddenMessageIdsRef.current.has(canonicalRow.id)) return prev;
              if (prev.some((msg) => msg.id === canonicalRow.id)) return prev;
              const rowType = canonicalRow.message_type ?? 'text';
              const tempIndex = canonicalRow.client_message_id
                ? prev.findIndex((msg) => msg.senderId === user.id &&
                    getOptimisticChatClientId(msg) === canonicalRow.client_message_id)
                : -1;
              const nextMessage = mergeOfflineMediaIntoMessage(sentMessage, prev[tempIndex]);
              if (tempIndex >= 0) {
                const previous = prev[tempIndex];
                if (mediaOwner?.isCurrent() && !nextMessage.isViewOnce && rowType === 'image' && previous?.offlineImageUri && nextMessage.imageUrl) {
                  const cacheKey = nextMessage.storagePath ?? nextMessage.imageUrl;
                  setCachedImageUris((current) =>
                    current[cacheKey] === previous.offlineImageUri
                      ? current
                      : {
                          ...current,
                          [cacheKey]: previous.offlineImageUri!,
                          [nextMessage.imageUrl!]: previous.offlineImageUri!,
                        }
                  );
                  void rememberOfflineImageUri(
                    cacheKey,
                    previous.offlineImageUri,
                    nextMessage.imageUrl,
                    mediaOwner,
                  ).then((durableUri) => {
                    if (!durableUri || !isCurrent()) return;
                    setCachedImageUris((current) => ({
                      ...current,
                      [cacheKey]: durableUri,
                      [nextMessage.imageUrl!]: durableUri,
                    }));
                    setMessages((current) => current.map((candidate) =>
                      candidate.id === nextMessage.id
                        ? { ...candidate, offlineImageUri: durableUri }
                        : candidate,
                    ));
                  });
                  nextMessage.offlineImageUri = previous.offlineImageUri;
                }
                if (mediaOwner?.isCurrent() && !nextMessage.isViewOnce && rowType === 'video' && previous?.offlineVideoUri && nextMessage.videoUrl) {
                  const cacheKey = nextMessage.storagePath ?? nextMessage.videoUrl;
                  setCachedVideoUris((current) =>
                    current[cacheKey] === previous.offlineVideoUri
                      ? current
                      : {
                          ...current,
                          [cacheKey]: previous.offlineVideoUri!,
                          [nextMessage.videoUrl!]: previous.offlineVideoUri!,
                        }
                  );
                  void rememberOfflineVideoUri(
                    cacheKey,
                    previous.offlineVideoUri,
                    nextMessage.videoUrl,
                    mediaOwner,
                  ).then((durableUri) => {
                    if (!durableUri || !isCurrent()) return;
                    setCachedVideoUris((current) => ({
                      ...current,
                      [cacheKey]: durableUri,
                      [nextMessage.videoUrl!]: durableUri,
                    }));
                    setMessages((current) => current.map((candidate) =>
                      candidate.id === nextMessage.id
                        ? { ...candidate, offlineVideoUri: durableUri }
                        : candidate,
                    ));
                  });
                  nextMessage.offlineVideoUri = previous.offlineVideoUri;
                }
                const next = [...prev];
                next[tempIndex] = nextMessage;
                return linkReplies(next);
              }
              return linkReplies([...prev, mergeOfflineMediaIntoMessage(nextMessage, undefined)]);
            });
            if (!hiddenMessageIdsRef.current.has(canonicalRow.id)) {
              void syncMessageReactions([canonicalRow.id]);
              if (canonicalRow.is_view_once) {
                void syncViewOnceStatus([canonicalRow.id]);
              }
            }
            if (!canonicalRow.recipient_read_at) {
              scheduleOutgoingReceiptStateSync(canonicalRow.id);
            }
          });
        },
        onSentUpdate: (row) => {
          if (hiddenMessageIdsRef.current.has(row.id)) return;
          withReceiptScope(async (dispatch, isCurrent) => {
            const { canonicalRow, message: nextMessage } = await processCanonicalEvent(row as MessageDatabaseRow, dispatch, isCurrent);
            if (!isCurrent()) return;
            setMessages((prev) =>
              isCurrent() ? linkReplies(
                prev.map((msg) =>
                  msg.id === canonicalRow.id
                    ? {
                        ...mergeCanonicalChatProjections(msg, nextMessage, user.id),
                        reactions: msg.reactions ?? [],
                      }
                    : msg
                ),
              ) : prev,
            );
          });
        },
        onSystemInsert: (row) => {
        if (stopped || !isCurrentSendThread()) return;
        const nextMessage = mapSystemRowToMessage(row as SystemMessageRow);
        setMessages((prev) => {
          if (stopped || !isCurrentSendThread()) return prev;
          if (prev.some((msg) => msg.id === nextMessage.id)) return prev;
          const combined = [...prev, nextMessage].sort(
            (a, b) => a.timestamp.getTime() - b.timestamp.getTime()
          );
          return linkReplies(combined);
        });
        },
      });

      return () => {
        stopped = true;
        stopRealtime();
        if (reconnectTimerRef.current) {
          clearTimeout(reconnectTimerRef.current);
        }
      };
    }, [
      activePeerMessageUserId,
      conversationId,
      fetchCanonicalRealtimeMessageRow,
      isCurrentSendThread,
      linkReplies,
      mapRowToMessage,
      mapSystemRowToMessage,
      mediaOwner,
      refreshOutgoingReceiptStates,
      scheduleOutgoingReceiptStateSync,
      syncMessageReactions,
      syncViewOnceStatus,
      user?.id,
    ]);

  const startThreadAncillaryRealtime = useCallback(() => {
      if (!user?.id || !conversationId || !resolvedPeerAuthUserId) return () => {};

      const stopAncillaryRealtime = subscribeThreadAncillaryRealtime({
        currentUserId: user.id,
        conversationId,
        peerUserId: resolvedPeerAuthUserId,
        onReactionInsert: (row) => {
        if (hasOrderedChatMutationFeed(user.id)) return wakeOwnerChatMutationSync(user.id);
        if (!messagesRef.current.some((msg) => msg.id === row.message_id)) return;
        applyReactionUpdate(row as ReactionRow, 'upsert');
      },
      onReactionUpdate: (row) => {
        if (hasOrderedChatMutationFeed(user.id)) return wakeOwnerChatMutationSync(user.id);
        if (!messagesRef.current.some((msg) => msg.id === row.message_id)) return;
        applyReactionUpdate(row as ReactionRow, 'upsert');
      },
      onReactionDelete: (row) => {
        if (hasOrderedChatMutationFeed(user.id)) return wakeOwnerChatMutationSync(user.id);
        if (!messagesRef.current.some((msg) => msg.id === row.message_id)) return;
        applyReactionUpdate(row as ReactionRow, 'delete');
      },
      onMessageViewInsert: (row) => {
        if (!row?.message_id || !row?.viewer_id) return;
        if (!messagesRef.current.some((msg) => msg.id === row.message_id)) return;
        const nextStatus = mergeViewOnceStatus(viewOnceStatusRef.current[row.message_id], {
          viewedByMe: row.viewer_id === user.id,
          viewedByPeer: row.viewer_id === conversationId,
        });
        viewOnceStatusRef.current[row.message_id] = nextStatus;
        setViewOnceStatus((prev) => {
          return {
            ...prev,
            [row.message_id]: mergeViewOnceStatus(prev[row.message_id], nextStatus),
          };
        });
        void ChatRepository.upsertViewOnceStatuses(
          user.id,
          conversationId,
          [{ messageId: row.message_id, ...nextStatus }],
          { priority: 'background' },
        ).catch((error) => {
          console.log('[chat] persist realtime view-once status error', error);
        });
        },
      });

      return () => {
        stopAncillaryRealtime();
      };
    }, [applyReactionUpdate, conversationId, resolvedPeerAuthUserId, user?.id]);
  const startFocusedThreadPresence = useCallback(() => {
      if (!user?.id || !resolvedPeerAuthUserId) return () => {};
      const session = startThreadPresenceSession({
        currentUserId: user.id,
        peerUserId: resolvedPeerAuthUserId,
        onPeerPresenceSync: ({ hasPeer, peerTyping }) => {
          if (hasPeer) {
            markPeerThreadActive();
          } else {
            void refreshPeerStatus();
          }
          if (peerTyping) {
            setPeerTypingUntil(new Date(Date.now() + 5000).toISOString());
          }
        },
        onPeerJoin: () => {
          markPeerThreadActive();
        },
        onPeerLeave: () => {
          markPeerThreadInactive();
          void refreshPeerStatus();
        },
        onPeerOpenedThread: () => {
          markPeerThreadActive();
        },
        onPeerTypingBroadcast: ({ typing }) => {
          if (typing) {
            markPeerThreadActive();
            setPeerTypingUntil(new Date(Date.now() + 5000).toISOString());
            return;
          }
          setPeerTypingUntil(null);
        },
        onAppActive: () => {
          void refreshPeerStatus();
          refreshOutgoingReceiptStates();
        },
      });
      threadPresenceSessionRef.current = session;

      return () => {
        threadPresenceSessionRef.current = null;
        session.stop();
        markPeerThreadInactive();
        if (typingTimeoutRef.current) {
          clearTimeout(typingTimeoutRef.current);
        }
        if (peerTypingClearTimerRef.current) {
          clearTimeout(peerTypingClearTimerRef.current);
          peerTypingClearTimerRef.current = null;
        }
      };
    }, [
      markPeerThreadActive,
      markPeerThreadInactive,
      refreshPeerStatus,
      refreshOutgoingReceiptStates,
      resolvedPeerAuthUserId,
      setPeerTypingUntil,
      user?.id,
    ]);

  const { refresh: refreshThread } = useChatThreadController({
    refreshThread: fetchMessages,
    startMessageRealtime: startThreadMessageRealtime,
    startAncillaryRealtime: startThreadAncillaryRealtime,
    startFocusedHydration: startFocusedThreadHydration,
    startFocusedPresence: startFocusedThreadPresence,
    startSynchronization: startThreadSynchronization,
  });

  const cancelReadDwell = useCallback(() => {
    Object.keys(pendingReadTimersRef.current).forEach(clearPendingReadTimer);
  }, [clearPendingReadTimer]);

  const cancelVisibleReadRetry = useCallback(() => {
    visibleReadRetryRef.current?.dispose();
    visibleReadRetryRef.current = null;
    visibleReadRetryOverflowRef.current.clear();
  }, []);

  const scheduleMarkAsRead = useCallback(
    async (messageId: string) => {
      const blockers = [
        !user?.id ? 'owner' : null,
        !activePeerMessageUserId ? 'peer' : null,
        isChatBlocked ? 'blocked' : null,
        !isScreenFocusedRef.current ? 'focus' : null,
        AppState.currentState !== 'active' ? 'app' : null,
        !viewableReadCandidateIdsRef.current.has(messageId) ? 'view' : null,
        unresolvedVisibleReadIdsRef.current.has(messageId) ? 'unresolved' : null,
        pendingReadTimersRef.current[messageId] ? 'timer' : null,
        visibleReadInFlightRef.current.has(messageId) ? 'flight' : null,
        visibleReadRetryRef.current?.has(messageId) ? 'retry' : null,
        visibleReadRetryOverflowRef.current.has(messageId) ? 'overflow' : null,
      ].filter((value): value is string => Boolean(value));
      if (blockers.length > 0) {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.info(`[chat][public-read] schedule-skip b=${blockers.join(',')}`);
        }
        return;
      }
      // A probe can fence local observations without authorizing network writes.
      const probe = beginChatGenerationProbe(user.id);
      if (!probe) return;

      const isCurrent = () => probe.isCurrent() && isCurrentSendThread();
      visibleReadInFlightRef.current.set(messageId, probe);
      const preferenceAtDwellStart = await captureReadPreferenceBeforeDwell(ChatRepository, probe.ownerUserId, probe.isCurrent);
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.info('[chat][public-read] dwell-evidence', {
          preference: preferenceAtDwellStart ? 'present' : 'missing',
        });
      }
      if (visibleReadInFlightRef.current.get(messageId) !== probe) return;
      visibleReadInFlightRef.current.delete(messageId);
      if (!isCurrent() || !isScreenFocusedRef.current || AppState.currentState !== 'active' ||
        !viewableReadCandidateIdsRef.current.has(messageId) || unresolvedVisibleReadIdsRef.current.has(messageId)) return;
      let observationRecorded = false;
      let qualified = false;
      let initiallyOnline = false;
      let qualifiedOnlineProvenance: boolean | null = null;
      let observationGeneration: { generationId: string; targetId: string } | null = null;
      const sendWhenVisible = async (): Promise<'done' | 'retry'> => {
        clearPendingReadTimer(messageId);
        if (!isCurrent() || !isScreenFocusedRef.current || AppState.currentState !== 'active' ||
          !viewableReadCandidateIdsRef.current.has(messageId)) return 'done';
        const target = messagesRef.current.find((item) => item.id === messageId);
        if (!isVisibleReadReceiptCandidate(target, probe.ownerUserId, activePeerMessageUserId)) return 'done';
        const firstQualification = !qualified;
        if (firstQualification) {
          qualified = true;
          initiallyOnline = networkReadyRef.current && readConnectivityVerifiedRef.current;
          qualifiedOnlineProvenance = !networkReadyRef.current ? false : initiallyOnline ? true : null;
        }

        visibleReadInFlightRef.current.set(messageId, probe);
        if (!observationRecorded) {
          const observation = await persistQualifiedReadObservation(
            ChatRepository, probe.ownerUserId, activePeerMessageUserId, messageId, probe.isCurrent, qualifiedOnlineProvenance,
            preferenceAtDwellStart,
            (generation) => { observationGeneration = generation; },
          );
          if (typeof __DEV__ !== 'undefined' && __DEV__) {
            console.info('[chat][public-read] observation', {
              outcome: observation,
              preference: preferenceAtDwellStart ? 'present' : 'missing',
            });
          }
          observationRecorded = observation === 'recorded';
          if (!probe.isCurrent()) {
            if (visibleReadInFlightRef.current.get(messageId) === probe) visibleReadInFlightRef.current.delete(messageId);
            return 'done';
          }
          if (!observationRecorded) {
            if (visibleReadInFlightRef.current.get(messageId) === probe) visibleReadInFlightRef.current.delete(messageId);
            return observation === 'retry' ? 'retry' : 'done';
          }
        }
        if (!isCurrent() || !isScreenFocusedRef.current || AppState.currentState !== 'active' ||
          !viewableReadCandidateIdsRef.current.has(messageId)) {
          if (visibleReadInFlightRef.current.get(messageId) === probe) visibleReadInFlightRef.current.delete(messageId);
          return 'done';
        }
        if (!networkReadyRef.current) {
          if (visibleReadInFlightRef.current.get(messageId) === probe) visibleReadInFlightRef.current.delete(messageId);
          return 'retry';
        }
        const dispatch = beginChatOutboxDispatch(probe.ownerUserId);
        if (!dispatch || dispatch.sessionGeneration !== probe.sessionGeneration || !dispatch.isCurrent()) {
          if (visibleReadInFlightRef.current.get(messageId) === probe) visibleReadInFlightRef.current.delete(messageId);
          return 'retry';
        }
        const isSendCurrent = () => isCurrent() && dispatch.isCurrent();
        let outcome: 'retry' | 'rejected' | 'blocked';
        try {
          const privateSeen = await recordPrivateChatSeen(dispatch, activePeerMessageUserId, messageId);
          if (!isSendCurrent()) {
            if (visibleReadInFlightRef.current.get(messageId) === probe) visibleReadInFlightRef.current.delete(messageId);
            return 'done';
          }
          if (privateSeen && !privateSeenVisibleIdsRef.current.has(messageId)) {
            privateSeenVisibleIdsRef.current.add(messageId);
            setMessages((previous) => isSendCurrent() ? previous.map((item) =>
              item.id === messageId && item.senderId === activePeerMessageUserId
                ? { ...item, status: 'read' } : item,
            ) : previous);
            void ChatRepository.markIncomingMessageLocallyRead(
              dispatch.ownerUserId, activePeerMessageUserId, messageId,
            ).catch(() => {});
          }
          if (privateSeen && observationGeneration) {
            try {
              await ChatRepository.confirmQualifiedReadPrivateSeen(
                dispatch.ownerUserId, activePeerMessageUserId, messageId, observationGeneration,
                () => { if (!isSendCurrent()) throw new Error('chat_private_seen_scope_retired'); },
              );
            } catch { /* The owner worker retains and retries the observation. */ }
          }
          // Public acknowledgement is disabled until the backend atomically
          // fences the observation generation as well as the preference revision.
          outcome = 'blocked';
        } catch (error) {
          outcome = classifyChatReceiptError(error);
        }
        if (visibleReadInFlightRef.current.get(messageId) !== probe) return 'done';
        visibleReadInFlightRef.current.delete(messageId);
        if (observationRecorded) { wakePrivateSeenReplay(probe.ownerUserId); wakePublicReadReplay(probe.ownerUserId); }
        if (!isSendCurrent()) return 'done';
        if (outcome === 'rejected' || outcome === 'blocked') {
          // The public read remains unresolved until session or scope changes.
          unresolvedVisibleReadIdsRef.current.add(messageId);
        }
        return outcome === 'retry' ? 'retry' : 'done';
      };

      pendingReadTimersRef.current[messageId] = setTimeout(() => {
        void sendWhenVisible().then((result) => {
          if (result !== 'retry' || !isCurrent() || !isScreenFocusedRef.current ||
            AppState.currentState !== 'active' || !viewableReadCandidateIdsRef.current.has(messageId)) return;
          visibleReadRetryRef.current ??= new ChatVisibleReadRetryQueue(() => {
            const next = visibleReadRetryOverflowRef.current.entries().next().value;
            if (!next) return;
            const [nextId, retry] = next;
            if (visibleReadRetryRef.current?.enqueue(nextId, retry)) visibleReadRetryOverflowRef.current.delete(nextId);
          });
          if (!visibleReadRetryRef.current.enqueue(messageId, sendWhenVisible)) {
            visibleReadRetryOverflowRef.current.set(messageId, sendWhenVisible);
          }
        });
      }, CHAT_READ_RECEIPT_DELAY_MS);
    },
    [activePeerMessageUserId, clearPendingReadTimer, isChatBlocked, isCurrentSendThread, user?.id],
  );

  const scheduleVisibleReads = useCallback(() => {
    viewableReadCandidateIdsRef.current.forEach(scheduleMarkAsRead);
  }, [scheduleMarkAsRead]);

  useFocusEffect(
    useCallback(() => {
      isScreenFocusedRef.current = true;
      if (user?.id && activePeerMessageUserId) {
        activeThreadTokenRef.current = setActiveChatThread(user.id, activePeerMessageUserId);
        scheduleVisibleReads();
      }
      return () => {
        isScreenFocusedRef.current = false;
        clearActiveChatThread(user?.id, activePeerMessageUserId, activeThreadTokenRef.current);
        activeThreadTokenRef.current = null;
        cancelReadDwell();
        cancelVisibleReadRetry();
      };
    }, [activePeerMessageUserId, cancelReadDwell, cancelVisibleReadRetry, scheduleVisibleReads, user?.id]),
  );

  useLayoutEffect(() => {
    return () => {
      viewableReadCandidateIdsRef.current.clear();
      unresolvedVisibleReadIdsRef.current.clear();
      privateSeenVisibleIdsRef.current.clear();
      visibleReadInFlightRef.current.clear();
      cancelReadDwell();
      cancelVisibleReadRetry();
    };
  }, [cancelReadDwell, cancelVisibleReadRetry, sendThreadScope]);

  useEffect(() => {
    if (networkReady) visibleReadRetryRef.current?.wake();
    scheduleVisibleReads();
  }, [networkReady, scheduleVisibleReads]);

  useEffect(() => {
    const sessionSubscription = getApplicationChatSession().owner.subscribe(() => {
      unresolvedVisibleReadIdsRef.current.clear();
      privateSeenVisibleIdsRef.current.clear();
      visibleReadInFlightRef.current.clear();
      cancelReadDwell();
      cancelVisibleReadRetry();
      scheduleVisibleReads();
      if (isScreenFocusedRef.current && networkReadyRef.current) {
        void localHydrationActionRefs.current.fetchMessages();
        refreshOutgoingReceiptStatesRef.current();
      }
    });
    const appSubscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') scheduleVisibleReads();
      else { cancelReadDwell(); cancelVisibleReadRetry(); }
    });
    return () => {
      sessionSubscription();
      appSubscription.remove();
    };
  }, [cancelReadDwell, cancelVisibleReadRetry, scheduleVisibleReads]);

  useEffect(() => {
    let loop: Animated.CompositeAnimation | null = null;
    if (isTyping) {
      loop = Animated.loop(
        Animated.sequence([
          Animated.timing(typingAnimation, {
            toValue: 1,
            duration: 600,
            useNativeDriver: true,
          }),
          Animated.timing(typingAnimation, {
            toValue: 0,
            duration: 600,
            useNativeDriver: true,
          }),
        ])
      );
      loop.start();
    } else {
      typingAnimation.setValue(0);
    }

    return () => {
      if (loop) loop.stop();
    };
  }, [isTyping, typingAnimation]);

  const formatTime = useCallback((date: Date) => {
    return date.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
  }, []);

  const isSameDay = useCallback((a?: Date | null, b?: Date | null) => {
    if (!a || !b) return false;
    return (
      a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate()
    );
  }, []);

  const formatDayLabel = useCallback((date: Date) => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const diffDays = Math.floor((startOfToday.getTime() - startOfDate.getTime()) / 86400000);
    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';
    const weekdaysLong = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    if (diffDays > 1 && diffDays < 7) {
      return weekdaysLong[date.getDay()];
    }
    const weekdaysShort = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const monthsShort = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const weekday = weekdaysShort[date.getDay()];
    const day = date.getDate();
    const month = monthsShort[date.getMonth()];
    return `${weekday} ${day} ${month}`;
  }, []);

  const messageRenderMetaById = useMemo(() => {
    const next = new Map<string, MessageRenderMeta>();
    renderedMessages.forEach((item, index) => {
      const isSystemMessage = item.type === 'system' || item.isSystem;
      const isMyMessage = !isSystemMessage && item.senderId === (user?.id || '');
      const prevMessage = renderedMessages[index - 1];
      const nextMessage = renderedMessages[index + 1];
      const prevIsSystemMessage = prevMessage?.type === 'system' || prevMessage?.isSystem;
      const nextIsSystemMessage = nextMessage?.type === 'system' || nextMessage?.isSystem;
      const isGroupedWithPrev =
        !isSystemMessage &&
        Boolean(
          prevMessage &&
            !prevIsSystemMessage &&
            prevMessage.senderId === item.senderId &&
            isSameDay(prevMessage.timestamp, item.timestamp),
        );
      const isGroupedWithNext =
        !isSystemMessage &&
        Boolean(
          nextMessage &&
            !nextIsSystemMessage &&
            nextMessage.senderId === item.senderId &&
            isSameDay(nextMessage.timestamp, item.timestamp),
        );
      const showAvatar = !isSystemMessage && !isMyMessage && !isChatBlocked && !isGroupedWithNext;
      const showAvatarSpacer =
        !isSystemMessage && !isMyMessage && !isChatBlocked && isGroupedWithNext;
      const mediaPaths = getChatMessageVisualMediaPaths(item);
      const mediaUrisByPath = Object.fromEntries(
        mediaPaths
          .map((path) => [path, chatMediaUrisByPath[path]] as const)
          .filter((entry): entry is readonly [string, string] => Boolean(entry[1])),
      );
      const primaryMediaPath = item.storagePath ?? item.mediaItems?.[0]?.storagePath;
      const mediaFailure = mediaPaths
        .map((path) => chatMediaFailures[path])
        .find((failure) => Boolean(failure));
      next.set(item.id, {
        isMyMessage,
        showAvatar,
        showAvatarSpacer,
        isGroupedWithPrev,
        isGroupedWithNext,
        showDateSeparator: !prevMessage || !isSameDay(prevMessage.timestamp, item.timestamp),
        timeLabel: formatTime(item.timestamp),
        imageSize: item.type === 'image'
          ? item.mediaKind
            ? getChatExpressionFrame({
                kind: item.mediaKind,
                sourceWidth: item.providerMedia?.width ?? item.mediaItems?.[0]?.width,
                sourceHeight: item.providerMedia?.height ?? item.mediaItems?.[0]?.height,
                availableWidth: Math.min(
                  responsive.width * CHAT_MEDIA_FRAME_WIDTH_RATIO,
                  CHAT_MEDIA_FRAME_MAX_WIDTH,
                ),
              })
            : Math.max(item.mediaExpectedCount ?? 0, item.mediaItems?.length ?? 0) > 1
              ? getStableChatAlbumFrame(
                  Math.max(item.mediaExpectedCount ?? 0, item.mediaItems?.length ?? 0),
                  Math.min(responsive.width * CHAT_MEDIA_FRAME_WIDTH_RATIO, CHAT_MEDIA_FRAME_MAX_WIDTH),
                )
              : getStableChatImageFrame(
                  item.mediaItems?.[0]?.width,
                  item.mediaItems?.[0]?.height,
                  Math.min(responsive.width * CHAT_MEDIA_FRAME_WIDTH_RATIO, CHAT_MEDIA_FRAME_MAX_WIDTH),
                )
          : undefined,
        cachedImageUrl:
          item.type === 'image'
            ? (primaryMediaPath ? chatMediaUrisByPath[primaryMediaPath] : undefined) ??
              (item.imageUrl ? cachedImageUris[item.imageUrl] : undefined)
            : undefined,
        cachedVideoUrl:
          item.type === 'video'
            ? (primaryMediaPath ? chatMediaUrisByPath[primaryMediaPath] : undefined) ??
              (item.videoUrl ? cachedVideoUris[item.videoUrl] : undefined)
            : undefined,
        mediaUrisByPath,
        mediaFailure,
        viewOnceViewedByMe: viewOnceStatus[item.id]?.viewedByMe ?? false,
        viewOnceViewedByPeer: viewOnceStatus[item.id]?.viewedByPeer ?? false,
        isActionPinned: pinnedMessageIdSet.has(item.id),
      });
    });
    return next;
  }, [
    cachedImageUris,
    cachedVideoUris,
    chatMediaFailures,
    chatMediaUrisByPath,
    formatTime,
    isChatBlocked,
    isSameDay,
    pinnedMessageIdSet,
    renderedMessages,
    responsive.width,
    user?.id,
    viewOnceStatus,
  ]);

  const getMessageItemType = useCallback((item: MessageType) => {
    if (item.type === 'system' || item.isSystem) return 'system';
    switch (item.type) {
      case 'image':
      case 'video':
      case 'voice':
      case 'document':
      case 'date_plan':
      case 'mood_sticker':
        return item.type;
      case 'location':
        return item.location?.live ? 'location-live' : 'location';
      case 'text':
      default:
        return 'text';
    }
  }, []);

  const focusMessage = useCallback((messageId: string) => {
    setFocusedMessageId(messageId);
    setFocusTick((prev) => prev + 1);
    if (focusTimerRef.current) {
      clearTimeout(focusTimerRef.current);
    }
    focusTimerRef.current = setTimeout(() => {
      setFocusedMessageId(null);
      focusTimerRef.current = null;
    }, 2500);
  }, []);

  const jumpToMessage = useCallback(
    (messageId: string) => {
      const index = renderedMessages.findIndex((msg) => msg.id === messageId);
      if (index < 0) return;
      if (jumpSettleRef.current) {
        clearTimeout(jumpSettleRef.current);
        jumpSettleRef.current = null;
      }
      const listIndex = chronologicalIndexToListIndex(index);
      flatListRef.current?.scrollToIndex({ index: listIndex, animated: true, viewPosition: 0.58 });
      jumpSettleRef.current = setTimeout(() => {
        flatListRef.current?.scrollToIndex({ index: listIndex, animated: true, viewPosition: 0.5 });
      }, 320);
      focusMessage(messageId);
    },
    [focusMessage, renderedMessages]
  );

  const pinnedMessages = useMemo(() => {
    if (pinnedMessageIds.length === 0) return [];
    const idSet = new Set(pinnedMessageIds);
    const messageMap = new Map<string, MessageType>();
    Object.values(pinnedMessageMap).forEach((msg) => {
      if (idSet.has(msg.id)) messageMap.set(msg.id, msg);
    });
    messages.forEach((msg) => {
      if (idSet.has(msg.id)) messageMap.set(msg.id, msg);
    });
    return pinnedMessageIds
      .map((id) => messageMap.get(id))
      .filter((msg): msg is MessageType => Boolean(msg))
      .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
  }, [messages, pinnedMessageIds, pinnedMessageMap]);

  const primaryPinnedMessage = pinnedMessages[0] ?? null;
  const pinnedMessageCount = pinnedMessages.length;
  const pinnedMessageTotal = pinnedMessageIds.length;
  const getPinnedPreview = useCallback((message?: MessageType | null) => {
    if (!message) return 'Pinned message';
    if (message.deletedForAll) return 'Message deleted';
      switch (message.type) {
        case 'system':
          return message.text?.trim() || 'System message';
        case 'text':
          return message.text?.trim() || 'Pinned message';
      case 'image':
        return 'Photo';
      case 'video':
        return 'Video';
      case 'voice':
        return 'Voice message';
      case 'document':
        return message.document?.name || 'Document';
      case 'date_plan':
        return message.dateInvite?.placeName
          ? `Date: ${message.dateInvite.placeName}`
          : 'Date plan';
      case 'location':
        return message.location?.label
          ? `Location: ${message.location.label}`
          : 'Location';
      case 'mood_sticker':
        return message.sticker?.name ? `Sticker: ${message.sticker.name}` : 'Sticker';
      default:
        return 'Pinned message';
    }
  }, []);

  const getPinnedIcon = useCallback((message?: MessageType | null) => {
    if (!message) return 'pin-outline';
    switch (message.type) {
      case 'system':
        return 'information-outline';
      case 'image':
        return 'image-outline';
      case 'video':
        return 'video-outline';
      case 'voice':
        return 'microphone-outline';
      case 'document':
        return 'file-document-outline';
      case 'date_plan':
        return 'calendar-heart';
      case 'location':
        return 'map-marker-outline';
      case 'mood_sticker':
        return 'emoticon-happy-outline';
      case 'text':
      default:
        return 'chat-outline';
    }
  }, []);

  const pinnedPreviewText = useMemo(
    () => getPinnedPreview(primaryPinnedMessage),
    [getPinnedPreview, primaryPinnedMessage]
  );

  const [remoteSearchResults, setRemoteSearchResults] = useState<MessageType[]>([]);
  useEffect(() => {
    const query = chatSearchQuery.trim();
    if (query.length < 2 || !user?.id || !activePeerMessageUserId) {
      setRemoteSearchResults([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      const { data, error } = await supabase
        .from('messages')
        .select(MESSAGE_SELECT_FIELDS)
        .or(
          `and(sender_id.eq.${user.id},receiver_id.eq.${activePeerMessageUserId}),and(sender_id.eq.${activePeerMessageUserId},receiver_id.eq.${user.id})`,
        )
        .eq('message_type', 'text')
        .eq('deleted_for_all', false)
        .ilike('text', `%${query}%`)
        .order('created_at', { ascending: false })
        .limit(100);
      if (cancelled) return;
      if (error) {
        console.log('[chat] full history search error', error);
        setRemoteSearchResults([]);
        return;
      }
      setRemoteSearchResults(((data ?? []) as MessageDatabaseRow[]).map(mapRowToMessage));
    }, 280);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activePeerMessageUserId, chatSearchQuery, mapRowToMessage, user?.id]);

  const {
    pinnedSheetVisible,
    pinnedBannerExpanded,
    setPinnedBannerExpanded,
    closePinnedSheet,
    trimmedChatSearchQuery,
    searchResults,
    matchMessageIdSet,
    mediaItems,
    linkItems,
    docItems,
    jumpToNextMatch,
    togglePinnedBanner,
    handlePinnedJump,
    handlePinnedSeeAll,
  } = useChatThreadBrowseUi({
    chatSearchQuery,
    renderedMessages,
    remoteSearchResults,
    pinnedMessageCount,
    primaryPinnedMessage,
    jumpToMessage,
    mediaUrisByPath: chatMediaUrisByPath,
  });

  useEffect(() => {
    if (pinnedMessageCount === 0 && pinnedBannerExpanded) {
      setPinnedBannerExpanded(false);
    }
  }, [pinnedBannerExpanded, pinnedMessageCount]);

  useEffect(() => {
    Animated.timing(pinnedBannerAnim, {
      toValue: pinnedBannerExpanded ? 1 : 0,
      duration: pinnedBannerExpanded ? 260 : 200,
      easing: pinnedBannerExpanded ? Easing.out(Easing.cubic) : Easing.in(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [pinnedBannerAnim, pinnedBannerExpanded]);

  const pinnedActionsHeight = useMemo(
    () =>
      pinnedBannerAnim.interpolate({
        inputRange: [0, 1],
        outputRange: [0, 52],
      }),
    [pinnedBannerAnim]
  );
  const pinnedActionsOpacity = useMemo(
    () =>
      pinnedBannerAnim.interpolate({
        inputRange: [0, 0.35, 1],
        outputRange: [0, 0, 1],
      }),
    [pinnedBannerAnim]
  );
  const pinnedChevronRotation = useMemo(
    () =>
      pinnedBannerAnim.interpolate({
        inputRange: [0, 1],
        outputRange: ['0deg', '180deg'],
      }),
    [pinnedBannerAnim]
  );

  const updateTyping = useCallback(
    (text: string) => {
      if (isChatBlocked) return;
      if (!user?.id) return;
      const presenceSession = threadPresenceSessionRef.current;
      if (!presenceSession) return;
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
      }
      const sendTypingStatus = (typing: boolean) => {
        presenceSession.broadcastTyping(typing);
      };
      if (text.trim().length === 0) {
        lastTypingBroadcastAtRef.current = 0;
        sendTypingStatus(false);
        return;
      }
      const now = Date.now();
      if (now - lastTypingBroadcastAtRef.current >= 800) {
        lastTypingBroadcastAtRef.current = now;
        sendTypingStatus(true);
      }
      typingTimeoutRef.current = setTimeout(() => {
        lastTypingBroadcastAtRef.current = 0;
        sendTypingStatus(false);
      }, 1500);
    },
    [isChatBlocked, resolvedPeerAuthUserId, user?.id]
  );

  const handleInputChange = (text: string) => {
    setInputText(text);
    updateTyping(text);
  };

  const handleInputSelectionChange = useCallback((selection: TextSelection) => {
    inputSelectionRef.current = selection;
  }, []);

  const insertEmojiIntoComposer = useCallback((emoji: string) => {
    const insertion = insertChatEmoji(inputText, emoji, inputSelectionRef.current);
    inputSelectionRef.current = insertion.selection;
    setInputText(insertion.text);
    updateTyping(insertion.text);
    requestAnimationFrame(() => {
      inputRef.current?.setNativeProps({ selection: insertion.selection });
    });
  }, [inputText, updateTyping]);

  const submitEditMessage = useCallback(async () => {
    if (!editingMessage || !user?.id) return;
    if (!requireChatTransport('Editing a message')) return;
    const trimmed = inputText.trim();
    if (!trimmed) return;
    if (trimmed === (editingMessage.text || '')) {
      setEditingMessage(null);
      setInputText(composerDraftBeforeEditRef.current);
      updateTyping(composerDraftBeforeEditRef.current);
      return;
    }
    const targetId = editingMessage.id;
    const optimisticEditedAt = new Date();
    setMessages((prev) =>
      applyOptimisticMessageEdit({
        items: prev,
        messageId: targetId,
        text: trimmed,
        editedAt: optimisticEditedAt,
      })
    );
    setEditingMessage(null);
    setInputText(composerDraftBeforeEditRef.current);
    updateTyping(composerDraftBeforeEditRef.current);

    const { data, error } = await ChatThreadActionsService.editMessage({
      messageId: targetId,
      newText: trimmed,
    });

    if (error) {
      console.log('[chat] edit message error', error);
      const guardError = error as { code?: string; restrictedUntil?: string | null };
      const failure = getChatGuardFailurePresentation({
        action: 'edit',
        code: guardError.code,
        restrictedUntil: guardError.restrictedUntil,
      });
      Alert.alert(failure.title, failure.message);
      await refreshThread();
      return;
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) return;
    const mapped = mapRowToMessage(row as MessageDatabaseRow);
    if (activePeerMessageUserId) {
      void ChatRepository.upsertMessages(user.id, activePeerMessageUserId, [
        chatMessageToLocalRow(user.id, activePeerMessageUserId, mapped),
      ]).catch((localError) => console.log('[chat] edited message local persist error', localError));
    }
    setMessages((prev) =>
      reconcileEditedMessage({
        items: prev,
        messageId: mapped.id,
        text: mapped.text,
        editedAt: mapped.editedAt ?? optimisticEditedAt,
      })
    );
  }, [activePeerMessageUserId, editingMessage, inputText, mapRowToMessage, refreshThread, requireChatTransport, updateTyping, user?.id]);

  const sendMessage = async () => {
    if (editingMessage) {
      await submitEditMessage();
      return;
    }
    if (!peerResolved) {
      Alert.alert('Loading chat', 'One moment - we are setting up this conversation.');
      return;
    }
    if (isChatBlocked) {
      Alert.alert('Messaging unavailable', isBlockedByMe ? 'Unblock to send messages.' : 'You can\'t message this user.');
      return;
    }
    const draft = inputTextRef.current;
    const draftRevision = inputTextRevisionRef.current;
    const trimmed = draft.trim();
    if (!trimmed || !user?.id || !activePeerMessageUserId) return;
    const optimistic = createOptimisticTextMessage({
      text: trimmed,
      senderId: user.id,
      replyTo: replyingTo ?? undefined,
      clientMessageId: `temp-text-${createChatAttachmentId()}`,
    });
    if (!(await commitOutgoingText(optimistic)) || !isCurrentSendThread()) return;

    Haptics.selectionAsync().catch(() => {});
    if (inputTextRevisionRef.current === draftRevision) {
      setInputText('');
      updateTyping('');
      void ChatComposerDraftRepository.clear(user.id, activePeerMessageUserId, draft)
        .catch((error) => console.warn('[chat][draft] clear failed', error));
    }
    setReplyingTo((current) => current === replyingTo ? null : current);
    setTimeout(() => {
      if (isCurrentSendThread()) flatListRef.current?.scrollToEnd({ animated: true });
    }, 100);
  };

  const sendMoodSticker = useCallback(async (sticker: ChatStickerDefinition) => {
    if (isChatBlocked) {
      Alert.alert('Messaging unavailable', isBlockedByMe ? 'Unblock to send messages.' : 'You can\'t message this user.');
      return;
    }
    if (!peerResolved || !user?.id || !activePeerMessageUserId) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    const tempId = `temp-sticker-${createChatAttachmentId()}`;
    const clientMessageId = tempId;
    const payload = buildStickerPayload(sticker);
    const optimisticStickerMessage: MessageType = {
      id: tempId,
      clientMessageId,
      text: payload,
      senderId: user.id,
      timestamp: new Date(),
      type: 'mood_sticker',
      reactions: [],
      status: 'sending',
      sticker: {
        emoji: sticker.emoji,
        name: sticker.name,
        color: sticker.color,
      },
      replyToId: replyingTo?.id ?? null,
      replyTo: replyingTo || undefined,
    };
    if (!(await commitOutgoingText(optimisticStickerMessage)) || !isCurrentSendThread()) return;
    setShowMoodStickers(false);
    setReplyingTo((current) => current === replyingTo ? null : current);
    setEditingMessage(null);
    setViewOnceMode(false);
  }, [
    activePeerMessageUserId,
    commitOutgoingText,
    isBlockedByMe,
    isChatBlocked,
    isCurrentSendThread,
    peerResolved,
    replyingTo,
    user?.id,
  ]);

  const sendProviderGif = useCallback(async (gif: ChatProviderExpressionSelection) => {
    if (isChatBlocked) {
      Alert.alert('Messaging unavailable', isBlockedByMe ? 'Unblock to send messages.' : 'You can\'t message this user.');
      return;
    }
    if (!peerResolved || !user?.id || !activePeerMessageUserId) return;
    const providerMedia = buildChatProviderMediaReference(gif);
    const tempId = `temp-expression-${createChatAttachmentId()}`;
    const optimisticMessage: MessageType = {
      id: tempId,
      clientMessageId: tempId,
      text: '',
      senderId: user.id,
      timestamp: new Date(),
      type: 'image',
      reactions: [],
      status: 'sending',
      mediaKind: gif.kind,
      providerMedia,
      replyToId: replyingTo?.id ?? null,
      replyTo: replyingTo || undefined,
    };

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    if (!(await commitOutgoingText(optimisticMessage)) || !isCurrentSendThread()) return;
    setShowMoodStickers(false);
    setReplyingTo((current) => current === replyingTo ? null : current);
    setEditingMessage(null);
    setViewOnceMode(false);
  }, [
    activePeerMessageUserId,
    commitOutgoingText,
    isBlockedByMe,
    isChatBlocked,
    isCurrentSendThread,
    peerResolved,
    replyingTo,
    user?.id,
  ]);

  const addReaction = useCallback(async (messageId: string, emoji: string) => {
    if (!user?.id) return;
    if (messageId.startsWith('temp-')) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const reactionMutation = applyLocalReactionToggle({
      items: messagesRef.current,
      messageId,
      userId: user.id,
      emoji,
    });
    const { previousReactions, shouldRemove } = reactionMutation;
    setMessages(reactionMutation.items);
    setShowReactions(null);

    if (!chatTransportReady || !networkReady) {
      await enqueueChatReactionSyncMutation({
        messageId,
        userId: user.id,
        emoji: shouldRemove ? null : emoji,
      });
      return;
    }

    if (shouldRemove) {
      const { error } = await ChatThreadRemoteService.removeReaction({
        messageId,
        currentUserId: user.id,
      });
      if (error) {
        if (isLikelyNetworkError(error)) {
          await enqueueChatReactionSyncMutation({
            messageId,
            userId: user.id,
            emoji: null,
          });
          return;
        }
        console.log('[chat] remove reaction error', error);
        setMessages((prev) =>
          restoreMessageReactions({
            items: prev,
            messageId,
            reactions: previousReactions,
          })
        );
        Alert.alert('Reaction', 'Unable to remove your reaction right now.');
      }
      return;
    }

    const { error } = await ChatThreadRemoteService.upsertReaction({
      messageId,
      currentUserId: user.id,
      emoji,
    });

    if (error) {
      if (isLikelyNetworkError(error)) {
        await enqueueChatReactionSyncMutation({
          messageId,
          userId: user.id,
          emoji,
        });
        return;
      }
      console.log('[chat] add reaction error', error);
      setMessages((prev) =>
        restoreMessageReactions({
          items: prev,
          messageId,
          reactions: previousReactions,
        })
      );
      Alert.alert('Reaction', 'Unable to react right now.');
    }
  }, [chatTransportReady, networkReady, user?.id]);

  const stopRecordingTimer = useCallback(() => {
    if (recordingIntervalRef.current) {
      clearInterval(recordingIntervalRef.current);
      recordingIntervalRef.current = null;
    }
  }, []);

  const startRecordingTimer = useCallback(() => {
    stopRecordingTimer();
    recordingIntervalRef.current = setInterval(() => {
      const recording = recordingRef.current;
      if (!recording) return;
      const status = recording.getStatus();
      const durationSeconds = (status.durationMillis ?? 0) / 1000;
      setRecordingDuration((prev) =>
        Math.abs(prev - durationSeconds) > 0.1 ? durationSeconds : prev
      );
    }, 300);
  }, [stopRecordingTimer]);

  const startRecordingPulse = useCallback(() => {
    recordingPulseRef.current?.stop();
    recordingAnimation.setValue(0);
    recordingPulseRef.current = Animated.loop(
      Animated.sequence([
        Animated.timing(recordingAnimation, {
          toValue: 1,
          duration: 600,
          useNativeDriver: true,
        }),
        Animated.timing(recordingAnimation, {
          toValue: 0,
          duration: 600,
          useNativeDriver: true,
        }),
      ])
    );
    recordingPulseRef.current.start();
  }, [recordingAnimation]);

  const stopRecordingPulse = useCallback(() => {
    recordingPulseRef.current?.stop();
    recordingPulseRef.current = null;
    recordingAnimation.stopAnimation();
    recordingAnimation.setValue(0);
  }, [recordingAnimation]);

  const resetRecordingState = useCallback(() => {
    stopRecordingTimer();
    stopRecordingPulse();
    if (voicePreviewSoundRef.current) {
      voicePreviewSoundRef.current.pause();
      voicePreviewSoundRef.current.remove();
      voicePreviewSoundRef.current = null;
    }
    recordingDraftRef.current = null;
    setIsRecording(false);
    setIsVoicePreviewReady(false);
    setIsVoicePreviewPlaying(false);
    setRecordingDuration(0);
    recordingRef.current = null;
  }, [stopRecordingPulse, stopRecordingTimer]);

  const startVoiceRecording = async () => {
    if (isChatBlocked) {
      Alert.alert('Messaging unavailable', isBlockedByMe ? 'Unblock to send messages.' : 'You can\'t message this user.');
      return;
    }
    if (isRecording || isUploadingVoice) return;
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        showOpenSettingsPrompt(
          'Microphone access',
          'Turn on microphone access in Settings so Betweener can record voice messages.',
        );
        return;
      }
      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
        interruptionMode: 'duckOthers',
        shouldPlayInBackground: false,
        shouldRouteThroughEarpiece: false,
      });

      const recording = recordingRef.current ?? audioRecorder;
      const recorderState = recording.getStatus();
      if (!recorderState.canRecord && !recorderState.isRecording) {
        await recording.prepareToRecordAsync();
      }
      recording.record();
      recordingRef.current = recording;
      recordingDraftRef.current = null;
      setIsRecording(true);
      setIsVoicePreviewReady(false);
      setIsVoicePreviewPlaying(false);
      setRecordingDuration(0);
      startRecordingPulse();
      startRecordingTimer();
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    } catch (error) {
      console.log('[chat] voice recording error', error);
      Alert.alert('Voice message', 'Could not start recording. Please try again.');
      resetRecordingState();
    }
  };

  const finishVoiceRecording = useCallback(async () => {
    if (!recordingRef.current || !isRecording || isVoicePreviewReady) return;
    let finalizedUri: string | null = null;
    try {
      const recording = recordingRef.current;
      const status = recording.getStatus();
      const durationSeconds = Math.max(
        recordingDuration,
        typeof status.durationMillis === 'number' ? status.durationMillis / 1000 : 0,
      );
      await recording.stop();
      const uri = recording.uri;
      if (!uri) {
        throw new Error('Recording completed without a local file.');
      }
      finalizedUri = uri;
      recordingRef.current = null;
      recordingDraftRef.current = { uri, durationSeconds };
      await setAudioModeAsync({
        allowsRecording: false,
        playsInSilentMode: true,
        interruptionMode: 'duckOthers',
        shouldPlayInBackground: false,
        shouldRouteThroughEarpiece: false,
      });
      setIsVoicePreviewReady(true);
      setIsVoicePreviewPlaying(false);
      stopRecordingTimer();
      stopRecordingPulse();
    } catch (error) {
      console.log('[chat] finish recording for preview error', error);
      if (finalizedUri) {
        await FileSystem.deleteAsync(finalizedUri, { idempotent: true }).catch(() => undefined);
      }
      Alert.alert('Voice message', 'Could not prepare this recording for review. Please try again.');
      resetRecordingState();
    }
  }, [isRecording, isVoicePreviewReady, recordingDuration, resetRecordingState, stopRecordingPulse, stopRecordingTimer]);

  const toggleVoicePreview = useCallback(async () => {
    const draft = recordingDraftRef.current;
    if (!draft || !isRecording || !isVoicePreviewReady) return;
    try {
      if (voicePreviewSoundRef.current) {
        if (isVoicePreviewPlaying) {
          voicePreviewSoundRef.current.pause();
          setIsVoicePreviewPlaying(false);
        } else {
          voicePreviewSoundRef.current.play();
          setIsVoicePreviewPlaying(true);
        }
        return;
      }

      const player = createAudioPlayer({ uri: draft.uri }, { updateInterval: 100 });
      voicePreviewSoundRef.current = player;
      (player as any).addListener?.('playbackStatusUpdate', (status: any) => {
        if (!status?.didJustFinish) return;
        player.pause();
        player.remove();
        if (voicePreviewSoundRef.current === player) {
          voicePreviewSoundRef.current = null;
          setIsVoicePreviewPlaying(false);
        }
      });
      player.play();
      setIsVoicePreviewPlaying(true);
    } catch (error) {
      console.log('[chat] voice preview error', error);
      setIsVoicePreviewPlaying(false);
      Alert.alert('Voice message', 'Could not play this recording. Please try again.');
    }
  }, [isRecording, isVoicePreviewPlaying, isVoicePreviewReady]);

  const discardVoiceRecording = useCallback(async () => {
    if (!isRecording) return;
    const draftUri = recordingDraftRef.current?.uri ?? null;
    try {
      const recording = recordingRef.current;
      let uri = draftUri;
      if (recording) {
        await recording.stop();
        uri = recording.uri ?? uri;
      }
      if (uri && !recordingDraftRef.current?.preserveOnDiscard) {
        await FileSystem.deleteAsync(uri, { idempotent: true });
      }
      await setAudioModeAsync({
        allowsRecording: false,
        playsInSilentMode: true,
        interruptionMode: 'duckOthers',
        shouldPlayInBackground: false,
        shouldRouteThroughEarpiece: false,
      });
    } catch (error) {
      console.log('[chat] discard recording error', error);
    } finally {
      resetRecordingState();
    }
  }, [isRecording, resetRecordingState]);

  const sendVoiceRecording = useCallback(async () => {
    if (
      (!recordingRef.current && !recordingDraftRef.current) ||
      !user?.id || !activePeerMessageUserId || !isCurrentSendThread() || voiceSendInFlightRef.current
    ) return;
    voiceSendInFlightRef.current = true;
    setIsUploadingVoice(true);
    const recording = recordingRef.current;
    const draft = recordingDraftRef.current;
    let recoverableUri = draft?.uri ?? null;
    let durationSeconds = Math.max(recordingDuration, draft?.durationSeconds ?? 0);
    let enqueueMayHaveStarted = false;
    try {
      if (voicePreviewSoundRef.current) {
        voicePreviewSoundRef.current.pause();
        voicePreviewSoundRef.current.remove();
        voicePreviewSoundRef.current = null;
        setIsVoicePreviewPlaying(false);
      }
      if (recording) {
        const status = recording.getStatus();
        if (typeof status.durationMillis === 'number') {
          durationSeconds = Math.max(durationSeconds, status.durationMillis / 1000);
        }
        await recording.stop();
        recoverableUri = recording.uri ?? recoverableUri;
        recordingRef.current = null;
        stopRecordingTimer();
        stopRecordingPulse();
        await setAudioModeAsync({
          allowsRecording: false,
          playsInSilentMode: true,
          interruptionMode: 'duckOthers',
          shouldPlayInBackground: false,
          shouldRouteThroughEarpiece: false,
        });
      }
      if (!recoverableUri) throw new Error('chat_upload_source_unavailable');
      if (!isCurrentSendThread()) return;
      const waveform = DEFAULT_VOICE_WAVEFORM;
      const clientMessageId = `temp-voice-${createChatAttachmentId()}`;
      const { extension, contentType } = resolveChatVoiceRecordingMetadata(recoverableUri);
      const fileName = `voice-${clientMessageId}.${extension}`;
      const stagedUri = await stageOfflineChatUpload(user.id, recoverableUri, fileName);
      recoverableUri = stagedUri;
      if (!isCurrentSendThread()) {
        await removeStagedOfflineChatUpload(stagedUri);
        return;
      }
      const localVoiceMessage: MessageType = {
        id: clientMessageId,
        clientMessageId,
        text: '',
        senderId: user.id,
        timestamp: new Date(),
        type: 'voice',
        reactions: [],
        status: 'queued',
        voiceMessage: {
          duration: durationSeconds,
          waveform,
          isPlaying: false,
          audioPath: stagedUri,
        },
        replyToId: replyingTo?.id ?? null,
        replyTo: replyingTo ?? undefined,
      };
      enqueueMayHaveStarted = true;
      await ChatRepository.enqueueMessageWithOutbox(
        user.id,
        activePeerMessageUserId,
        chatMessageToLocalRow(user.id, activePeerMessageUserId, localVoiceMessage),
        buildVoiceOutboxRow({
          ownerUserId: user.id,
          threadId: activePeerMessageUserId,
          message: localVoiceMessage,
          localUri: stagedUri,
          fileName,
          contentType,
          durationSeconds,
          waveform,
        }),
      );
      flushQueuedSend(user.id);
      if (!isCurrentSendThread()) return;
      resetRecordingState();
      showDurableOutgoingMessage(localVoiceMessage);
      setReplyingTo((current) => current === replyingTo ? null : current);
      setEditingMessage(null);
    } catch (error) {
      if (!isCurrentSendThread()) return;
      console.log('[chat] queue voice message error', error);
      if (recoverableUri) {
        recordingDraftRef.current = {
          uri: recoverableUri,
          durationSeconds,
          preserveOnDiscard: enqueueMayHaveStarted || (recoverableUri === draft?.uri && draft.preserveOnDiscard === true),
        };
        setRecordingDuration(durationSeconds);
        setIsRecording(true);
        setIsVoicePreviewReady(true);
        Alert.alert('Voice message', enqueueMayHaveStarted
          ? 'We could not confirm whether this recording was queued. Check this conversation before trying again.'
          : 'This recording is still ready. Please try sending it again.');
      } else {
        Alert.alert('Voice message', 'Could not finish recording. Please try again.');
      }
    } finally {
      voiceSendInFlightRef.current = false;
      setIsUploadingVoice(false);
    }
  }, [
    activePeerMessageUserId,
    flushQueuedSend,
    isCurrentSendThread,
    recordingDuration,
    replyingTo,
    resetRecordingState,
    showDurableOutgoingMessage,
    stopRecordingPulse,
    stopRecordingTimer,
    user?.id,
  ]);

  const stopVoicePlayback = useCallback(async () => {
    const player = voiceSoundRef.current;
    voiceSoundRef.current = null;
    setPlayingVoiceId(null);
    if (!player) return;
    try { player.pause(); } catch { /* Still release the player. */ }
    try { player.remove(); } catch { /* Already released. */ }
  }, []);

  const toggleVoicePlayback = useCallback(async (messageId: string) => {
    if (!mediaOwner?.isCurrent() || !isCurrentSendThread()) return;
    const request = ++voicePlaybackRequestRef.current;
    const isCurrent = () => mediaOwner.isCurrent() && isCurrentSendThread() &&
      voicePlaybackRequestRef.current === request;
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (!isCurrent()) return;

    if (playingVoiceId === messageId) {
      await stopVoicePlayback();
      return;
    }

    const message = messagesRef.current.find((msg) => msg.id === messageId);
    const audioPath = message?.voiceMessage?.audioPath;
    if (!audioPath) return;

    await stopVoicePlayback();
    if (!isCurrent()) return;
    const voiceCacheKey = `voice:${audioPath}`;
    let playbackUri = audioPath;
    if (!audioPath.startsWith('file://')) {
      const cachedUri = await findOfflineAttachment(voiceCacheKey, mediaOwner);
      if (!isCurrent()) return;
      if (cachedUri) {
        playbackUri = cachedUri;
      } else {
        const dispatch = beginChatOutboxDispatch(mediaOwner.userId);
        if (!dispatch) return;
        const { data, error } = await dispatch.client.storage
          .from('voice-messages')
          .createSignedUrl(audioPath, 3600);
        if (!isCurrent()) return;
        if (error || !data?.signedUrl) {
          console.log('[chat] signed url error', error);
          Alert.alert('Voice message', networkReady
            ? 'Unable to load this audio.'
            : 'Reconnect to play this voice message for the first time.');
          return;
        }
        playbackUri =
          await cacheOfflineAttachment({
            sourceKey: voiceCacheKey,
            remoteUri: data.signedUrl,
            category: 'audio',
            fileName: audioPath,
            owner: mediaOwner,
          }) ?? data.signedUrl;
      }
    }

    if (!isCurrent()) return;
    try {
      await setAudioModeAsync({
        allowsRecording: false,
        playsInSilentMode: true,
        interruptionMode: 'duckOthers',
        shouldPlayInBackground: false,
        shouldRouteThroughEarpiece: false,
      });
      if (!isCurrent()) return;
      const player = createAudioPlayer({ uri: playbackUri }, { updateInterval: 200, downloadFirst: false });
      voiceSoundRef.current = player;
      setPlayingVoiceId(messageId);
      (player as any).addListener?.('playbackStatusUpdate', (status: any) => {
        if (!status.isLoaded) {
          return;
        }
        if (status.didJustFinish && voiceSoundRef.current === player) {
          stopVoicePlayback();
        }
      });
      player.play();
    } catch (error) {
      if (!isCurrent()) return;
      await stopVoicePlayback();
      console.log('[chat] playback error', error);
      Alert.alert('Voice message', 'Playback failed.');
    }
  }, [isCurrentSendThread, mediaOwner, networkReady, playingVoiceId, stopVoicePlayback]);

  const captureCameraMedia = useCallback(async (captureMode: 'image' | 'video' | 'mixed') => {
    const capabilities = getMediaModerationCapabilities();
    if (captureMode === 'video' && !capabilities.chatVideoUploads) {
      Alert.alert(
        'Video sharing is temporarily paused',
        'Video sharing will return after frame-by-frame safety checks are ready. You can still send photos.',
      );
      return;
    }
    if (mediaUploadStatus) {
      Alert.alert('Upload in progress', 'Please wait for the current media upload to finish.');
      return;
    }
    const cameraStatus = await ImagePicker.requestCameraPermissionsAsync();
    if (!cameraStatus.granted) {
      showOpenSettingsPrompt(
        'Camera access',
        'Turn on camera access in Settings so Betweener can take photos or videos.',
      );
      return;
    }
    const result = await ImagePicker.launchCameraAsync({
      mediaTypes:
        captureMode === 'image'
          ? ['images']
          : captureMode === 'video'
          ? ['videos']
          : capabilities.chatVideoUploads ? PICKER_MEDIA_TYPES_ALL : ['images'],
      // Preserve picker bytes; v1.2 applies one deterministic Standard/HD
      // preparation pass before durable staging.
      quality: 1,
      videoQuality: ImagePicker.UIImagePickerControllerQualityType.Medium,
      videoMaxDuration: 30,
    });
    if (result.canceled) return;
    closeAttachmentSheet();
    const asset = result.assets?.[0];
    if (!asset?.uri) return;
    const attachmentError = validateChatAttachment({
      kind: asset.type === 'video' ? 'video' : 'image',
      fileName: asset.fileName,
      mimeType: asset.mimeType,
      sizeBytes: asset.fileSize,
      durationMs: asset.duration,
    });
    if (attachmentError) {
      Alert.alert('Attachment unavailable', attachmentError);
      return;
    }
    const preparingBubble = !viewOnceMode
      ? beginPreparingMediaBubble([{
          localUri: asset.uri,
          mediaType: asset.type === 'video' ? 'video' : 'image',
          contentType: asset.mimeType,
          width: asset.width,
          height: asset.height,
          byteSize: asset.fileSize,
          durationMs: asset.duration,
        }])
      : null;
    const mediaKind = asset.type === 'video' ? 'video' : 'photo';
    const uploadStatusId = beginMediaUploadStatus(
      viewOnceMode ? `Securing private ${mediaKind}...` : `Uploading ${mediaKind}...`,
      'Keep this chat open while Betweener prepares your message.',
      viewOnceMode ? 'shield-lock-outline' : 'cloud-upload-outline'
    );
    let queueCandidate: {
      uri: string;
      fileName: string;
      contentType: string;
      mediaType: 'image' | 'video';
      byteSize?: number | null;
      width?: number | null;
      height?: number | null;
    } | null = null;
    try {
      const fallbackName = asset.fileName ?? asset.uri.split('/').pop() ?? `camera-${Date.now()}`;
      const baseContentType = asset.mimeType ?? (asset.type === 'video' ? 'video/mp4' : 'image/jpeg');
      const normalized =
        asset.type === 'image'
          ? await prepareChatImageForSend(asset, fallbackName, imageSendQuality)
          : await prepareChatVideo({
              uri: asset.uri,
              fileName: fallbackName,
              contentType: baseContentType,
              sizeBytes: asset.fileSize,
              durationMs: asset.duration,
              onProgress: (progress) => updateMediaUploadStatus(
                uploadStatusId,
                'Optimizing video…',
                `${Math.max(1, Math.round(progress * 100))}% · Preparing smooth, secure playback`,
                'auto-fix',
              ),
            });
      queueCandidate = {
        uri: normalized.uri,
        fileName: normalized.fileName,
        contentType: normalized.contentType,
        mediaType: asset.type === 'video' ? 'video' : 'image',
        byteSize:
          'sizeBytes' in normalized && typeof normalized.sizeBytes === 'number'
            ? normalized.sizeBytes
            : asset.fileSize,
        width: resolvePreparedMediaDimension(normalized, 'width', asset.width),
        height: resolvePreparedMediaDimension(normalized, 'height', asset.height),
      };

      if (viewOnceMode) {
        updateMediaUploadStatus(
          uploadStatusId,
          `Securing private ${mediaKind}...`,
          asset.type === 'image'
            ? 'Encrypting this photo for one-time viewing.'
            : 'Encrypting and uploading this media for one-time viewing.',
          'shield-lock-outline'
        );
        await sendEncryptedMediaAttachment({
          uri: normalized.uri,
          fileName: normalized.fileName,
          contentType: normalized.contentType,
          kind: asset.type === 'video' ? 'video' : 'image',
        });
      } else {
        updateMediaUploadStatus(uploadStatusId, `Queueing ${mediaKind}...`,
          'Betweener will upload, verify, and send it safely.', 'clock-outline');
        await queueMediaAttachment({
          localUri: queueCandidate.uri,
          fileName: queueCandidate.fileName,
          contentType: queueCandidate.contentType,
          mediaType: queueCandidate.mediaType,
          byteSize: queueCandidate.byteSize ?? null,
          width: queueCandidate.width ?? null,
          height: queueCandidate.height ?? null,
          durationMs: asset.duration ?? null,
          preparingBubble,
        });
      }
    } catch (error) {
      if (!viewOnceMode && queueCandidate && (isLikelyNetworkError(error) || isRetryableUploadError(error))) {
        await queueMediaAttachment({
          localUri: queueCandidate.uri,
          fileName: queueCandidate.fileName,
          contentType: queueCandidate.contentType,
          mediaType: queueCandidate.mediaType,
          byteSize: queueCandidate.byteSize ?? null,
          width: queueCandidate.width ?? null,
          height: queueCandidate.height ?? null,
          durationMs: asset.duration ?? null,
          preparingBubble,
        });
      } else {
        discardPreparingMediaBubble(preparingBubble);
        Alert.alert('Attachment', getAttachmentUploadErrorMessage(error));
      }
    } finally {
      clearMediaUploadStatus(uploadStatusId);
    }
  }, [
    beginMediaUploadStatus,
    beginPreparingMediaBubble,
    clearMediaUploadStatus,
    closeAttachmentSheet,
    discardPreparingMediaBubble,
    imageSendQuality,
    mediaUploadStatus,
    sendEncryptedMediaAttachment,
    queueMediaAttachment,
    updateMediaUploadStatus,
    viewOnceMode,
  ]);

  const handleCameraPress = useCallback(() => {
    if (!getMediaModerationCapabilities().chatVideoUploads) {
      void captureCameraMedia('image');
      return;
    }
    if (Platform.OS === 'android') {
      Alert.alert('Camera', 'Choose what you want to capture.', [
        { text: 'Photo', onPress: () => void captureCameraMedia('image') },
        { text: 'Video', onPress: () => void captureCameraMedia('video') },
        { text: 'Cancel', style: 'cancel' },
      ]);
      return;
    }
    void captureCameraMedia('mixed');
  }, [captureCameraMedia]);

  const handleLibraryPress = useCallback(async () => {
    const capabilities = getMediaModerationCapabilities();
    if (mediaUploadStatus) {
      Alert.alert('Upload in progress', 'Please wait for the current media upload to finish.');
      return;
    }
    setMediaSafetyNotice(null);
    const libraryStatus = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!libraryStatus.granted) {
      showOpenSettingsPrompt(
        'Photos access',
        'Turn on photo access in Settings so Betweener can share media from your library.',
      );
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: capabilities.chatVideoUploads ? PICKER_MEDIA_TYPES_ALL : ['images'],
      quality: 1,
      videoQuality: ImagePicker.UIImagePickerControllerQualityType.Medium,
      allowsMultipleSelection: !viewOnceMode,
      selectionLimit: viewOnceMode ? 1 : 10,
      orderedSelection: true,
    });
    if (result.canceled) return;
    closeAttachmentSheet();
    const selectedAssets = (result.assets ?? []).filter((selectedAsset) => Boolean(selectedAsset.uri));
    if (!capabilities.chatVideoUploads && selectedAssets.some((asset) => asset.type === 'video')) {
      Alert.alert(
        'Video sharing is temporarily paused',
        'Choose photos for now. Video sharing will return after frame-by-frame safety checks are ready.',
      );
      return;
    }
    if (!viewOnceMode && selectedAssets.length > 1) {
      const invalidAsset = selectedAssets.find((selectedAsset) => validateChatAttachment({
        kind: selectedAsset.type === 'video' ? 'video' : 'image',
        fileName: selectedAsset.fileName,
        mimeType: selectedAsset.mimeType,
        sizeBytes: selectedAsset.fileSize,
        durationMs: selectedAsset.duration,
      }));
      if (invalidAsset) {
        Alert.alert('Media unavailable', validateChatAttachment({
          kind: invalidAsset.type === 'video' ? 'video' : 'image',
          fileName: invalidAsset.fileName,
          mimeType: invalidAsset.mimeType,
          sizeBytes: invalidAsset.fileSize,
          durationMs: invalidAsset.duration,
        }) ?? 'One of these items could not be prepared.');
        return;
      }
      const captionRevision = inputTextRevisionRef.current;
      const albumCaption = inputTextRef.current.trim();
      const preparingBubble = beginPreparingMediaBubble(
        selectedAssets.map((selectedAsset) => ({
          localUri: selectedAsset.uri,
          mediaType: selectedAsset.type === 'video' ? 'video' : 'image',
          contentType: selectedAsset.mimeType,
          width: selectedAsset.width,
          height: selectedAsset.height,
          byteSize: selectedAsset.fileSize,
          durationMs: selectedAsset.duration,
        })),
        albumCaption,
      );
      const uploadStatusId = beginMediaUploadStatus(
        `Preparing ${selectedAssets.length} items...`,
        'Building one ordered, secure media album.',
        'image-multiple-outline',
      );
      try {
        const normalizedAssets = await mapChatAlbumItemsBounded(selectedAssets, async (selectedAsset, index) => {
          const isVideo = selectedAsset.type === 'video';
          const fallbackName = selectedAsset.fileName ?? selectedAsset.uri.split('/').pop()
            ?? `${isVideo ? 'video' : 'photo'}-${index + 1}.${isVideo ? 'mp4' : 'jpg'}`;
          const normalized = isVideo
            ? await prepareChatVideo({
                uri: selectedAsset.uri,
                fileName: fallbackName,
                contentType: selectedAsset.mimeType ?? 'video/mp4',
                sizeBytes: selectedAsset.fileSize,
                durationMs: selectedAsset.duration,
              })
            : await prepareChatImageForSend(selectedAsset, fallbackName, imageSendQuality);
          return {
            localUri: normalized.uri,
            fileName: normalized.fileName,
            contentType: normalized.contentType,
            mediaType: isVideo ? 'video' as const : 'image' as const,
            byteSize: 'sizeBytes' in normalized && typeof normalized.sizeBytes === 'number'
              ? normalized.sizeBytes
              : selectedAsset.fileSize ?? null,
            width: resolvePreparedMediaDimension(normalized, 'width', selectedAsset.width),
            height: resolvePreparedMediaDimension(normalized, 'height', selectedAsset.height),
            durationMs: selectedAsset.duration ?? null,
          };
        }, 2);
        updateMediaUploadStatus(uploadStatusId, 'Queueing media album...', 'Everything will appear together in one message.', 'clock-outline');
        const accepted = await queueMediaAlbum(normalizedAssets, albumCaption, preparingBubble);
        if (accepted && albumCaption && inputTextRevisionRef.current === captionRevision && isCurrentSendThread()) {
          setInputText('');
        }
      } catch (error) {
        discardPreparingMediaBubble(preparingBubble);
        Alert.alert('Media album', getAttachmentUploadErrorMessage(error));
      } finally {
        clearMediaUploadStatus(uploadStatusId);
      }
      return;
    }
    const asset = result.assets?.[0];
    if (!asset?.uri) return;
    const attachmentError = validateChatAttachment({
      kind: asset.type === 'video' ? 'video' : 'image',
      fileName: asset.fileName,
      mimeType: asset.mimeType,
      sizeBytes: asset.fileSize,
      durationMs: asset.duration,
    });
    if (attachmentError) {
      Alert.alert('Attachment unavailable', attachmentError);
      return;
    }
    const preparingBubble = !viewOnceMode
      ? beginPreparingMediaBubble([{
          localUri: asset.uri,
          mediaType: asset.type === 'video' ? 'video' : 'image',
          contentType: asset.mimeType,
          width: asset.width,
          height: asset.height,
          byteSize: asset.fileSize,
          durationMs: asset.duration,
        }])
      : null;
    const mediaKind = asset.type === 'video' ? 'video' : 'photo';
    const uploadStatusId = beginMediaUploadStatus(
      viewOnceMode ? `Securing private ${mediaKind}...` : `Uploading ${mediaKind}...`,
      'Keep this chat open while Betweener prepares your message.',
      viewOnceMode ? 'shield-lock-outline' : 'cloud-upload-outline'
    );
    let queueCandidate: {
      uri: string;
      fileName: string;
      contentType: string;
      mediaType: 'image' | 'video';
      byteSize?: number | null;
      width?: number | null;
      height?: number | null;
    } | null = null;
    let reservation: { scope: ChatMediaReservationScope; assertActive: () => void } | undefined;
    let releaseInsertion: (() => void) | null = null;
    let releasePreparation: (() => void) | null = null;
    const reserveMedia = isMediaReservationEnabled() && !viewOnceMode;
    if (reserveMedia && (!preparingBubble || !user?.id || !activePeerMessageUserId)) {
      discardPreparingMediaBubble(preparingBubble);
      clearMediaUploadStatus(uploadStatusId);
      return;
    }
    if (reserveMedia && user?.id && preparingBubble && activePeerMessageUserId) {
      releaseInsertion = beginMediaReservationInsertion(user.id, activePeerMessageUserId);
      releasePreparation = beginMediaPreparation(user.id, preparingBubble.message.id);
      if (!releaseInsertion || !releasePreparation) {
        releaseInsertion?.(); releasePreparation?.();
        discardPreparingMediaBubble(preparingBubble);
        clearMediaUploadStatus(uploadStatusId);
        Alert.alert('Preparing photo', 'Please wait for the current preparation to finish.');
        return;
      }
    }
    try {
      if (reserveMedia && user?.id && preparingBubble && activePeerMessageUserId) {
        const dispatch = beginChatOutboxDispatch(user.id);
        if (!dispatch) throw new Error('chat_generation_not_verified');
        const assertActive = () => {
          dispatch.assertActive();
          if (!isCurrentSendThread()) throw new Error('chat_media_preparation_thread_changed');
        };
        const generation = await ChatRepository.getMutationGenerationState(user.id);
        assertActive();
        if (generation.phase !== 'NORMAL' || !generation.active) throw new Error('chat_generation_not_verified');
        const scope: ChatMediaReservationScope = {
          ownerUserId: user.id, threadId: activePeerMessageUserId, messageId: preparingBubble.message.id,
          ...generation.active, preparationId: createChatAttachmentId(), kind: 'media',
        };
        const saved = await ChatRepository.reserveMediaPreparation(
          scope, { ...chatMessageToLocalRow(user.id, activePeerMessageUserId, preparingBubble.message), status: 'pending' }, 6, assertActive,
        );
        if (!saved) throw new Error('chat_media_reservation_unavailable');
        reservation = { scope, assertActive };
        releaseInsertion?.(); releaseInsertion = null;
      }
      const fallbackName = asset.fileName ?? asset.uri.split('/').pop() ?? `library-${Date.now()}`;
      const baseContentType = asset.mimeType ?? (asset.type === 'video' ? 'video/mp4' : 'image/jpeg');
      const normalized =
        asset.type !== 'video'
          ? await prepareChatImageForSend(asset, fallbackName, imageSendQuality)
          : await prepareChatVideo({
              uri: asset.uri,
              fileName: fallbackName,
              contentType: baseContentType,
              sizeBytes: asset.fileSize,
              durationMs: asset.duration,
              onProgress: (progress) => updateMediaUploadStatus(
                uploadStatusId,
                'Optimizing video…',
                `${Math.max(1, Math.round(progress * 100))}% · Preparing smooth, secure playback`,
                'auto-fix',
              ),
            });
      queueCandidate = {
        uri: normalized.uri,
        fileName: normalized.fileName,
        contentType: normalized.contentType,
        mediaType: asset.type === 'video' ? 'video' : 'image',
        byteSize:
          'sizeBytes' in normalized && typeof normalized.sizeBytes === 'number'
            ? normalized.sizeBytes
            : asset.fileSize,
        width: resolvePreparedMediaDimension(normalized, 'width', asset.width),
        height: resolvePreparedMediaDimension(normalized, 'height', asset.height),
      };

      if (viewOnceMode) {
        updateMediaUploadStatus(
          uploadStatusId,
          `Securing private ${mediaKind}...`,
          asset.type === 'image'
            ? 'Encrypting this photo for one-time viewing.'
            : 'Encrypting and uploading this media for one-time viewing.',
          'shield-lock-outline'
        );
        await sendEncryptedMediaAttachment({
          uri: normalized.uri,
          fileName: normalized.fileName,
          contentType: normalized.contentType,
          kind: asset.type === 'video' ? 'video' : 'image',
        });
      } else {
        updateMediaUploadStatus(uploadStatusId, `Queueing ${mediaKind}...`,
          'Betweener will upload, verify, and send it safely.', 'clock-outline');
        await queueMediaAttachment({
          localUri: queueCandidate.uri,
          fileName: queueCandidate.fileName,
          contentType: queueCandidate.contentType,
          mediaType: queueCandidate.mediaType,
          byteSize: queueCandidate.byteSize ?? null,
          width: queueCandidate.width ?? null,
          height: queueCandidate.height ?? null,
          durationMs: asset.duration ?? null,
          preparingBubble,
          reservation,
        });
      }
    } catch (error) {
      if (!reservation && !viewOnceMode && queueCandidate && (isLikelyNetworkError(error) || isRetryableUploadError(error))) {
        await queueMediaAttachment({
          localUri: queueCandidate.uri,
          fileName: queueCandidate.fileName,
          contentType: queueCandidate.contentType,
          mediaType: queueCandidate.mediaType,
          byteSize: queueCandidate.byteSize ?? null,
          width: queueCandidate.width ?? null,
          height: queueCandidate.height ?? null,
          durationMs: asset.duration ?? null,
          preparingBubble,
        });
      } else {
        if (!reservation) {
          discardPreparingMediaBubble(preparingBubble);
          Alert.alert('Attachment', getAttachmentUploadErrorMessage(error));
        }
      }
    } finally {
      releaseInsertion?.();
      releasePreparation?.();
      if (reservation && isCurrentSendThread()) setMediaPreparationRecoveryScan((value) => value + 1);
      clearMediaUploadStatus(uploadStatusId);
    }
  }, [
    beginMediaUploadStatus,
    beginPreparingMediaBubble,
    activePeerMessageUserId,
    clearMediaUploadStatus,
    closeAttachmentSheet,
    discardPreparingMediaBubble,
    imageSendQuality,
    isCurrentSendThread,
    mediaUploadStatus,
    sendEncryptedMediaAttachment,
    queueMediaAttachment,
    queueMediaAlbum,
    updateMediaUploadStatus,
    user?.id,
    viewOnceMode,
  ]);

  // A media selection can be interrupted before its source has been safely
  // staged. Preserve its queue position and ask the owner to reselect or
  // cancel, rather than silently dropping it or sending later messages first.
  useEffect(() => {
    if (!isMediaReservationEnabled() || !user?.id || !activePeerMessageUserId || !isCurrentSendThread() || !messagesLoaded) return;
    const dispatch = beginChatOutboxDispatch(user.id);
    if (!dispatch) return;
    let current = true;
    const assertActive = () => {
      dispatch.assertActive();
      if (!isCurrentSendThread()) throw new Error('chat_media_preparation_thread_changed');
    };
    void Promise.all([
      ChatRepository.listMediaPreparations(user.id, activePeerMessageUserId),
      ChatRepository.getMutationGenerationState(user.id),
    ]).then(async ([reservations, generation]) => {
      if (!current || !dispatch.isCurrent() || !isCurrentSendThread() || generation.phase !== 'NORMAL' || !generation.active) return;
      const scope = reservations.find((entry) => entry.kind === 'media' &&
        entry.generationId === generation.active?.generationId && entry.targetId === generation.active?.targetId &&
        !isMediaPreparationActive(entry) && !mediaPreparationPromptedRef.current.has(entry.messageId));
      if (!scope) return;
      const prior = await ChatRepository.getMediaPreparationMessage(scope);
      if (!current || !dispatch.isCurrent() || !isCurrentSendThread() || !prior ||
          isMediaPreparationActive(scope) || mediaPreparationPromptedRef.current.has(scope.messageId) ||
          (prior.message_type !== 'image' && prior.message_type !== 'video')) return;
      const isVideo = prior.message_type === 'video';
      const mediaLabel = isVideo ? 'video' : 'photo';
      mediaPreparationPromptedRef.current.add(scope.messageId);
      Alert.alert(`Finish preparing your ${mediaLabel}`,
        `Choose the ${mediaLabel} again or remove it. Later messages in this chat wait until you decide.`, [
          { text: 'Not now', style: 'cancel' },
          { text: `Remove ${mediaLabel}`, style: 'destructive', onPress: () => {
            void ChatRepository.cancelMediaPreparation(scope, assertActive).then((cancelled) => {
              if (cancelled && isCurrentSendThread()) {
                mediaPreparationPromptedRef.current.delete(scope.messageId);
                setMessages((items) => items.filter((item) => item.id !== scope.messageId));
                flushQueuedSend(scope.ownerUserId);
                setMediaPreparationRecoveryScan((value) => value + 1);
              }
            }).catch(() => { if (isCurrentSendThread()) Alert.alert('Media unavailable', 'Return to this chat to try again.'); });
          } },
          { text: `Choose ${mediaLabel}`, onPress: () => {
            void (async () => {
              const release = beginMediaPreparation(scope.ownerUserId, scope.messageId);
              if (!release) return;
              let completed = false;
              try {
                if (isVideo && !getMediaModerationCapabilities().chatVideoUploads) {
                  Alert.alert('Video sharing is temporarily paused', 'Remove this video or try again when video sharing returns.');
                  return;
                }
                const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
                assertActive();
                if (!permission.granted) {
                  showOpenSettingsPrompt('Photos access', `Turn on photo access in Settings to choose the ${mediaLabel} again.`);
                  return;
                }
                const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: [isVideo ? 'videos' : 'images'], quality: 1, allowsMultipleSelection: false });
                assertActive();
                if (result.canceled || !result.assets?.[0]?.uri) return;
                const asset = result.assets[0];
                if ((isVideo && asset.type !== 'video') || (!isVideo && asset.type === 'video')) {
                  Alert.alert('Attachment unavailable', `Please choose a ${mediaLabel}.`); return;
                }
                const error = validateChatAttachment({ kind: isVideo ? 'video' : 'image', fileName: asset.fileName,
                  mimeType: asset.mimeType, sizeBytes: asset.fileSize, durationMs: asset.duration });
                if (error) { Alert.alert('Attachment unavailable', error); return; }
                const priorRow = await ChatRepository.getMediaPreparationMessage(scope);
                assertActive();
                if (!priorRow || priorRow.message_type !== prior.message_type) throw new Error('chat_media_reservation_projection_missing');
                const nextScope = { ...scope, preparationId: createChatAttachmentId() };
                if (!await ChatRepository.reselectMediaPreparation(scope, nextScope, assertActive)) {
                  throw new Error('chat_media_reservation_no_longer_active');
                }
                const old = localRowToChatMessage(priorRow);
                const attachmentId = createChatAttachmentId();
                const message: MessageType = { ...createPreparingMediaMessage({ id: scope.messageId, senderId: scope.ownerUserId,
                  replyTo: old?.replyTo, items: [{ attachmentId, type: isVideo ? 'video' : 'image', localUri: asset.uri,
                    mimeType: asset.mimeType ?? null, width: asset.width, height: asset.height, byteSize: asset.fileSize,
                    durationMs: asset.duration }] }),
                  replyToId: priorRow.reply_to_message_id };
                const bubble: PreparingMediaBubble = { message, attachmentIds: [attachmentId], mediaGroupId: null };
                const fallback = asset.fileName ?? asset.uri.split('/').pop() ?? `library-${Date.now()}`;
                const normalized = isVideo
                  ? await prepareChatVideo({ uri: asset.uri, fileName: fallback,
                      contentType: asset.mimeType ?? 'video/mp4', sizeBytes: asset.fileSize, durationMs: asset.duration })
                  : await prepareChatImageForSend(asset, fallback, imageSendQuality);
                assertActive();
                if (isVideo && !getMediaModerationCapabilities().chatVideoUploads) {
                  throw new Error('chat_video_upload_disabled');
                }
                const queued = await queueMediaAttachment({ localUri: normalized.uri, fileName: normalized.fileName,
                  contentType: normalized.contentType, mediaType: isVideo ? 'video' : 'image',
                  durationMs: asset.duration ?? null,
                  byteSize: 'sizeBytes' in normalized && typeof normalized.sizeBytes === 'number' ? normalized.sizeBytes : asset.fileSize,
                  width: resolvePreparedMediaDimension(normalized, 'width', asset.width),
                  height: resolvePreparedMediaDimension(normalized, 'height', asset.height),
                  preparingBubble: bubble, reservation: { scope: nextScope, assertActive } });
                if (!queued) throw new Error('chat_media_reservation_no_longer_active');
                completed = true;
              } catch {
                if (isCurrentSendThread()) Alert.alert('Media not ready', `Return to this chat to choose the ${mediaLabel} again or remove it.`);
              } finally {
                release();
                if (completed && isCurrentSendThread()) {
                  mediaPreparationPromptedRef.current.delete(scope.messageId);
                  setMediaPreparationRecoveryScan((value) => value + 1);
                }
              }
            })();
          } },
        ]);
    }).catch(() => {});
    return () => { current = false; };
  }, [activePeerMessageUserId, flushQueuedSend, imageSendQuality, isCurrentSendThread,
    mediaPreparationRecoveryScan, messagesLoaded, queueMediaAttachment, user?.id]);

  const handleDocumentPress = useCallback(async () => {
    if (!getMediaModerationCapabilities().chatDocumentUploads) {
      Alert.alert(
        'File sharing is temporarily paused',
        'Documents will return after malware and content scanning are ready.',
      );
      return;
    }
    if (mediaUploadStatus) {
      Alert.alert('Upload in progress', 'Please wait for the current media upload to finish.');
      return;
    }
    const result = await DocumentPicker.getDocumentAsync({
      copyToCacheDirectory: true,
      multiple: false,
      type: [...CHAT_DOCUMENT_PICKER_MIME_TYPES],
    });
    if (result.canceled) return;
    closeAttachmentSheet();
    const asset = result.assets?.[0];
    if (!asset?.uri) return;
    const attachmentError = validateChatAttachment({
      kind: 'document',
      fileName: asset.name,
      mimeType: asset.mimeType,
      sizeBytes: asset.size,
    });
    if (attachmentError) {
      Alert.alert('Attachment unavailable', attachmentError);
      return;
    }
    const uploadStatusId = beginMediaUploadStatus(
      'Preparing file...',
      asset.name ? `Queueing ${asset.name}` : 'Keep this chat open while Betweener prepares your file.',
      'file-document-outline'
    );
    try {
      const fileName = asset.name ?? asset.uri.split('/').pop() ?? `file-${Date.now()}`;
      const contentType = asset.mimeType ?? 'application/octet-stream';
      updateMediaUploadStatus(
        uploadStatusId,
        'Queueing file...',
        'Betweener will upload and send this file safely.',
        'clock-outline'
      );
      await queueMediaAttachment({
        localUri: asset.uri,
        fileName,
        contentType,
        mediaType: 'document',
        byteSize: asset.size ?? null,
        documentSizeLabel: formatFileSize(asset.size),
        documentTypeLabel: getFileTypeLabel(contentType, fileName),
      });
    } catch (error) {
      Alert.alert('Attachment', getAttachmentUploadErrorMessage(error));
    } finally {
      clearMediaUploadStatus(uploadStatusId);
    }
  }, [
    beginMediaUploadStatus,
    clearMediaUploadStatus,
    closeAttachmentSheet,
    mediaUploadStatus,
    queueMediaAttachment,
    updateMediaUploadStatus,
  ]);

  const handleLocationPress = useCallback(() => {
    if (isChatBlocked) {
      Alert.alert('Messaging unavailable', isBlockedByMe ? 'Unblock to send messages.' : 'You can\'t message this user.');
      return;
    }
    openLocationModal();
  }, [isBlockedByMe, isChatBlocked, openLocationModal]);

  const replyToMessage = useCallback((message: MessageType) => {
    setReplyingTo(message);
    setEditingMessage(null);
    setViewOnceMode(false);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }, []);

  const cancelReply = () => {
    setReplyingTo(null);
  };

  const startEditMessage = useCallback((message: MessageType) => {
    if (!user?.id) return;
    if (message.senderId !== user.id) return;
    if (message.type !== 'text' || message.deletedForAll) return;
    if (message.id.startsWith('temp-')) return;
    composerDraftBeforeEditRef.current = inputTextRef.current;
    setEditingMessage(message);
    setReplyingTo(null);
    setViewOnceMode(false);
    setInputText(message.text || '');
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [user?.id]);

  const cancelEdit = () => {
    setEditingMessage(null);
    setInputText(composerDraftBeforeEditRef.current);
    updateTyping(composerDraftBeforeEditRef.current);
  };

  const triggerActionHaptic = useCallback((style: Haptics.ImpactFeedbackStyle) => {
    Haptics.impactAsync(style).catch(() => {});
  }, []);

  const renderTypingIndicator = () => {
    if (!isTyping || isChatBlocked) return null;

    return (
        <View style={styles.typingContainer}>
          {userAvatar ? (
            <ExpoImage
              source={{ uri: userAvatar }}
              style={styles.typingAvatar}
              cachePolicy="disk"
              contentFit="cover"
              transition={0}
            />
          ) : (
            <Image source={BLOCKED_AVATAR_SOURCE} style={styles.typingAvatar} />
          )}
        <View style={styles.typingBubble}>
          <Animated.View style={styles.typingDots}>
            {[0, 1, 2].map((index) => (
              <Animated.View
                key={index}
                style={[
                  styles.typingDot,
                  {
                    opacity: typingAnimation.interpolate({
                      inputRange: [0, 0.3, 0.6, 1],
                      outputRange: index === 0 ? [0.3, 1, 0.3, 0.3] :
                                   index === 1 ? [0.3, 0.3, 1, 0.3] :
                                   [0.3, 0.3, 0.3, 1],
                    }),
                  },
                ]}
              />
            ))}
          </Animated.View>
        </View>
      </View>
    );
  };

  const getDistanceToBottom = useCallback(() => {
    return getChronologicalListDistanceToBottom(listMetricsRef.current);
  }, []);

  const scheduleBottomViewabilityRefresh = useCallback(() => {
    if (bottomViewabilityRefreshTimerRef.current) {
      clearTimeout(bottomViewabilityRefreshTimerRef.current);
    }
    // Wait for the native scroll event and FlashList layout pass to settle.
    // Recomputing immediately after scrollToIndex can still inspect the old
    // viewport and omit a newly appended final row.
    bottomViewabilityRefreshTimerRef.current = setTimeout(() => {
      bottomViewabilityRefreshTimerRef.current = null;
      const list = flatListRef.current;
      if (!recomputeFlashListViewability(list)) return;
      const { startIndex, endIndex } = list.computeVisibleIndices();
      if (startIndex < 0 || endIndex < startIndex) return;
      const { offsetY, layoutHeight } = listMetricsRef.current;
      if (layoutHeight <= 0) return;
      const viewportEnd = offsetY + layoutHeight;
      const visibleCandidateIds = new Set<string>();
      for (let index = startIndex; index <= endIndex; index += 1) {
        const item = renderedMessages[index];
        const layout = list.getLayout(index);
        if (!item?.id || !layout || layout.height <= 0) continue;
        const visibleHeight = Math.max(
          0,
          Math.min(layout.y + layout.height, viewportEnd) - Math.max(layout.y, offsetY),
        );
        if (visibleHeight / layout.height < 0.5) continue;
        if (!isVisibleReadReceiptCandidate(item, user?.id, activePeerMessageUserId)) continue;
        visibleCandidateIds.add(item.id);
      }
      for (const messageId of viewableReadCandidateIdsRef.current) {
        if (visibleCandidateIds.has(messageId)) continue;
        viewableReadCandidateIdsRef.current.delete(messageId);
        clearPendingReadTimer(messageId);
        visibleReadRetryRef.current?.remove(messageId);
        visibleReadRetryOverflowRef.current.delete(messageId);
      }
      for (const messageId of visibleCandidateIds) {
        viewableReadCandidateIdsRef.current.add(messageId);
        void scheduleMarkAsRead(messageId);
      }
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.info(`[chat][public-read] geometry-visible q=${visibleCandidateIds.size}`);
      }
    }, 50);
  }, [activePeerMessageUserId, clearPendingReadTimer, renderedMessages, scheduleMarkAsRead, user?.id]);

  const ensureInitialScrollToBottom = useCallback(() => {
    if (initialAutoScrollDoneRef.current) return;
    return;
  }, [getDistanceToBottom]);

  const updateJumpToBottomVisibility = useCallback((distanceToBottom: number) => {
    const threshold = keyboardVisibleRef.current ? 240 : 120;
    const shouldShow = distanceToBottom > threshold;
    if (shouldShow !== jumpVisibleRef.current) {
      jumpVisibleRef.current = shouldShow;
      setShowJumpToBottom(shouldShow);
    }
  }, []);

  const handleScroll = useCallback((event: any) => {
    if (!hasAutoScrolledRef.current) return;
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    listMetricsRef.current = {
      contentHeight: contentSize.height,
      layoutHeight: layoutMeasurement.height,
      offsetY: contentOffset.y,
    };
    if (Date.now() < lockAutoScrollUntilRef.current) {
      shouldAutoScrollRef.current = true;
      wasAtBottomRef.current = true;
      updateJumpToBottomVisibility(0);
      return;
    }
    const distanceToBottom = getChronologicalListDistanceToBottom({
      contentHeight: contentSize.height,
      layoutHeight: layoutMeasurement.height,
      offsetY: contentOffset.y,
    });
    const paddingToBottom = keyboardVisibleRef.current ? 200 : 60;
    shouldAutoScrollRef.current =
      distanceToBottom <= paddingToBottom;
    wasAtBottomRef.current = distanceToBottom <= paddingToBottom;
    updateJumpToBottomVisibility(distanceToBottom);
    if (distanceToBottom <= 1) {
      scheduleBottomViewabilityRefresh();
    }
  }, [scheduleBottomViewabilityRefresh, updateJumpToBottomVisibility]);

  const handleStartReached = useCallback(() => {
    if (!paginationUserInitiatedRef.current) return;
    if (!hasMore || loadingEarlierRef.current) return;
    paginationUserInitiatedRef.current = false;
    void loadEarlier();
  }, [hasMore, loadEarlier]);

  useEffect(() => {
    if (!threadBootstrapSettled) return;
    if (messages.length === 0) return;
    if (!hasAutoScrolledRef.current) {
      hasAutoScrolledRef.current = true;
      initialAutoScrollDoneRef.current = true;
      shouldAutoScrollRef.current = true;
      wasAtBottomRef.current = true;
      lockAutoScrollUntilRef.current = Date.now() + 600;
      updateJumpToBottomVisibility(0);
      return;
    }
    const paddingToBottom = keyboardVisibleRef.current ? 200 : 60;
    const distanceToBottom = getDistanceToBottom();
    if (
      !shouldAutoScrollRef.current &&
      distanceToBottom > paddingToBottom
    ) {
      return;
    }
    if (!shouldAutoScrollRef.current) return;
    scheduleIdleTask(() => {
      flatListRef.current?.scrollToEnd({ animated: true });
    });
  }, [messages.length, threadBootstrapSettled, updateJumpToBottomVisibility]);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const onShow = (event: any) => {
      keyboardVisibleRef.current = true;
      const inset =
        Platform.OS === 'ios' ? event?.endCoordinates?.height ?? 0 : 0;
      setKeyboardInset(inset);
      if (getDistanceToBottom() <= 200) {
        shouldAutoScrollRef.current = true;
        scheduleIdleTask(() => {
          flatListRef.current?.scrollToEnd({ animated: true });
        });
      }
    };
    const onHide = () => {
      keyboardVisibleRef.current = false;
      setKeyboardInset(0);
      if (getDistanceToBottom() <= 60) {
        shouldAutoScrollRef.current = true;
        scheduleIdleTask(() => {
          flatListRef.current?.scrollToEnd({ animated: true });
        });
      }
    };

    const showSub = Keyboard.addListener(showEvent, onShow);
    const hideSub = Keyboard.addListener(hideEvent, onHide);
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  messagesRef.current = messages;

  useEffect(() => {
    if (!messagesLoaded || seededMessageAnimationsRef.current) return;
    animatedMessageIdsRef.current = new Set(renderedMessages.map((message) => message.id));
    seededMessageAnimationsRef.current = true;
  }, [messagesLoaded, renderedMessages]);

  useEffect(() => {
    if (visibleDatePlanIds.length === 0) {
      setDatePlanStateById({});
      return;
    }
    let cancelled = false;
    const loadDatePlans = async () => {
      const { data, error } = await supabase
        .from('date_plans')
        .select('*')
        .in('id', visibleDatePlanIds);
      if (error) {
        console.log('[chat] load date plans error', error);
        return;
      }
      if (cancelled || !data) return;
      upsertDatePlanRows(data as DatePlanRow[]);
    };
    void loadDatePlans();
    return () => {
      cancelled = true;
    };
  }, [upsertDatePlanRows, visibleDatePlanIds]);

  useEffect(() => {
    if (!user?.id || !conversationId) return;
    const isCurrentScope = captureOrdinaryChatRealtimeScope(user.id);
    if (!isCurrentScope) return;
    let cancelled = false;
    const channel = supabase
      .channel(`date_plans:${user.id}:${conversationId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'date_plans',
        },
        (payload) => {
          if (cancelled || !isCurrentScope()) return;
          const row = (payload.new || payload.old) as DatePlanRow | undefined;
          if (!row) return;
          const participantIds = [row.creator_user_id, row.recipient_user_id];
          if (!participantIds.includes(user.id) || !participantIds.includes(conversationId)) return;
          upsertDatePlanRows([row]);
        },
      )
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [conversationId, upsertDatePlanRows, user?.id]);

  useEffect(() => {
    viewOnceStatusRef.current = viewOnceStatus;
  }, [viewOnceStatus]);

  const maybeScrollToEnd = useCallback((animated: boolean) => {
    if (!flatListRef.current) return;
    if (scrollRequestRef.current !== null) {
      cancelAnimationFrame(scrollRequestRef.current);
    }
    scrollRequestRef.current = requestAnimationFrame(() => {
      scrollRequestRef.current = null;
      const latestIndex = renderedMessages.length - 1;
      if (latestIndex < 0) return;
      // FlashList can preserve its previous anchor when a row is appended to a
      // start-from-bottom list. Target the exact final message so the row is
      // materialized before viewability and read dwell are evaluated. The
      // journal list ref maps this message index to its timeline index.
      flatListRef.current?.scrollToIndex({
        index: latestIndex,
        animated,
        viewPosition: 1,
      });
      scheduleBottomViewabilityRefresh();
    });
    if (jumpVisibleRef.current) {
      jumpVisibleRef.current = false;
      setShowJumpToBottom(false);
    }
  }, [renderedMessages.length, scheduleBottomViewabilityRefresh]);

  const keyExtractor = useCallback((item: MessageType) => item.id, []);

  const handleMessagesContentSizeChange = useCallback((_width: number, height: number) => {
    listMetricsRef.current.contentHeight = height;
    if (!threadBootstrapSettled) return;
    if (renderedMessages.length === 0) return;
    if (!initialAutoScrollDoneRef.current) return;
    const distanceToBottom = getDistanceToBottom();
    updateJumpToBottomVisibility(distanceToBottom);
    if (
      shouldAutoScrollRef.current &&
      !listInteractionRef.current.dragging &&
      !listInteractionRef.current.momentum
    ) {
      // Data commits can precede FlashList's native content measurement. Run
      // the bottom-follow after that measurement so a newly arrived message is
      // genuinely viewable before read-dwell eligibility is evaluated.
      maybeScrollToEnd(false);
    }
  }, [getDistanceToBottom, maybeScrollToEnd, renderedMessages.length, threadBootstrapSettled, updateJumpToBottomVisibility]);

  const handleMessagesLayout = useCallback((event: any) => {
    const height = event.nativeEvent.layout.height;
    listMetricsRef.current.layoutHeight = height;
    if (!threadBootstrapSettled) return;
    if (renderedMessages.length === 0) return;
    if (!initialAutoScrollDoneRef.current) return;
    const distanceToBottom = getDistanceToBottom();
    const paddingToBottom = keyboardVisibleRef.current ? 200 : 60;
    wasAtBottomRef.current = distanceToBottom <= paddingToBottom;
    updateJumpToBottomVisibility(distanceToBottom);
    if (
      shouldAutoScrollRef.current &&
      !listInteractionRef.current.dragging &&
      !listInteractionRef.current.momentum
    ) {
      maybeScrollToEnd(false);
    }
  }, [ensureInitialScrollToBottom, getDistanceToBottom, maybeScrollToEnd, renderedMessages.length, threadBootstrapSettled, updateJumpToBottomVisibility]);

  const clearFocus = useCallback(() => {
    if (focusTimerRef.current) {
      clearTimeout(focusTimerRef.current);
      focusTimerRef.current = null;
    }
    if (jumpSettleRef.current) {
      clearTimeout(jumpSettleRef.current);
      jumpSettleRef.current = null;
    }
    setFocusedMessageId(null);
  }, []);

  const onScrollBeginDrag = useCallback(() => {
    listInteractionRef.current.dragging = true;
    paginationUserInitiatedRef.current = true;
    setShowReactions(null);
    clearFocus();
    initialAutoScrollDoneRef.current = true;
    initialAutoScrollAttemptsRef.current = 0;
    lockAutoScrollUntilRef.current = 0;
  }, [clearFocus]);

  const onScrollEndDrag = useCallback(() => {
    listInteractionRef.current.dragging = false;
  }, []);

  const onMomentumScrollBegin = useCallback(() => {
    listInteractionRef.current.momentum = true;
  }, []);

  const onMomentumScrollEnd = useCallback(() => {
    listInteractionRef.current.momentum = false;
  }, []);

  const createFreshChatMediaUrl = useCallback(async (storagePath: string) => {
    const result = await resolveChatMediaPath(storagePath, {
      force: true,
      bypassBackoff: true,
    });
    return result?.status === 'ready' ? result.uri : null;
  }, [resolveChatMediaPath]);

  const refreshChatMediaMessage = useCallback((message: MessageType) => {
    reportChatMediaLoadError(message.storagePath);
  }, [reportChatMediaLoadError]);

  const persistRenderedChatMedia = useCallback((
    message: MessageType,
    renderedUri: string,
  ) => {
    if (!mediaOwner?.isCurrent() || !isCurrentSendThread()) return;
    const storagePath = message.storagePath?.trim();
    if (!storagePath || message.isViewOnce || message.type !== 'image' || !renderedUri.startsWith('http')) return;
    void cacheOfflineImage(storagePath, renderedUri, mediaOwner).then((localUri) => {
      if (!localUri || !mediaOwner.isCurrent() || !isCurrentSendThread()) return;
      setCachedImageUris((current) => mediaOwner.isCurrent() && isCurrentSendThread() ? ({
        ...current,
        [storagePath]: localUri,
        [renderedUri]: localUri,
      }) : current);
    });
  }, [isCurrentSendThread, mediaOwner]);

  const retryChatMediaMessage = useCallback((message: MessageType) => {
    if (!networkReady) return;
    void retryChatMediaPath(message.storagePath);
  }, [networkReady, retryChatMediaPath]);

  const openVideoViewer = useCallback(async (
    message: MessageType,
    renderedUrl: string,
    albumIndex = 0,
  ) => {
    if (!mediaOwner?.isCurrent() || !isCurrentSendThread() || message.isViewOnce) return;
    const request = ++imageViewerRequestRef.current;
    const isCurrent = () => mediaOwner.isCurrent() && isCurrentSendThread() &&
      imageViewerRequestRef.current === request;
    const selection = selectChatImageGalleryItem(
      message,
      albumIndex,
      chatMediaUrisByPath,
      renderedUrl,
    );
    const mediaItem = selection.mediaItem;
    const selectedMessage: MessageType = {
      ...selection.message,
      type: 'video',
      storagePath: mediaItem?.storagePath || message.storagePath || null,
      videoUrl: mediaItem?.signedUrl ?? selection.renderedUri ?? renderedUrl,
      offlineVideoUri: mediaItem?.localUri,
      previewStoragePath: mediaItem?.previewStoragePath ?? message.previewStoragePath,
    };
    const selectedRenderedUrl = selection.renderedUri ?? renderedUrl;
    imageViewerSourceRef.current = {
      message,
      renderedUrl: selectedRenderedUrl,
      albumIndex: selection.index,
    };
    setImageViewerAlbumIndex(selection.index);
    setImageViewerAlbumCount(selection.count);
    setImageViewerVisible(false);
    const localUri = selectedMessage.offlineVideoUri
      ?? (selectedMessage.storagePath ? await getOfflineVideoUri(selectedMessage.storagePath, mediaOwner) : null)
      ?? (selectedRenderedUrl ? cachedVideoUris[selectedRenderedUrl] : null);
    if (!isCurrent()) return;
    if (localUri) {
      setVideoViewerUrl(localUri);
      return;
    }

    let playableUrl = selectedMessage.storagePath ? '' : selectedRenderedUrl || selectedMessage.videoUrl || '';
    if (networkReady && selectedMessage.storagePath) {
      const refreshedUrl = await createFreshChatMediaUrl(selectedMessage.storagePath);
      if (!isCurrent()) return;
      if (refreshedUrl) {
        playableUrl = refreshedUrl;
        setMessages((current) => current.map((candidate) =>
          candidate.id === message.id ? { ...candidate, videoUrl: refreshedUrl } : candidate,
        ));
        void cacheOfflineVideo(selectedMessage.storagePath, refreshedUrl, mediaOwner).then((cachedUri) => {
          if (!cachedUri || !isCurrent()) return;
          setCachedVideoUris((current) => isCurrent() ? ({
            ...current,
            [selectedMessage.storagePath as string]: cachedUri,
            [refreshedUrl]: cachedUri,
          }) : current);
        });
      }
    }
    if (!playableUrl) {
      Alert.alert('Video unavailable', networkReady
        ? 'This video could not be opened. Please try again.'
        : 'Reconnect to load this video for the first time.');
      return;
    }
    const resolved = selectedMessage.storagePath
      ? playableUrl
      : cachedVideoUris[playableUrl] ?? await resolveQueuedVideoUri(playableUrl, networkReady, mediaOwner);
    if (!isCurrent()) return;
    setVideoViewerUrl(resolved || playableUrl);
  }, [cachedVideoUris, chatMediaUrisByPath, createFreshChatMediaUrl, isCurrentSendThread, mediaOwner, networkReady]);

  const openImageViewer = useCallback(async (
    message: MessageType,
    renderedUrl: string,
    albumIndex = 0,
  ) => {
    if (!mediaOwner?.isCurrent() || !isCurrentSendThread() || message.isViewOnce) return;
    const selection = selectChatImageGalleryItem(
      message,
      albumIndex,
      chatMediaUrisByPath,
      renderedUrl,
    );
    const selectedMessage = selection.message;
    const selectedRenderedUrl = selection.renderedUri ?? renderedUrl;
    if (!selectedRenderedUrl && !selectedMessage.storagePath) return;
    const requestId = imageViewerRequestRef.current + 1;
    imageViewerRequestRef.current = requestId;
    const isCurrent = () => mediaOwner.isCurrent() && isCurrentSendThread() &&
      imageViewerRequestRef.current === requestId;
    imageViewerSourceRef.current = {
      message,
      renderedUrl: selectedRenderedUrl,
      albumIndex: selection.index,
    };
    setImageViewerAlbumIndex(selection.index);
    setImageViewerAlbumCount(selection.count);
    setImageViewerError(false);
    setImageViewerLoading(true);
    setImageViewerVisible(true);
    // Open immediately. TestFlight must never look unresponsive while a private URL is refreshed.
    setImageViewerUrl(selectedMessage.storagePath && selectedRenderedUrl.startsWith('http')
      ? null : selectedRenderedUrl || null);

    const resolution = await resolveChatImageViewerUri(selectedMessage, selectedRenderedUrl, {
      online: networkReady,
      findCachedUri: async (sourceKey) =>
        isCurrent() ? cachedImageUris[sourceKey] ?? await getOfflineImageUri(sourceKey, mediaOwner) : null,
      localUriExists: async (uri) => {
        if (!uri.startsWith('file://') && !uri.startsWith('content://')) return true;
        try {
          return (await FileSystem.getInfoAsync(uri)).exists;
        } catch {
          return false;
        }
      },
      createSignedUrl: async (storagePath) => {
        if (!isCurrent()) return null;
        const result = await resolveChatMediaPath(storagePath, {
          force: true,
          bypassBackoff: true,
        });
        return isCurrent() && result?.status === 'ready' ? result.uri : null;
      },
      cacheRemoteImage: (key, uri) => isCurrent() ? cacheOfflineImage(key, uri, mediaOwner) : Promise.resolve(null),
    });

    if (!isCurrent()) return;
    if (resolution.cachedUri) {
      setCachedImageUris((current) => {
        if (!isCurrent()) return current;
        const next = { ...current };
        if (selectedRenderedUrl) next[selectedRenderedUrl] = resolution.cachedUri!;
        if (resolution.cacheKey) next[resolution.cacheKey] = resolution.cachedUri!;
        if (resolution.refreshedRemoteUri) next[resolution.refreshedRemoteUri] = resolution.cachedUri!;
        return next;
      });
    }
    if (!resolution.uri) {
      setImageViewerLoading(false);
      setImageViewerError(true);
      return;
    }
    if (resolution.uri !== selectedRenderedUrl) {
      setImageViewerLoading(true);
      setImageViewerError(false);
    }
    setImageViewerUrl(resolution.uri);
  }, [cachedImageUris, chatMediaUrisByPath, isCurrentSendThread, mediaOwner, networkReady, resolveChatMediaPath]);

  const retryImageViewer = useCallback(() => {
    const source = imageViewerSourceRef.current;
    if (!source) return;
    void openImageViewer(source.message, source.renderedUrl, source.albumIndex);
  }, [openImageViewer]);

  const moveMediaViewer = useCallback((direction: -1 | 1) => {
    const source = imageViewerSourceRef.current;
    if (!source) return;
    const mediaItems = getMessageMediaItems(source.message);
    const mediaCount = mediaItems.length;
    if (mediaCount <= 1) return;
    const nextIndex = source.albumIndex + direction;
    if (nextIndex < 0 || nextIndex >= mediaCount) return;
    const nextSelection = selectChatImageGalleryItem(
      source.message,
      nextIndex,
      chatMediaUrisByPath,
    );
    if (mediaItems[nextIndex]?.type === 'video') {
      void openVideoViewer(source.message, nextSelection.renderedUri ?? '', nextIndex);
      return;
    }
    setVideoViewerUrl(null);
    void openImageViewer(source.message, nextSelection.renderedUri ?? '', nextIndex);
  }, [chatMediaUrisByPath, openImageViewer, openVideoViewer]);

  const retryCurrentAlbumViewerItem = useCallback(() => {
    const source = imageViewerSourceRef.current;
    if (!source) return;
    const mediaItem = getMessageMediaItems(source.message)[source.albumIndex];
    if (mediaItem?.type === 'video') {
      void openVideoViewer(source.message, source.renderedUrl, source.albumIndex);
      return;
    }
    void openImageViewer(source.message, source.renderedUrl, source.albumIndex);
  }, [openImageViewer, openVideoViewer]);

  const handleOpenDocument = useCallback(async (message: MessageType) => {
    if (!mediaOwner?.isCurrent() || !isCurrentSendThread() || message.isViewOnce) return;
    const doc = message.document;
    if (!doc) return;
    const request = ++documentViewerRequestRef.current;
    const isCurrent = () => mediaOwner.isCurrent() && isCurrentSendThread() &&
      documentViewerRequestRef.current === request;
    const documentCacheKey = message.storagePath
      ? `document:${message.storagePath}`
      : `document:${doc.url}`;
    let remoteUrl = !message.storagePath && doc.url?.startsWith('http') ? doc.url : null;
    let url = await findOfflineAttachment(documentCacheKey, mediaOwner) ??
      (message.storagePath && doc.url?.startsWith('http') ? null : doc.url);
    if (!isCurrent()) return;
    if (!url?.startsWith('file://') && networkReady) {
      remoteUrl = message.storagePath
        ? await createFreshChatMediaUrl(message.storagePath)
        : url;
      if (!isCurrent()) return;
      if (remoteUrl) {
        url =
          await cacheOfflineAttachment({
            sourceKey: documentCacheKey,
            remoteUri: remoteUrl,
            category: 'document',
            fileName: doc.name,
            owner: mediaOwner,
          }) ?? remoteUrl;
      }
    }
    if (!isCurrent()) return;
    if (!url) {
      Alert.alert('Document unavailable', networkReady
        ? 'This document could not be opened. Please try again.'
        : 'Reconnect to open this document for the first time.');
      return;
    }
    const typeLabel = doc.typeLabel?.toLowerCase() ?? '';
    const ext = doc.name.split('?')[0].split('.').pop()?.toLowerCase()
      ?? url.split('?')[0].split('.').pop()?.toLowerCase()
      ?? '';
    if (typeLabel === 'image' || ['jpg', 'jpeg', 'png', 'webp', 'heic', 'gif'].includes(ext)) {
      setImageViewerUrl(url);
      setImageViewerVisible(true);
      return;
    }
    if (typeLabel === 'video' || ['mp4', 'mov', 'm4v', 'webm'].includes(ext)) {
      void openVideoViewer(message, url);
      return;
    }
    const isPdf = typeLabel === 'pdf' || ext === 'pdf';
    const isText = typeLabel === 'txt' || ext === 'txt' || ext === 'text';
    if (isPdf && Platform.OS === 'android') {
      try {
        if (url.startsWith('file://')) {
          const contentUri = await FileSystem.getContentUriAsync(url);
          const IntentLauncher = await import('expo-intent-launcher');
          if (!isCurrent()) return;
          await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
            data: contentUri,
            flags: 1, // FLAG_GRANT_READ_URI_PERMISSION
            type: 'application/pdf',
          });
          return;
        }
        await WebBrowser.openBrowserAsync(url, {
          presentationStyle: WebBrowser.WebBrowserPresentationStyle.FULL_SCREEN,
          controlsColor: theme.tint,
        });
        return;
      } catch {
        if (!isCurrent()) return;
        if (networkReady) {
          const fallbackUrl = message.storagePath
            ? await createFreshChatMediaUrl(message.storagePath)
            : remoteUrl;
          if (!isCurrent()) return;
          if (fallbackUrl) {
            await WebBrowser.openBrowserAsync(fallbackUrl, {
              presentationStyle: WebBrowser.WebBrowserPresentationStyle.FULL_SCREEN,
              controlsColor: theme.tint,
            });
            return;
          }
        }
        Alert.alert(
          'PDF viewer unavailable',
          networkReady
            ? 'No compatible PDF viewer was found on this device.'
            : 'Reconnect to open this PDF, or install a PDF viewer for offline access.',
        );
        return;
      }
    }
    if (isPdf || isText) {
      try {
        const prepared = await prepareChatDocumentPreview({
          sourceUri: url,
          fileName: doc.name,
          isCurrent,
        });
        if (!isCurrent()) {
          await prepared.cleanup();
          return;
        }
        const nextViewer = { ...prepared, title: doc.name };
        const previousViewer = documentViewerRef.current;
        documentViewerRef.current = nextViewer;
        setDocumentViewer(nextViewer);
        if (previousViewer) void previousViewer.cleanup().catch(() => {});
      } catch {
        if (!isCurrent()) return;
        Alert.alert(
          'Document unavailable',
          'The downloaded copy could not be prepared for viewing. Please try again.',
        );
      }
      return;
    }

    // Office formats need the platform document renderer. Never hand it a
    // sandboxed file:// URL: iOS cannot grant Safari access to the app cache.
    if (!networkReady) {
      Alert.alert(
        'Reconnect to open this document',
        'This file format needs a secure online preview. PDFs remain available offline.',
      );
      return;
    }
    if (message.storagePath) {
      remoteUrl = await createFreshChatMediaUrl(message.storagePath);
    }
    if (!isCurrent()) return;
    if (!remoteUrl) {
      Alert.alert('Document unavailable', 'A secure preview link could not be created. Please try again.');
      return;
    }
    await WebBrowser.openBrowserAsync(remoteUrl, {
      presentationStyle: WebBrowser.WebBrowserPresentationStyle.FULL_SCREEN,
      controlsColor: theme.tint,
    });
  }, [createFreshChatMediaUrl, isCurrentSendThread, mediaOwner, networkReady, openVideoViewer, theme.tint]);

  const openChatExternalLink = useCallback((rawUrl: string) => {
    const link = normalizeChatLink(rawUrl);
    if (!link) {
      Alert.alert('Link unavailable', 'Betweener could not verify this link.');
      return;
    }
    const transportWarning = link.secure
      ? 'This link opens outside Betweener. Continue only if you trust the destination.'
      : 'This connection is not encrypted. Continue only if you recognise and trust the destination.';
    Alert.alert(
      'Open external link?',
      `${link.host}\n\n${transportWarning}`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Open link',
          onPress: () => {
            void WebBrowser.openBrowserAsync(link.normalizedUrl, {
              presentationStyle: WebBrowser.WebBrowserPresentationStyle.FULL_SCREEN,
              controlsColor: theme.tint,
            }).catch(() => {
              Alert.alert('Link unavailable', 'This link could not be opened.');
            });
          },
        },
      ],
    );
  }, [theme.tint]);

  const onViewableItemsChanged = useCallback(
    ({
      viewableItems,
      changed,
    }: {
      viewableItems: { item?: MessageType | null }[];
      changed?: { item?: MessageType | null; isViewable: boolean }[];
    }) => {
      let candidateCount = 0;
      changed?.forEach(({ item, isViewable }) => {
        if (!item?.id) return;
        if (isViewable && isVisibleReadReceiptCandidate(item, user?.id, activePeerMessageUserId)) {
          viewableReadCandidateIdsRef.current.add(item.id);
          return;
        }
        viewableReadCandidateIdsRef.current.delete(item.id);
        clearPendingReadTimer(item.id);
        visibleReadRetryRef.current?.remove(item.id);
        visibleReadRetryOverflowRef.current.delete(item.id);
      });
      viewableItems.forEach(({ item }) => {
        if (!item?.id) return;
        if (isVisibleReadReceiptCandidate(item, user?.id, activePeerMessageUserId)) {
          candidateCount += 1;
          viewableReadCandidateIdsRef.current.add(item.id);
          scheduleMarkAsRead(item.id);
        }
      });
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        const visibleMessages = viewableItems.flatMap(({ item }) => item ? [item] : []);
        const incoming = visibleMessages.filter((item) => item.senderId === activePeerMessageUserId).length;
        const canonicalIncoming = visibleMessages.filter((item) =>
          item.senderId === activePeerMessageUserId && isCanonicalReceiptMessageId(item.id),
        ).length;
        const readIncoming = visibleMessages.filter((item) =>
          item.senderId === activePeerMessageUserId && Boolean(item.canonicalReceipt?.readAt),
        ).length;
        const canonicalUnreadIncoming = visibleMessages.filter((item) =>
            item.senderId === activePeerMessageUserId && isCanonicalReceiptMessageId(item.id) &&
            item.type !== 'system' && !item.deletedForAll && !item.canonicalReceipt?.readAt,
          ).length;
        const latestMessage = messagesRef.current[messagesRef.current.length - 1];
        const latestVisible = Boolean(latestMessage && visibleMessages.some((item) => item.id === latestMessage.id));
        const latestEligible = isVisibleReadReceiptCandidate(latestMessage, user?.id, activePeerMessageUserId);
        console.info(
          `[chat][public-read] view v=${viewableItems.length} d=${changed?.length ?? 0} i=${incoming} c=${canonicalIncoming} r=${readIncoming} u=${canonicalUnreadIncoming} q=${candidateCount} l=${latestVisible ? 1 : 0} e=${latestEligible ? 1 : 0} a=${shouldAutoScrollRef.current ? 1 : 0}`,
        );
      }
    },
    [activePeerMessageUserId, clearPendingReadTimer, scheduleMarkAsRead, user?.id]
  );

  const resetImageScale = useCallback(() => {
    imageScaleRef.current = 1;
    imageScaleBase.setValue(1);
    imagePinchScale.setValue(1);
  }, [imagePinchScale, imageScaleBase]);

  const onImagePinchEvent = useMemo(
    () =>
      Animated.event([{ nativeEvent: { scale: imagePinchScale } }], {
        useNativeDriver: true,
      }),
    [imagePinchScale]
  );

  const onImagePinchStateChange = useCallback(
    (event: any) => {
      if (event.nativeEvent.oldState === State.ACTIVE) {
        const nextScale = Math.max(1, Math.min(imageScaleRef.current * event.nativeEvent.scale, 3));
        imageScaleRef.current = nextScale;
        imageScaleBase.setValue(nextScale);
        imagePinchScale.setValue(1);
      }
    },
    [imagePinchScale, imageScaleBase]
  );

  const closeImageViewer = useCallback(() => {
    imageViewerRequestRef.current += 1;
    imageViewerSourceRef.current = null;
    setImageViewerVisible(false);
    setImageViewerLoading(false);
    setImageViewerError(false);
    setImageViewerAlbumIndex(0);
    setImageViewerAlbumCount(1);
    resetImageScale();
    setImageViewerUrl(null);
  }, [resetImageScale]);

  const closeVideoViewer = useCallback(() => {
    imageViewerRequestRef.current += 1;
    imageViewerSourceRef.current = null;
    setImageViewerAlbumIndex(0);
    setImageViewerAlbumCount(1);
    setVideoViewerUrl(null);
  }, []);

  const closeDocumentViewer = useCallback(() => {
    documentViewerRequestRef.current += 1;
    const current = documentViewerRef.current;
    documentViewerRef.current = null;
    setDocumentViewer(null);
    if (current) void current.cleanup().catch(() => {});
  }, []);

  useLayoutEffect(() => () => {
    closeImageViewer();
    closeVideoViewer();
    closeDocumentViewer();
    voicePlaybackRequestRef.current += 1;
    void stopVoicePlayback();
    setCachedImageUris({});
    setCachedVideoUris({});
  }, [closeDocumentViewer, closeImageViewer, closeVideoViewer, isCurrentSendThread, mediaOwner, stopVoicePlayback]);

  useEffect(() => {
    if (imageViewerUrl) {
      resetImageScale();
    }
  }, [imageViewerUrl, resetImageScale]);

  useEffect(() => {
    return () => {
      if (focusTimerRef.current) {
        clearTimeout(focusTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      stopRecordingTimer();
      recordingPulseRef.current?.stop();
      if (recordingRef.current) {
        recordingRef.current.stop().catch(() => {});
        recordingRef.current = null;
      }
      if (voiceSoundRef.current) {
        voiceSoundRef.current.pause();
        voiceSoundRef.current.remove();
        voiceSoundRef.current = null;
      }
      if (voicePreviewSoundRef.current) {
        voicePreviewSoundRef.current.pause();
        voicePreviewSoundRef.current.remove();
        voicePreviewSoundRef.current = null;
      }
    };
  }, [stopRecordingTimer]);

  const renderLoadEarlier = useCallback(() => {
    if (renderedMessages.length === 0) return null;
    if (!hasMore) return <View style={styles.loadEarlierSpacer} />;
    return (
      <View style={styles.loadEarlierContainer}>
        <TouchableOpacity
          style={styles.loadEarlierButton}
          onPress={loadEarlier}
          disabled={loadingEarlier}
        >
          <Text style={styles.loadEarlierText}>
            {loadingEarlier ? 'Loading...' : 'Load earlier'}
          </Text>
        </TouchableOpacity>
      </View>
    );
  }, [hasMore, loadEarlier, loadingEarlier, renderedMessages.length]);

  const {
    reportModalVisible,
    reportReasonId,
    setReportReasonId,
    reportDetails,
    setReportDetails,
    reportShouldBlock,
    setReportShouldBlock,
    reportEvidenceMessage,
    reportSubmitting,
    momentViewerVisible,
    momentViewerUserId,
    chatSearchVisible,
    mediaHubVisible,
    mediaTab,
    setMediaTab,
    handleGoBack,
    handleHeaderPress,
    handleCloseMomentViewer,
    closeReportModal,
    submitReport,
    confirmUnblockUser,
    closeChatSearch,
    closeMediaHub,
    handleToggleMute,
    handleReportMessage,
    handleOpenHeaderMenu,
    handleHeaderLongPress,
  } = useChatThreadScreenUi({
    userId: user?.id,
    routeId,
    conversationId,
    activePeerMessageUserId,
    peerProfileId,
    resolvedPeerProfileId: peerProfile?.id ?? null,
    peerHasLeftBetweener,
    peerHasMoment,
    isChatBlocked,
    isBlockedByMe,
    canPlanDate,
    datePlanUnlockReason,
    headerStatusLabel,
    conversationSignal,
    userName,
    chatPrefsStorageKey: CHAT_PREFS_STORAGE_KEY,
    headerHintStorageKey: HEADER_HINT_STORAGE_KEY,
    blockedByMeValue: BLOCKED_BY_ME,
    reportReasons: REPORT_REASONS,
    showHeaderHint,
    setShowHeaderHint,
    headerHintOpacity,
    headerHintDismissedRef,
    chatPrefsStateRef,
    applyChatPrefsState,
    triggerChatActionToast,
    openDatePlannerUnlocked,
    handleOpenDatePlanner,
    fetchMessages,
    fetchHiddenMessages,
    updateHiddenMessageIds,
    setMessages,
    setHasMore,
    setOldestTimestamp,
    setBlockStatus,
    setChatSearchQuery,
    remoteMutationsEnabled: chatTransportReady && networkReady,
  });

  const openSearchResult = useCallback((result: MessageType) => {
    const alreadyLoaded = messagesRef.current.some((message) => message.id === result.id);
    if (!alreadyLoaded) {
      setMessages((current) =>
        linkReplies(
          [...current, result].sort((left, right) => left.timestamp.getTime() - right.timestamp.getTime()),
        ),
      );
    }
    closeChatSearch();
    setTimeout(() => jumpToMessage(result.id), alreadyLoaded ? 50 : 180);
  }, [closeChatSearch, jumpToMessage, linkReplies]);

  const reportEvidencePreview = useMemo(
    () => getReportEvidencePreview(reportEvidenceMessage),
    [reportEvidenceMessage]
  );

  const dismissPendingLocalMessage = useCallback(async (message: MessageType) => {
    if (!user?.id || !activePeerMessageUserId) return false;
    const isGuarded = isGuardedPendingMessage(message);
    const isCurrentGuardedDraft = () => isCurrentSendThread() && mediaOwner?.isCurrent() === true;
    if (isGuarded && (message.senderId !== user.id || !isCurrentGuardedDraft())) return false;
    const localMessageId = message.clientMessageId ?? message.id;
    try {
      const cancelled = await ChatOutboxService.cancelMessage(
        user.id,
        localMessageId,
        isGuarded ? { discardFailedLocally: message.status === 'failed' } : undefined,
      );
      if (isGuarded) {
        if (isCurrentGuardedDraft()) {
          if (cancelled) {
            setMessages((current) => isCurrentGuardedDraft()
              ? current.filter((entry) => entry.id !== message.id || entry.senderId !== user.id)
              : current);
          } else {
            Alert.alert('Unable to remove message', 'The send may already be in progress or confirmed.');
          }
        }
        return cancelled;
      }
      const remaining = cancelled
        ? null
        : await ChatRepository.getOutboxItem(user.id, localMessageId);
      if (!cancelled && remaining && remaining.status !== 'cancelled') {
        Alert.alert(
          'Unable to remove message',
          'The upload is still being cancelled. Check your connection and try again.',
        );
        return false;
      }
      await ChatRepository.deleteMessages(
        user.id,
        activePeerMessageUserId,
        [message.id, localMessageId],
      );
      setMessages((current) => current.filter((entry) => entry.id !== message.id));
      return true;
    } catch (error) {
      console.log('[chat] dismiss pending local message error', error);
      if (!isGuarded || isCurrentGuardedDraft()) {
        Alert.alert('Unable to remove message', 'Please check your connection and try again.');
      }
      return false;
    }
  }, [activePeerMessageUserId, isCurrentSendThread, mediaOwner, user?.id]);

  const hideMessageForMe = useCallback(async (message: MessageType) => {
    if (!user?.id || !activePeerMessageUserId) return;
    closeMessageActions();
    setShowReactions(null);

    if (message.id.startsWith('temp-')) {
      await dismissPendingLocalMessage(message);
      return;
    }
    if (!requireChatTransport('Hiding a message')) return;

    const nextSet = new Set(hiddenMessageIdsRef.current);
    nextSet.add(message.id);
    updateHiddenMessageIds(Array.from(nextSet));
    setMessages((prev) => prev.filter((msg) => msg.id !== message.id));

    const { error } = await ChatThreadActionsService.hideMessageForUser({
      messageId: message.id,
      currentUserId: user.id,
      peerUserId: activePeerMessageUserId,
    });

    if (error) {
      console.log('[chat] hide message error', error);
      Alert.alert('Hide message', 'Unable to hide this message right now.');
      await fetchHiddenMessages();
      await refreshThread();
      return;
    }

    void ChatRepository.deleteMessages(user.id, activePeerMessageUserId, [message.id]).catch((deleteError) =>
      console.log('[chat] delete hidden local message error', deleteError),
    );
  }, [activePeerMessageUserId, closeMessageActions, dismissPendingLocalMessage, fetchHiddenMessages, refreshThread, requireChatTransport, updateHiddenMessageIds, user?.id]);

  const deleteMessageForEveryone = useCallback(async (message: MessageType) => {
    if (!user?.id || !isCurrentSendThread()) return;
    if (message.deletedForAll || message.senderId !== user.id) return;
    closeMessageActions();
    setShowReactions(null);

    if (message.id.startsWith('temp-')) {
      await dismissPendingLocalMessage(message);
      return;
    }
    if (!requireChatTransport('Deleting a message for everyone')) return;

    const deletedAt = new Date();
    const deletedMessage: MessageType = {
      ...message,
      type: 'text',
      text: 'Message deleted',
      deletedForAll: true,
      deletedAt,
      deletedBy: user.id,
      imageUrl: undefined,
      videoUrl: undefined,
      document: undefined,
      location: undefined,
      voiceMessage: undefined,
      reactions: [],
    };
    setMessages((prev) =>
      applyDeleteMessageForEveryone({
        items: prev,
        messageId: message.id,
        deletedAt,
        deletedBy: user.id,
      })
    );
    if (activePeerMessageUserId) {
      void ChatRepository.upsertMessages(user.id, activePeerMessageUserId, [
        chatMessageToLocalRow(user.id, activePeerMessageUserId, deletedMessage),
      ]).catch((localError) => console.log('[chat] local delete tombstone persist error', localError));
    }

    const { error } = await ChatThreadActionsService.deleteMessageForEveryone({
      messageId: message.id,
      currentUserId: user.id,
      deletedAtIso: deletedAt.toISOString(),
    });

    if (!isCurrentSendThread()) return;
    if (error) {
      console.log('[chat] delete message error', error);
      Alert.alert('Delete message', 'Unable to delete this message for everyone.');
      await refreshThread();
      return;
    }
    if (mediaOwner?.isCurrent()) {
      const paths = new Set([
        message.storagePath,
        message.previewStoragePath,
        ...(message.mediaItems ?? []).flatMap((item) => [item.storagePath, item.previewStoragePath]),
      ]);
      for (const path of paths) {
        if (!path) continue;
        void removeOfflineImage(path, mediaOwner);
        void removeOfflineVideo(path, mediaOwner);
      }
    }
  }, [activePeerMessageUserId, closeMessageActions, dismissPendingLocalMessage, isCurrentSendThread, mediaOwner, refreshThread, requireChatTransport, user?.id]);

  const pinMessage = useCallback(async (message: MessageType) => {
    if (!user?.id || !conversationId) return;
    if (message.id.startsWith('temp-')) return;
    if (!requireChatTransport('Pinning a message')) return;
    updatePinnedMessageIds(addPinnedMessageId(Array.from(pinnedMessageIdsRef.current), message.id));
    const { error } = await ChatThreadActionsService.pinMessageForUser({
      messageId: message.id,
      currentUserId: user.id,
      peerUserId: conversationId,
    });
    if (error) {
      console.log('[chat] pin message error', error);
      Alert.alert('Pin message', 'Unable to pin this message right now.');
      await fetchPinnedMessages();
    }
  }, [conversationId, fetchPinnedMessages, requireChatTransport, updatePinnedMessageIds, user?.id]);

  const unpinMessage = useCallback(async (message: MessageType) => {
    if (!user?.id || !conversationId) return;
    if (message.id.startsWith('temp-')) return;
    if (!requireChatTransport('Unpinning a message')) return;
    updatePinnedMessageIds(removePinnedMessageId(Array.from(pinnedMessageIdsRef.current), message.id));
    const { error } = await ChatThreadActionsService.unpinMessageForUser({
      messageId: message.id,
      currentUserId: user.id,
    });
    if (error) {
      console.log('[chat] unpin message error', error);
      Alert.alert('Unpin message', 'Unable to unpin this message right now.');
      await fetchPinnedMessages();
    }
  }, [conversationId, fetchPinnedMessages, requireChatTransport, updatePinnedMessageIds, user?.id]);

  const handleToggleMessagePin = useCallback(
    (message: MessageType, isPinned: boolean) => {
      if (isPinned) {
        void unpinMessage(message);
      } else {
        void pinMessage(message);
      }
    },
    [pinMessage, unpinMessage]
  );

  const handlePinnedUnpin = useCallback(() => {
    if (!primaryPinnedMessage) return;
    void unpinMessage(primaryPinnedMessage);
    setPinnedBannerExpanded(false);
  }, [primaryPinnedMessage, setPinnedBannerExpanded, unpinMessage]);

  useEffect(() => {
    if (!reactionSheetVisible || !reactionSheetMessage) return;
    const userIds = Array.from(
      new Set((reactionSheetMessage.reactions ?? []).map((reaction) => reaction.userId))
    ).filter(Boolean);
    if (userIds.length === 0) return;
    const missing = userIds.filter((id) => !reactionProfiles[id]);
    if (missing.length === 0) return;
    let isMounted = true;
    setReactionProfilesLoading(true);
    supabase
      .from('profiles')
      .select('user_id,full_name,avatar_url,account_state,deleted_at')
      .in('user_id', missing)
      .then(({ data, error }) => {
        if (!isMounted) return;
        if (error) {
          console.log('[chat] reaction profiles error', error);
          setReactionProfilesLoading(false);
          return;
        }
        setReactionProfiles((prev) => {
          const next = { ...prev };
          (data || []).forEach((row: any) => {
            next[row.user_id] = {
              name: getUserFacingDisplayName(row, 'Unknown'),
              avatar: row.avatar_url || null,
            };
          });
          return next;
        });
        setReactionProfilesLoading(false);
      });
    return () => {
      isMounted = false;
    };
  }, [reactionProfiles, reactionSheetMessage, reactionSheetVisible]);

  const handleCopyMessage = useCallback(async (message: MessageType) => {
    if (message.isViewOnce) {
      Alert.alert('Copy', 'View once messages cannot be copied.');
      return;
    }
    let textToCopy = '';
    if (message.type === 'text') {
      textToCopy = message.text || '';
    } else if (message.type === 'image') {
      textToCopy = message.imageUrl || '';
    } else if (message.type === 'video') {
      textToCopy = message.videoUrl || '';
    } else if (message.type === 'document') {
      textToCopy = message.document?.url || '';
    } else if (message.type === 'location') {
      textToCopy = message.location?.mapLink || `${message.location?.lat},${message.location?.lng}`;
    }
    if (!textToCopy) {
      Alert.alert('Copy', 'Nothing to copy from this message.');
      return;
    }
    try {
      await Clipboard.setStringAsync(textToCopy);
      Haptics.selectionAsync().catch(() => {});
      Alert.alert('Copied', 'Message copied to clipboard.');
    } catch (error) {
      console.log('[chat] copy message error', error);
      Alert.alert('Copy', 'Unable to copy this message right now.');
    }
  }, []);

  const handleDeleteAction = useCallback((message: MessageType) => {
    if (message.senderId === user?.id && !message.deletedForAll) {
      if (isGuardedPendingMessage(message)) {
        if (!isCurrentSendThread() || !mediaOwner?.isCurrent()) return;
        const failed = message.status === 'failed';
        Alert.alert(
          failed ? 'Remove failed draft?' : 'Stop sending locally?',
          failed
            ? 'This removes the local failed draft only.'
            : 'This stops a send that has yet to start. A message already accepted by the server stays in the conversation.',
          [
            { text: 'Keep message', style: 'cancel' },
            {
              text: failed ? 'Remove draft' : 'Stop sending',
              style: 'destructive',
              onPress: () => {
                if (!isCurrentSendThread() || !mediaOwner?.isCurrent()) return;
                closeMessageActions();
                setShowReactions(null);
                void dismissPendingLocalMessage(message);
              },
            },
          ],
        );
        return;
      }
      Alert.alert(
        'Delete message?',
        'Choose how you want to delete this message.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Delete for me', style: 'destructive', onPress: () => hideMessageForMe(message) },
          { text: 'Delete for everyone', style: 'destructive', onPress: () => deleteMessageForEveryone(message) },
        ]
      );
      return;
    }
    void hideMessageForMe(message);
  }, [closeMessageActions, deleteMessageForEveryone, dismissPendingLocalMessage, hideMessageForMe, isCurrentSendThread, mediaOwner, user?.id]);

  const renderMessage = useCallback(
    ({ item, index, journalBoundaryBefore = false, journalBoundaryAfter = false }: { item: MessageType; index: number; journalBoundaryBefore?: boolean; journalBoundaryAfter?: boolean }) => {
      const meta = messageRenderMetaById.get(item.id);
      const isSystemMessage = item.type === 'system' || item.isSystem;
      const isMyMessage = meta?.isMyMessage ?? (!isSystemMessage && item.senderId === (user?.id || ''));
      const prevMessage = messagesRef.current[index - 1];
      const isGroupedWithPrev = !journalBoundaryBefore && (meta?.isGroupedWithPrev ?? false);
      const isGroupedWithNext = !journalBoundaryAfter && (meta?.isGroupedWithNext ?? false);
      const showAvatar = journalBoundaryAfter ? !isMyMessage && !isSystemMessage : meta?.showAvatar ?? false;
      const showAvatarSpacer = meta?.showAvatarSpacer ?? false;
      const shouldAnimateEntry =
        seededMessageAnimationsRef.current &&
        !animatedMessageIdsRef.current.has(item.id);
      if (shouldAnimateEntry) {
        animatedMessageIdsRef.current.add(item.id);
      }
      const isPlaying = playingVoiceId === item.id;
      const isReactionOpen = showReactions === item.id;
      const isFocused = focusedMessageId === item.id;
      const isActionPinned = meta?.isActionPinned ?? false;
      const timeLabel = meta?.timeLabel ?? formatTime(item.timestamp);
      const showDateSeparator =
        meta?.showDateSeparator ??
        (!prevMessage || !isSameDay(prevMessage.timestamp, item.timestamp));
      const imageSize = meta?.imageSize;
      const cachedImageUrl = meta?.cachedImageUrl;
      const cachedVideoUrl = meta?.cachedVideoUrl;
      const mediaUrisByPath = meta?.mediaUrisByPath;
      const mediaFailure = meta?.mediaFailure;
      const viewOnceViewedByMe = meta?.viewOnceViewedByMe ?? false;
      const viewOnceViewedByPeer = meta?.viewOnceViewedByPeer ?? false;
      const rowHighlightQuery =
        item.type === 'text' && matchMessageIdSet.has(item.id) ? trimmedChatSearchQuery : undefined;
      const rowHighlightPress = rowHighlightQuery ? jumpToNextMatch : undefined;
      const rowDatePlanActionId = item.type === 'date_plan' ? datePlanActionId : null;
      const rowDatePlanCalendarActionId = item.type === 'date_plan' ? datePlanCalendarActionId : null;

      return (
        <MessageRow
          showDateSeparator={showDateSeparator}
          dateLabel={formatDayLabel(item.timestamp)}
          styles={styles}
        >
          <MessageRowItem
            item={item}
            isMyMessage={isMyMessage}
            showAvatar={showAvatar}
            showAvatarSpacer={showAvatarSpacer}
            isGroupedWithPrev={isGroupedWithPrev}
            isGroupedWithNext={isGroupedWithNext}
            shouldAnimateEntry={shouldAnimateEntry}
            isPlaying={isPlaying}
            isReactionOpen={isReactionOpen}
            isFocused={isFocused}
            focusToken={isFocused ? focusTick : 0}
            timeLabel={timeLabel}
            userAvatar={userAvatar}
            currentUserAvatar={currentUserAvatar}
            currentUserId={user?.id || ''}
            peerName={userName}
            imageSize={imageSize}
            cachedImageUrl={cachedImageUrl}
            cachedVideoUrl={cachedVideoUrl}
            mediaUrisByPath={mediaUrisByPath}
            mediaFailure={mediaFailure}
            theme={theme}
            isDark={isDark}
            styles={styles}
            onLongPress={handleLongPress}
            onRetryFailedMessage={retryFailedMessageById}
            onToggleVoice={toggleVoicePlayback}
            onFocus={focusMessage}
            onReply={replyToMessage}
            onReplyJump={jumpToMessage}
            onEditMessage={startEditMessage}
            onAddReaction={addReaction}
            onCloseReactions={() => setShowReactions(null)}
            onCopyMessage={handleCopyMessage}
            onTogglePin={handleToggleMessagePin}
            onDeleteMessage={handleDeleteAction}
            isActionPinned={isActionPinned}
            onOpenReactionSheet={openReactionSheet}
            onOpenEditHistory={openEditHistory}
            onViewImage={(message, url, albumIndex) => {
              void openImageViewer(message, url, albumIndex);
            }}
            onViewVideo={(message, url, albumIndex) => {
              void openVideoViewer(message, url, albumIndex);
            }}
            onManageAlbumItem={manageAlbumItem}
            onOpenDocument={handleOpenDocument}
            onRefreshMedia={refreshChatMediaMessage}
            onMediaLoadSuccess={persistRenderedChatMedia}
            onRetryMedia={retryChatMediaMessage}
            onOpenLink={openChatExternalLink}
            onOpenLocation={openLocationViewer}
            onStopLiveShare={stopLiveSharing}
            onOpenViewOnce={openViewOnceMessage}
            onAcceptDatePlan={handleAcceptDatePlan}
            onSuggestAnotherTime={handleSuggestAnotherTime}
            onSuggestAnotherPlace={handleSuggestAnotherPlace}
            onSuggestBoth={handleSuggestBoth}
            onRescheduleDatePlan={openRescheduleDatePlanner}
            onCancelDatePlan={handleCancelDatePlan}
            onRequestDatePlanConcierge={handleRequestDatePlanConcierge}
            onAddDatePlanToCalendar={handleAddDatePlanToCalendar}
            datePlanActionId={rowDatePlanActionId}
            datePlanCalendarActionId={rowDatePlanCalendarActionId}
            viewOnceViewedByMe={viewOnceViewedByMe}
            viewOnceViewedByPeer={viewOnceViewedByPeer}
            highlightQuery={rowHighlightQuery}
            onHighlightPress={rowHighlightPress}
          />
        </MessageRow>
      );
    },
    [
      focusedMessageId,
      focusTick,
      formatTime,
      datePlanActionId,
      datePlanCalendarActionId,
      isChatBlocked,
      isSameDay,
      playingVoiceId,
      showReactions,
      messageRenderMetaById,
      user?.id,
      userAvatar,
      currentUserAvatar,
      userName,
      theme,
      isDark,
      handleLongPress,
      toggleVoicePlayback,
      replyToMessage,
      startEditMessage,
      addReaction,
      formatDayLabel,
      chatSearchQuery,
      handleAcceptDatePlan,
      handleCancelDatePlan,
      handleAddDatePlanToCalendar,
      handleOpenDocument,
      refreshChatMediaMessage,
      retryChatMediaMessage,
      openChatExternalLink,
      manageAlbumItem,
      handleSuggestAnotherTime,
      handleSuggestAnotherPlace,
      handleSuggestBoth,
      openRescheduleDatePlanner,
      handleRequestDatePlanConcierge,
      openLocationViewer,
      stopLiveSharing,
      openViewOnceMessage,
      handleCopyMessage,
      handleToggleMessagePin,
      handleDeleteAction,
      openReactionSheet,
      openEditHistory,
      jumpToMessage,
      jumpToNextMatch,
      matchMessageIdSet,
      focusMessage,
      trimmedChatSearchQuery,
      retryFailedMessageById,
    ]
  );

  const renderHighlightedText = (text: string, query: string) => {
    const trimmed = query.trim();
    if (!trimmed) {
      return <Text style={styles.searchResultText} numberOfLines={2}>{text}</Text>;
    }
    const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'ig');
    const parts = text.split(regex);
    const matches = text.match(regex);
    if (!matches) {
      return <Text style={styles.searchResultText} numberOfLines={2}>{text}</Text>;
    }
    const nodes = parts.flatMap((part, index) => {
      const match = matches[index];
      if (match === undefined) return [part];
      return [
        part,
        <Text key={`${match}-${index}`} style={styles.searchHighlight}>
          {match}
        </Text>,
      ];
    });
    return (
      <Text style={styles.searchResultText} numberOfLines={2}>
        {nodes}
      </Text>
    );
  };

  const handleOpenMediaItem = useCallback(
    (item: {
      type: 'image' | 'video';
      url?: string | null;
      albumIndex: number;
      message: MessageType;
    }) => {
      closeMediaHub();
      if (item.type === 'image') {
        void openImageViewer(item.message, item.url || '', item.albumIndex);
      } else {
        void openVideoViewer(item.message, item.url || '', item.albumIndex);
      }
    },
    [closeMediaHub, openImageViewer, openVideoViewer]
  );

  const renderMoodStickersPanel = () => {
    return (
      <ChatExpressionTray
        visible={showMoodStickers}
        ownerUserId={user?.id}
        theme={theme}
        isDark={isDark}
        onClose={() => setShowMoodStickers(false)}
        onInsertEmoji={insertEmojiIntoComposer}
        onSendSticker={(sticker) => {
          void sendMoodSticker(sticker);
        }}
        onSendGif={(gif) => {
          void sendProviderGif(gif);
        }}
      />
    );
  };

  if (signedInUser && !admission.permitted && !hasLocalReadContinuity) {
    return <ChatRecoveryStatus phase={admission.phase} onBack={() => router.back()} />;
  }
  if (signedInUser && admission.phase === 'RECOVERED') {
    const identity = getRecoveredChatGeneration(signedInUser.id);
    if (!identity) return <ChatRecoveryStatus phase="RECOVERY_BLOCKED" onBack={() => router.back()} />;
    const recoveredPeerId = routePeerUserId || (typeof routeId === 'string' ? routeId : '');
    return <RecoveredChatThread
      key={`${identity.generationId}:${identity.targetId}:${recoveredPeerId}`}
      ownerUserId={signedInUser.id}
      peerId={recoveredPeerId}
      hasEarlierDraft={Boolean(inputText)}
    />;
  }

  return (
    <ChatThreadView style={styles.container}>
      <ChatSafetyModal visible={chatSafetyVisible} onGotIt={dismissChatSafety} />
      <ChatAlbumCaptionEditor
        visible={Boolean(albumCaptionEditorMessage)}
        initialCaption={albumCaptionEditorMessage?.mediaCaption}
        saving={albumCaptionSaving}
        onClose={() => {
          if (!albumCaptionSaving) setAlbumCaptionEditorMessage(null);
        }}
        onSave={saveAlbumCaptionAndRetry}
      />
      <View style={styles.reconnectToastHost} pointerEvents="none">
        <Animated.View
          style={[
            styles.reconnectToast,
            {
              opacity: reconnectToastOpacity,
              transform: [
                {
                  translateY: reconnectToastOpacity.interpolate({
                    inputRange: [0, 1],
                    outputRange: [-6, 0],
                  }),
                },
              ],
            },
          ]}
        >
          <MaterialCommunityIcons name="wifi" size={14} color={Colors.light.background} />
          <Text style={styles.reconnectToastText}>Reconnected</Text>
        </Animated.View>
      </View>
      <View style={[styles.chatActionToastHost, { top: insets.top + 84 }]} pointerEvents="none">
        {chatActionToast ? (
          <Animated.View
            style={[
              styles.chatActionToast,
              {
                opacity: chatActionToastOpacity,
                transform: [
                  {
                    translateY: chatActionToastOpacity.interpolate({
                      inputRange: [0, 1],
                      outputRange: [-6, 0],
                    }),
                  },
                ],
              },
            ]}
          >
            <MaterialCommunityIcons name={chatActionToast.icon} size={14} color={Colors.light.background} />
            <Text style={styles.chatActionToastText}>{chatActionToast.label}</Text>
          </Animated.View>
        ) : null}
      </View>
      {/* Header */}
      <View style={styles.header}>
        <LinearGradient
          pointerEvents="none"
          colors={
            isDark
              ? [withAlpha(theme.backgroundSubtle, 0.98), withAlpha(theme.background, 0.94)]
              : [withAlpha('#fffaf5', 0.98), withAlpha(theme.background, 0.94)]
          }
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.headerChromeGradient}
        />
        <View pointerEvents="none" style={styles.headerChromeGlow} />
        <TouchableOpacity
          style={styles.backButton}
          onPress={handleGoBack}
        >
          <MaterialCommunityIcons name="arrow-left" size={24} color={theme.text} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.headerProfile}
          onPress={handleHeaderPress}
          onLongPress={handleHeaderLongPress}
          activeOpacity={0.85}
        >
          <View style={styles.avatarContainer}>
            {showMoments ? (
              <Animated.View
                pointerEvents="none"
                style={[
                    styles.avatarPulse,
                    {
                      opacity: momentPulse.interpolate({
                        inputRange: [0, 1],
                        outputRange: [0.22, 0],
                      }),
                      transform: [
                        {
                          scale: momentPulse.interpolate({
                            inputRange: [0, 1],
                            outputRange: [1, 1.15],
                          }),
                        },
                      ],
                    },
                ]}
              />
            ) : null}
            {showMoments ? (
              <LinearGradient
                colors={['#f59e0b', '#f43f5e', '#22d3ee']}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={[styles.avatarRing, styles.avatarRingActive]}
              >
                <View style={styles.avatarInner}>
                    {isChatBlocked || !userAvatar ? (
                      <Image source={BLOCKED_AVATAR_SOURCE} style={styles.headerAvatar} />
                    ) : (
                      <ExpoImage
                        source={{ uri: userAvatar }}
                        style={styles.headerAvatar}
                        cachePolicy="disk"
                        contentFit="cover"
                        transition={0}
                      />
                    )}
                </View>
              </LinearGradient>
            ) : (
              <View style={styles.avatarRing}>
                <View style={styles.avatarInner}>
                    {isChatBlocked || !userAvatar ? (
                      <Image source={BLOCKED_AVATAR_SOURCE} style={styles.headerAvatar} />
                    ) : (
                      <ExpoImage
                        source={{ uri: userAvatar }}
                        style={styles.headerAvatar}
                        cachePolicy="disk"
                        contentFit="cover"
                        transition={0}
                      />
                    )}
                </View>
              </View>
            )}
            {!isChatBlocked && networkReady && peerPresenceDisplay.online && (
              <View style={styles.onlineIndicator} />
            )}
          </View>
          <View style={styles.headerInfo}>
            <Text style={styles.headerName}>{headerDisplayName}</Text>
            <Text style={[styles.headerStatus, peerHasLeftBetweener && styles.headerStatusLeft]}>
              {headerStatusLabel}
            </Text>
            {false ? (
              <View style={styles.headerStateRow}>
                <Text style={styles.headerStateMeta}>
                  {[isChatMuted ? 'Chat muted' : null, isChatPinned ? 'Pinned to top' : null]
                    .filter(Boolean)
                    .join(' • ')}
                </Text>
                <View style={styles.headerStatePillRow}>
                  {isChatMuted ? (
                    <View style={styles.headerStatePill}>
                      <MaterialCommunityIcons name="volume-off" size={12} color={theme.tint} />
                      <Text style={styles.headerStateText}>Muted</Text>
                    </View>
                  ) : null}
                  {isChatPinned ? (
                    <View style={styles.headerStatePill}>
                      <MaterialCommunityIcons name="pin-outline" size={12} color={theme.tint} />
                      <Text style={styles.headerStateText}>Pinned</Text>
                    </View>
                  ) : null}
                </View>
              </View>
            ) : null}
            {!peerHasLeftBetweener && matchAccepted && conversationSignal ? (
              <View style={styles.headerMatchRow}>
                <MaterialCommunityIcons name="heart" size={14} color={theme.tint} />
                <Text style={styles.headerMatchText}>{conversationSignal}</Text>
              </View>
            ) : null}
          </View>
        </TouchableOpacity>

        <ConnectCallEntry peerId={peerProfileId} blocked={isChatBlocked || peerHasLeftBetweener} />
        <ConnectCallEntry media="video" peerId={peerProfileId} blocked={isChatBlocked || peerHasLeftBetweener} />
        <TouchableOpacity
          style={[
            styles.headerOptionsButton,
            isChatBlocked && styles.headerOptionsButtonBlocked,
            false && !isChatBlocked && (isChatMuted || isChatPinned) && styles.headerOptionsButtonActive,
          ]}
          hitSlop={10}
          onPress={handleOpenHeaderMenu}
          accessibilityRole="button"
          accessibilityLabel="Open chat options"
          activeOpacity={0.82}
        >
          <MaterialCommunityIcons
            name={isChatBlocked ? 'shield-lock-outline' : 'dots-horizontal'}
            size={22}
            color={isChatBlocked ? theme.tint : theme.text}
          />
          {false ? (
            <View style={styles.headerOptionsStateStack}>
              <View style={styles.headerOptionsStateRail}>
                {isChatPinned ? (
                  <View style={styles.headerOptionsStateBadge}>
                    <MaterialCommunityIcons name="pin" size={10} color={Colors.light.background} />
                  </View>
                ) : null}
                {isChatMuted ? (
                  <View style={[styles.headerOptionsStateBadge, styles.headerOptionsStateBadgeMuted]}>
                    <MaterialCommunityIcons name="volume-off" size={10} color={Colors.light.background} />
                  </View>
                ) : null}
              </View>
            </View>
          ) : null}
        </TouchableOpacity>
      </View>
      {peerHasLeftBetweener ? (
        <View style={styles.leftBetweenerThreadNotice}>
          <View style={styles.leftBetweenerThreadNoticeIcon}>
            <MaterialCommunityIcons name="door-closed" size={14} color={theme.tint} />
          </View>
          <View style={styles.leftBetweenerThreadNoticeCopy}>
            <Text style={styles.leftBetweenerThreadNoticeTitle}>Left Betweener</Text>
            <Text style={styles.leftBetweenerThreadNoticeText}>
              This member is no longer on Betweener. You can still review the conversation history.
            </Text>
          </View>
        </View>
      ) : null}
      {pendingIntentRequest ? (
        <View style={styles.intentBanner}>
          <View style={styles.intentBannerText}>
            <Text style={styles.intentBannerTitle}>Pending request</Text>
            <Text style={styles.intentBannerSubtitle}>
              {formatIntentTypeLabel(pendingIntentRequest.type)}
              {pendingIntentRequest.expires_at
                ? ` - Closes in ${formatIntentExpiresIn(pendingIntentRequest.expires_at)}`
                : ''}
            </Text>
          </View>
          <View style={styles.intentBannerActions}>
            <TouchableOpacity style={styles.intentAcceptButton} onPress={acceptPendingIntent}>
              <Text style={styles.intentAcceptText}>Accept</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.intentPassButton} onPress={passPendingIntent}>
              <Text style={styles.intentPassText}>Pass</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}
      {pinnedMessageCount > 0 ? (
        <View style={styles.pinnedBanner}>
          <BlurView
            intensity={28}
            tint={isDark ? 'dark' : 'light'}
            style={styles.pinnedBannerBlur}
            pointerEvents="none"
          />
          <Pressable
            style={({ pressed }) => [
              styles.pinnedBannerContent,
              pressed && styles.pinnedBannerPressed,
            ]}
            onPress={togglePinnedBanner}
            disabled={pinnedMessageCount === 0}
          >
            <View style={styles.pinnedBadge}>
              <MaterialCommunityIcons name="pin" size={14} color={theme.tint} />
              <Text style={styles.pinnedBadgeText}>Pinned</Text>
            </View>
            <View style={styles.pinnedTextWrap}>
              <Text style={styles.pinnedMessageText} numberOfLines={1}>
                {pinnedPreviewText}
              </Text>
              {pinnedMessageCount > 1 ? (
                <Text style={styles.pinnedCountText}>
                  +{pinnedMessageCount - 1} more
                </Text>
              ) : null}
            </View>
            <Animated.View style={{ transform: [{ rotate: pinnedChevronRotation }] }}>
              <MaterialCommunityIcons name="chevron-down" size={18} color={theme.textMuted} />
            </Animated.View>
          </Pressable>
          <Animated.View
            style={[
              styles.pinnedBannerActionsWrap,
              { height: pinnedActionsHeight, opacity: pinnedActionsOpacity },
            ]}
            pointerEvents={pinnedBannerExpanded ? 'auto' : 'none'}
          >
            <View style={styles.pinnedBannerActions}>
              <Pressable
                style={styles.pinnedActionButton}
                onPress={handlePinnedJump}
              >
                <MaterialCommunityIcons name="target" size={16} color={theme.text} />
                <Text style={styles.pinnedActionLabel}>Jump</Text>
              </Pressable>
              <Pressable
                style={[styles.pinnedActionButton, styles.pinnedActionDanger]}
                onPress={handlePinnedUnpin}
              >
                <MaterialCommunityIcons name="pin-off" size={16} color={theme.danger} />
                <Text style={[styles.pinnedActionLabel, styles.pinnedActionLabelDanger]}>Unpin</Text>
              </Pressable>
              <Pressable
                style={styles.pinnedActionButton}
                onPress={handlePinnedSeeAll}
              >
                <MaterialCommunityIcons name="pin-outline" size={16} color={theme.text} />
                <Text style={styles.pinnedActionLabel}>All pins</Text>
              </Pressable>
            </View>
          </Animated.View>
        </View>
      ) : null}
      {showHeaderHint ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.headerHint,
            {
              opacity: headerHintOpacity,
              transform: [
                {
                  translateY: headerHintOpacity.interpolate({
                    inputRange: [0, 1],
                    outputRange: [-4, 0],
                  }),
                },
              ],
            },
          ]}
        >
          <Text style={styles.headerHintText}>Use the menu for chat options</Text>
        </Animated.View>
      ) : null}
      <Modal
        transparent
        visible={datePlannerVisible}
        animationType="fade"
        onRequestClose={handleCloseDatePlanner}
      >
        <Pressable style={styles.datePlannerBackdrop} onPress={handleCloseDatePlanner} />
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          keyboardVerticalOffset={Platform.OS === 'ios' ? 18 : 10}
          style={styles.datePlannerKeyboard}
        >
          <View style={styles.datePlannerSheet}>
            <BlurView intensity={38} tint={isDark ? 'dark' : 'light'} style={styles.datePlannerBlur} />
            <ScrollView
              contentContainerStyle={styles.datePlannerContent}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
              showsVerticalScrollIndicator={false}
            >
              <View style={styles.datePlannerHeader}>
                <View style={styles.datePlannerHeaderText}>
                  <Text style={styles.datePlannerEyebrow}>
                    {datePlannerMode === 'reschedule' ? 'Reschedule request' : 'Date suggestion'}
                  </Text>
                  <Text style={styles.datePlannerTitle}>{datePlannerTitle}</Text>
                  <Text style={styles.datePlannerSubtitle}>{datePlannerSubtitle}</Text>
                  {userAvatar ? (
                      <View style={styles.datePlannerPersonChip}>
                        <ExpoImage
                          source={{ uri: userAvatar }}
                          style={styles.datePlannerPersonAvatar}
                          cachePolicy="disk"
                          contentFit="cover"
                          transition={0}
                        />
                      <View style={styles.datePlannerPersonText}>
                        <Text style={styles.datePlannerPersonLabel}>Planning for</Text>
                        <Text style={styles.datePlannerPersonName} numberOfLines={1}>
                          {userName || 'your match'}
                        </Text>
                      </View>
                    </View>
                  ) : null}
                </View>
                <TouchableOpacity style={styles.datePlannerClose} onPress={handleCloseDatePlanner}>
                  <MaterialCommunityIcons name="close" size={18} color={theme.textMuted} />
                </TouchableOpacity>
              </View>

              <View style={styles.datePlannerWhenCard}>
                <Text style={styles.datePlannerSectionTitle}>When</Text>
                <View style={styles.datePlannerWhenRow}>
                  <TouchableOpacity style={styles.datePlannerWhenButton} onPress={() => setDatePickerMode('date')}>
                    <MaterialCommunityIcons name="calendar-blank-outline" size={18} color={theme.tint} />
                    <Text style={styles.datePlannerWhenLabel}>
                      {datePlannerDate.toLocaleDateString(undefined, {
                        weekday: 'short',
                        month: 'short',
                        day: 'numeric',
                      })}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.datePlannerWhenButton} onPress={() => setDatePickerMode('time')}>
                    <MaterialCommunityIcons name="clock-time-four-outline" size={18} color={theme.tint} />
                    <Text style={styles.datePlannerWhenLabel}>
                      {datePlannerDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                    </Text>
                  </TouchableOpacity>
                </View>
                {datePickerMode ? (
                  <DateTimePicker
                    value={datePlannerDate}
                    mode={datePickerMode}
                    display={Platform.OS === 'ios' ? 'spinner' : 'default'}
                    minimumDate={datePickerMode === 'date' ? new Date() : undefined}
                    onValueChange={handleDatePickerChange}
                    onDismiss={() => setDatePickerMode(null)}
                  />
                ) : null}
                <View style={styles.datePlannerQuickSlotRow}>
                  {dateQuickSlots.map((slot) => {
                    const active =
                      datePlannerDate.getTime() === slot.date.getTime();
                    return (
                      <TouchableOpacity
                        key={slot.id}
                        style={[
                          styles.datePlannerQuickSlot,
                          active && styles.datePlannerQuickSlotActive,
                        ]}
                        onPress={() => setDatePlannerDate(new Date(slot.date))}
                      >
                        <Text style={[styles.datePlannerQuickSlotLabel, active && styles.datePlannerQuickSlotLabelActive]}>
                          {slot.label}
                        </Text>
                        <Text style={[styles.datePlannerQuickSlotCaption, active && styles.datePlannerQuickSlotCaptionActive]}>
                          {slot.caption}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              <View style={styles.datePlannerTabs}>
                {[
                  { key: 'picks', label: 'Betweener Picks' },
                  { key: 'nearby', label: 'Near us' },
                  { key: 'search', label: 'Search' },
                  { key: 'preferred', label: 'Preferred' },
                ].map((tab) => {
                  const active = datePlannerTab === tab.key;
                  return (
                    <TouchableOpacity
                      key={tab.key}
                      style={[styles.datePlannerTabButton, active && styles.datePlannerTabButtonActive]}
                      onPress={() => setDatePlannerTab(tab.key as 'picks' | 'nearby' | 'search' | 'preferred')}
                    >
                      <Text style={[styles.datePlannerTabText, active && styles.datePlannerTabTextActive]}>{tab.label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {datePlannerTab === 'picks' ? (
                <View style={styles.datePlannerList}>
                  {recommendedDatePicks.map((venue) => {
                    const selected = dateSelectedPlace?.id === venue.id;
                    return (
                      <TouchableOpacity
                        key={venue.id}
                        style={[styles.dateVenueCard, selected && styles.dateVenueCardSelected]}
                        onPress={() =>
                          selectDatePlace({
                            id: venue.id,
                            name: venue.name,
                            address: venue.address,
                            lat: venue.lat,
                            lng: venue.lng,
                            source: 'betweener_pick',
                            badges: [...venue.badges],
                            summary: venue.summary,
                            city: venue.city,
                          })
                        }
                      >
                        <View style={styles.dateVenueCardHeader}>
                          <Text style={styles.dateVenueName}>{venue.name}</Text>
                          {selected ? <MaterialCommunityIcons name="check-circle" size={18} color={theme.tint} /> : null}
                        </View>
                        <Text style={styles.dateVenueAddress}>{venue.address}</Text>
                        <Text style={styles.dateVenueSummary}>{venue.summary}</Text>
                        <View style={styles.dateVenueBadgeRow}>
                          {venue.badges.map((badge) => {
                            const badgeMeta = getDateBadgeMeta(badge);
                            const badgePalette = getDateBadgePalette({
                              tone: badgeMeta.tone,
                              theme,
                              isDark,
                              surface: 'planner',
                            });
                            return (
                              <View
                                key={badge}
                                style={[
                                  styles.dateVenueBadge,
                                  {
                                    backgroundColor: badgePalette.backgroundColor,
                                    borderColor: badgePalette.borderColor,
                                  },
                                ]}
                              >
                                <View style={styles.dateVenueBadgeContent}>
                                  <MaterialCommunityIcons
                                    name={badgeMeta.icon}
                                    size={12}
                                    color={badgePalette.foregroundColor}
                                    style={styles.dateVenueBadgeIcon}
                                  />
                                  <Text style={[styles.dateVenueBadgeText, { color: badgePalette.foregroundColor }]}>{badge}</Text>
                                </View>
                              </View>
                            );
                          })}
                        </View>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              ) : null}

              {datePlannerTab === 'nearby' ? (
                <View style={styles.datePlannerList}>
                  {placesLoading ? (
                    <Text style={styles.datePlannerEmpty}>Looking for places nearby...</Text>
                  ) : nearbyPlaces.length > 0 ? (
                    nearbyPlaces.slice(0, 6).map((place) => {
                      const selected = dateSelectedPlace?.id === place.id;
                      return (
                        <TouchableOpacity
                          key={place.id}
                          style={[styles.dateVenueCard, selected && styles.dateVenueCardSelected]}
                          onPress={() =>
                            selectDatePlace({
                              ...place,
                              source: 'nearby',
                              badges: ['Nearby'],
                              summary: 'Close enough to keep the plan easy.',
                            })
                          }
                        >
                          <View style={styles.dateVenueCardHeader}>
                            <Text style={styles.dateVenueName}>{place.name}</Text>
                            {selected ? <MaterialCommunityIcons name="check-circle" size={18} color={theme.tint} /> : null}
                          </View>
                          <Text style={styles.dateVenueAddress}>{place.address || 'Nearby venue'}</Text>
                        </TouchableOpacity>
                      );
                    })
                  ) : (
                    <Text style={styles.datePlannerEmpty}>Enable location to surface nearby spots.</Text>
                  )}
                </View>
              ) : null}

              {datePlannerTab === 'search' ? (
                <View style={styles.datePlannerList}>
                  <View style={styles.datePlannerSearchBar}>
                    <MaterialCommunityIcons name="magnify" size={18} color={theme.textMuted} />
                    <TextInput
                      style={styles.datePlannerSearchInput}
                      placeholder="Search restaurants, lounges, cafes"
                      placeholderTextColor={theme.textMuted}
                      value={dateSearchQuery}
                      onChangeText={setDateSearchQuery}
                    />
                    {searchLoading ? <ActivityIndicator size="small" color={theme.textMuted} /> : null}
                  </View>
                  {dateSuggestions.length > 0 ? (
                    dateSuggestions.map((suggestion) => (
                      <TouchableOpacity
                        key={suggestion.id}
                        style={styles.dateSuggestionRow}
                        onPress={() => void handleDateSuggestionPress(suggestion)}
                      >
                        <MaterialCommunityIcons name="map-marker-outline" size={16} color={theme.textMuted} />
                        <View style={styles.dateSuggestionText}>
                          <Text style={styles.dateSuggestionTitle}>{suggestion.primary}</Text>
                          {suggestion.secondary ? (
                            <Text style={styles.dateSuggestionSubtitle}>{suggestion.secondary}</Text>
                          ) : null}
                        </View>
                      </TouchableOpacity>
                    ))
                  ) : (
                    <Text style={styles.datePlannerEmpty}>
                      Search for a place and it will drop straight into the suggestion.
                    </Text>
                  )}
                </View>
              ) : null}

              {datePlannerTab === 'preferred' ? (
                <View style={styles.datePlannerList}>
                  {preferredDatePicks.length > 0 ? (
                    preferredDatePicks.map((venue) => {
                      const selected = dateSelectedPlace?.id === venue.id;
                      return (
                        <TouchableOpacity
                          key={venue.id}
                          style={[styles.dateVenueCard, selected && styles.dateVenueCardSelected]}
                          onPress={() =>
                            selectDatePlace({
                              id: venue.id,
                              name: venue.name,
                              address: venue.address,
                              lat: venue.lat,
                              lng: venue.lng,
                              source: 'preferred',
                              venueId: venue.venueId ?? null,
                              badges: ['Their area', ...venue.badges.slice(0, 2)],
                              summary: venue.summary,
                              city: venue.city,
                            })
                          }
                        >
                          <View style={styles.dateVenueCardHeader}>
                            <Text style={styles.dateVenueName}>{venue.name}</Text>
                            {selected ? <MaterialCommunityIcons name="check-circle" size={18} color={theme.tint} /> : null}
                          </View>
                          <Text style={styles.dateVenueAddress}>{venue.address}</Text>
                          <Text style={styles.dateVenueSummary}>
                            Closer to {peerProfile?.full_name?.split(' ')[0] || 'their'} area.
                          </Text>
                        </TouchableOpacity>
                      );
                    })
                  ) : peerLocationLabel ? (
                    <TouchableOpacity style={styles.datePreferredCard} onPress={seedPreferredAreaSearch}>
                      <MaterialCommunityIcons name="compass-outline" size={18} color={theme.tint} />
                      <View style={styles.datePreferredText}>
                        <Text style={styles.datePreferredTitle}>Search around {peerLocationLabel}</Text>
                        <Text style={styles.datePreferredSubtitle}>Use Google Places to find something in their area.</Text>
                      </View>
                    </TouchableOpacity>
                  ) : (
                    <Text style={styles.datePlannerEmpty}>No preferred area on their profile yet.</Text>
                  )}
                </View>
              ) : null}

              <View style={styles.datePlannerSummaryCard}>
                <Text style={styles.datePlannerSectionTitle}>
                  {datePlannerMode === 'reschedule' ? 'Ready to update' : 'Ready to suggest'}
                </Text>
                {dateSelectedPlace ? (
                  <>
                    <View style={styles.datePlannerSummaryRow}>
                      {selectedDateMapUrl ? (
                        <Image source={{ uri: selectedDateMapUrl }} style={styles.datePlannerSummaryMap} />
                      ) : null}
                      <View style={styles.datePlannerSummaryText}>
                        <Text style={styles.datePlannerSummaryTitle}>{dateSelectedPlace.name}</Text>
                        <Text style={styles.datePlannerSummaryMeta}>
                          {formatDateInviteWhen(datePlannerDate)}
                        </Text>
                        {dateSelectedPlace.address ? (
                          <Text style={styles.datePlannerSummaryAddress}>{dateSelectedPlace.address}</Text>
                        ) : null}
                      </View>
                    </View>
                    {dateSelectedPlace.badges?.length ? (
                      <View style={styles.dateVenueBadgeRow}>
                        {dateSelectedPlace.badges.slice(0, 3).map((badge) => {
                          const badgeMeta = getDateBadgeMeta(badge);
                          const badgePalette = getDateBadgePalette({
                            tone: badgeMeta.tone,
                            theme,
                            isDark,
                            surface: 'planner',
                          });
                          return (
                            <View
                              key={badge}
                              style={[
                                styles.dateVenueBadge,
                                {
                                  backgroundColor: badgePalette.backgroundColor,
                                  borderColor: badgePalette.borderColor,
                                },
                              ]}
                            >
                              <View style={styles.dateVenueBadgeContent}>
                                <MaterialCommunityIcons
                                  name={badgeMeta.icon}
                                  size={12}
                                  color={badgePalette.foregroundColor}
                                  style={styles.dateVenueBadgeIcon}
                                />
                                <Text style={[styles.dateVenueBadgeText, { color: badgePalette.foregroundColor }]}>{badge}</Text>
                              </View>
                            </View>
                          );
                        })}
                      </View>
                    ) : null}
                    <View style={styles.datePlannerSummaryActions}>
                      <TouchableOpacity
                        style={styles.datePlannerInsightButton}
                        onPress={() => setDateVenueDetailPlace(dateSelectedPlace)}
                      >
                        <MaterialCommunityIcons name="shield-check-outline" size={14} color={theme.tint} />
                        <Text style={styles.datePlannerInsightButtonText}>Why this venue works</Text>
                      </TouchableOpacity>
                      {selectedDateExperience.conciergeServices.length > 0 ? (
                        <View style={styles.datePlannerConciergeHint}>
                          <MaterialCommunityIcons name="account-tie-hat-outline" size={14} color={theme.textMuted} />
                          <Text style={styles.datePlannerConciergeHintText}>Betweener help available after acceptance</Text>
                        </View>
                      ) : null}
                    </View>
                  </>
                ) : (
                  <Text style={styles.datePlannerEmpty}>Choose a place to finish the suggestion.</Text>
                )}
                <TextInput
                  style={styles.datePlannerNoteInput}
                  placeholder="Add a warm note, a small surprise, or the vibe you want"
                  placeholderTextColor={theme.textMuted}
                  value={dateNote}
                  onChangeText={setDateNote}
                  multiline
                />
                <TouchableOpacity
                  style={[
                    styles.datePlannerSendButton,
                    (!dateSelectedPlace || dateSending) && styles.datePlannerSendButtonDisabled,
                  ]}
                  disabled={!dateSelectedPlace || dateSending}
                  onPress={() => void sendDateInvitation()}
                >
                  <Text style={styles.datePlannerSendText}>
                    {dateSending
                      ? 'Sending...'
                      : datePlannerMode === 'counter_time'
                      ? 'Suggest another time'
                      : datePlannerMode === 'counter_place'
                      ? 'Suggest another place'
                      : datePlannerMode === 'counter_both'
                      ? 'Suggest both'
                      : datePlannerMode === 'reschedule'
                      ? 'Send update'
                      : 'Send suggestion'}
                  </Text>
                </TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>
      <Modal
        transparent
        visible={Boolean(dateVenueDetailPlace)}
        animationType="fade"
        onRequestClose={() => setDateVenueDetailPlace(null)}
      >
        <Pressable style={styles.datePlannerBackdrop} onPress={() => setDateVenueDetailPlace(null)} />
        <View style={styles.dateDetailSheetWrap}>
          <View style={styles.dateDetailSheet}>
            <BlurView intensity={34} tint={isDark ? 'dark' : 'light'} style={styles.dateDetailBlur} />
            <View style={styles.dateDetailContent}>
              <View style={styles.dateDetailHeader}>
                <View style={styles.dateDetailHeaderText}>
                  <Text style={styles.dateDetailEyebrow}>Venue details</Text>
                  <Text style={styles.dateDetailTitle}>{dateVenueDetailPlace?.name || 'Selected venue'}</Text>
                  {dateVenueDetailPlace?.address ? (
                    <Text style={styles.dateDetailSubtitle}>{dateVenueDetailPlace.address}</Text>
                  ) : null}
                </View>
                <TouchableOpacity style={styles.datePlannerClose} onPress={() => setDateVenueDetailPlace(null)}>
                  <MaterialCommunityIcons name="close" size={18} color={theme.textMuted} />
                </TouchableOpacity>
              </View>

              <View style={styles.dateDetailBlock}>
                <Text style={styles.dateDetailBlockTitle}>Why it works</Text>
                <Text style={styles.dateDetailBlockLead}>{dateVenueDetailExperience.vibe || 'Strong first-date fit'}</Text>
                {dateVenueDetailExperience.trustReasons.map((reason) => (
                  <View key={reason} style={styles.dateDetailBulletRow}>
                    <MaterialCommunityIcons name="check-circle-outline" size={14} color={theme.tint} />
                    <Text style={styles.dateDetailBulletText}>{reason}</Text>
                  </View>
                ))}
              </View>

              {dateVenueDetailExperience.perks.length > 0 ? (
                <View style={styles.dateDetailBlock}>
                  <Text style={styles.dateDetailBlockTitle}>Betweener perks</Text>
                  <View style={styles.dateVenueBadgeRow}>
                    {dateVenueDetailExperience.perks.map((perk) => {
                      const badgeMeta = getDateBadgeMeta(perk);
                      const badgePalette = getDateBadgePalette({
                        tone: badgeMeta.tone,
                        theme,
                        isDark,
                        surface: 'planner',
                      });
                      return (
                        <View
                          key={perk}
                          style={[
                            styles.dateVenueBadge,
                            {
                              backgroundColor: badgePalette.backgroundColor,
                              borderColor: badgePalette.borderColor,
                            },
                          ]}
                        >
                          <View style={styles.dateVenueBadgeContent}>
                            <MaterialCommunityIcons
                              name={badgeMeta.icon}
                              size={12}
                              color={badgePalette.foregroundColor}
                              style={styles.dateVenueBadgeIcon}
                            />
                            <Text style={[styles.dateVenueBadgeText, { color: badgePalette.foregroundColor }]}>{perk}</Text>
                          </View>
                        </View>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              {dateVenueDetailExperience.conciergeServices.length > 0 ? (
                <View style={styles.dateDetailBlock}>
                  <Text style={styles.dateDetailBlockTitle}>Betweener can help with</Text>
                  {dateVenueDetailExperience.conciergeServices.map((service) => (
                    <View key={service} style={styles.dateDetailBulletRow}>
                      <MaterialCommunityIcons name="account-tie-hat-outline" size={14} color={theme.textMuted} />
                      <Text style={styles.dateDetailBulletText}>{service}</Text>
                    </View>
                  ))}
                </View>
              ) : null}
            </View>
          </View>
        </View>
      </Modal>
      <Modal
        transparent
        visible={datePlanConciergeVisible}
        animationType="fade"
        onRequestClose={handleCloseDatePlanConcierge}
      >
        <Pressable style={styles.datePlannerBackdrop} onPress={handleCloseDatePlanConcierge} />
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          keyboardVerticalOffset={Platform.OS === 'ios' ? 18 : 10}
          style={styles.datePlannerKeyboard}
        >
          <View style={styles.dateDetailSheetWrap}>
            <View style={styles.dateDetailSheet}>
              <BlurView intensity={34} tint={isDark ? 'dark' : 'light'} style={styles.dateDetailBlur} />
              <ScrollView contentContainerStyle={styles.dateDetailContent} keyboardShouldPersistTaps="handled">
                <View style={styles.dateDetailHeader}>
                  <View style={styles.dateDetailHeaderText}>
                    <Text style={styles.dateDetailEyebrow}>Betweener help</Text>
                    <Text style={styles.dateDetailTitle}>Let Betweener help with the plan</Text>
                    <Text style={styles.dateDetailSubtitle}>
                      {conciergePlanSummary?.place_name
                        ? `For ${conciergePlanSummary.place_name}`
                        : 'Tell Betweener what kind of help you want.'}
                    </Text>
                  </View>
                  <TouchableOpacity style={styles.datePlannerClose} onPress={handleCloseDatePlanConcierge}>
                    <MaterialCommunityIcons name="close" size={18} color={theme.textMuted} />
                  </TouchableOpacity>
                </View>

                <View style={styles.conciergeOptionList}>
                  {CONCIERGE_SERVICE_OPTIONS.map((option) => {
                    const selected = datePlanConciergeSelections.includes(option.id);
                    return (
                      <TouchableOpacity
                        key={option.id}
                        style={[styles.conciergeOptionCard, selected && styles.conciergeOptionCardSelected]}
                        onPress={() => toggleDatePlanConciergeSelection(option.id)}
                      >
                        <View style={styles.conciergeOptionHeader}>
                          <Text style={styles.conciergeOptionTitle}>{option.title}</Text>
                          <MaterialCommunityIcons
                            name={selected ? 'check-circle' : 'circle-outline'}
                            size={18}
                            color={selected ? theme.tint : theme.textMuted}
                          />
                        </View>
                        <Text style={styles.conciergeOptionDescription}>{option.description}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                <TextInput
                  style={styles.datePlannerNoteInput}
                  placeholder="Add a note for the Betweener team"
                  placeholderTextColor={theme.textMuted}
                  value={datePlanConciergeNote}
                  onChangeText={setDatePlanConciergeNote}
                  multiline
                />

                <TouchableOpacity
                  style={[
                    styles.datePlannerSendButton,
                    ((!datePlanConciergePlanId || datePlanActionId === datePlanConciergePlanId) && styles.datePlannerSendButtonDisabled),
                  ]}
                  disabled={!datePlanConciergePlanId || datePlanActionId === datePlanConciergePlanId}
                  onPress={() => void submitDatePlanConciergeRequest()}
                >
                  <Text style={styles.datePlannerSendText}>
                    {datePlanActionId === datePlanConciergePlanId ? 'Sending request...' : 'Request Betweener help'}
                  </Text>
                </TouchableOpacity>
              </ScrollView>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
      <Modal
        transparent
        visible={pinnedSheetVisible}
        animationType="fade"
        onRequestClose={closePinnedSheet}
      >
        <Pressable style={styles.pinnedSheetBackdrop} onPress={closePinnedSheet} />
        <View style={styles.pinnedSheet}>
          <BlurView
            intensity={32}
            tint={isDark ? 'dark' : 'light'}
            style={styles.pinnedSheetBlur}
          />
          <View style={styles.pinnedSheetHeader}>
            <View>
              <Text style={styles.pinnedSheetTitle}>Pinned messages</Text>
              <Text style={styles.pinnedSheetCount}>{pinnedMessageCount} pinned</Text>
            </View>
            <TouchableOpacity onPress={closePinnedSheet} style={styles.pinnedSheetClose}>
              <MaterialCommunityIcons name="close" size={18} color={theme.textMuted} />
            </TouchableOpacity>
          </View>
          <ScrollView contentContainerStyle={styles.pinnedSheetContent}>
            {pinnedMessages.length === 0 ? (
              <Text style={styles.pinnedSheetEmpty}>No pinned messages loaded yet.</Text>
            ) : (
              pinnedMessages.map((message) => (
                <Pressable
                  key={message.id}
                  style={({ pressed }) => [
                    styles.pinnedSheetCard,
                    pressed && styles.pinnedSheetCardPressed,
                  ]}
                  onPress={() => {
                    closePinnedSheet();
                    jumpToMessage(message.id);
                  }}
                >
                  <View style={styles.pinnedSheetIconWrap}>
                    <MaterialCommunityIcons
                      name={getPinnedIcon(message)}
                      size={18}
                      color={theme.tint}
                    />
                  </View>
                  <View style={styles.pinnedSheetText}>
                    <Text style={styles.pinnedSheetMessage} numberOfLines={1}>
                      {getPinnedPreview(message)}
                    </Text>
                    <Text style={styles.pinnedSheetMeta}>
                      {formatDayLabel(message.timestamp)} • {formatTime(message.timestamp)}
                    </Text>
                  </View>
                  <TouchableOpacity
                    style={styles.pinnedSheetUnpin}
                    onPress={() => {
                      void unpinMessage(message);
                    }}
                  >
                    <MaterialCommunityIcons name="pin-off-outline" size={16} color={theme.textMuted} />
                  </TouchableOpacity>
                </Pressable>
              ))
            )}
            {pinnedMessageTotal > pinnedMessageCount ? (
              <Text style={styles.pinnedSheetHint}>
                {pinnedMessageCount} of {pinnedMessageTotal} pins loaded. Scroll up to load more.
              </Text>
            ) : null}
          </ScrollView>
        </View>
      </Modal>

      <Modal
        transparent
        visible={reactionSheetVisible}
        animationType="fade"
        onRequestClose={closeReactionSheet}
      >
        <ChatReactionSummarySheet
          visible={reactionSheetVisible}
          styles={styles}
          theme={theme}
          isDark={isDark}
          currentUserId={user?.id}
          currentUserAvatarUrl={profile?.avatar_url}
          reactionSheetMessage={reactionSheetMessage}
          reactionSummary={reactionSummary}
          reactionSheetList={reactionSheetList}
          reactionSheetEmoji={reactionSheetEmoji}
          reactionProfiles={reactionProfiles}
          reactionProfilesLoading={reactionProfilesLoading}
          fallbackAvatarSource={BLOCKED_AVATAR_SOURCE}
          onClose={closeReactionSheet}
          onSelectEmoji={setReactionSheetEmoji}
        />
      </Modal>

      <Modal
        transparent
        visible={chatSearchVisible}
        animationType="fade"
        onRequestClose={closeChatSearch}
      >
        <Pressable style={styles.searchBackdrop} onPress={closeChatSearch} />
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.searchSheet}
        >
          <BlurView
            intensity={36}
            tint={isDark ? 'dark' : 'light'}
            style={styles.searchBlur}
          />
          <View style={styles.searchContent}>
            <View style={styles.searchHeader}>
              <Text style={styles.searchTitle}>Search in chat</Text>
              <TouchableOpacity style={styles.searchClose} onPress={closeChatSearch}>
                <MaterialCommunityIcons name="close" size={18} color={theme.text} />
              </TouchableOpacity>
            </View>
            <View style={styles.searchBar}>
              <MaterialCommunityIcons name="magnify" size={18} color={theme.textMuted} />
              <TextInput
                value={chatSearchQuery}
                onChangeText={setChatSearchQuery}
                placeholder="Search messages"
                placeholderTextColor={theme.textMuted}
                style={styles.searchInput}
                autoFocus
              />
            </View>
            <ScrollView contentContainerStyle={styles.searchResults}>
              {chatSearchQuery.trim().length === 0 ? (
                <Text style={styles.searchHint}>Type to search messages.</Text>
              ) : searchResults.length === 0 ? (
                <Text style={styles.searchHint}>No matches found.</Text>
              ) : (
                searchResults.map((result) => (
                  <Pressable
                    key={result.id}
                    style={styles.searchResult}
                    accessibilityRole="button"
                    accessibilityLabel={`Message from ${formatDayLabel(result.timestamp)}. ${result.text}`}
                    onPress={() => openSearchResult(result)}
                  >
                    {renderHighlightedText(result.text, chatSearchQuery)}
                    <Text style={styles.searchResultMeta}>
                      {formatDayLabel(result.timestamp)} • {formatTime(result.timestamp)}
                    </Text>
                  </Pressable>
                ))
              )}
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal
        transparent
        visible={mediaHubVisible}
        animationType="fade"
        onRequestClose={closeMediaHub}
      >
        <Pressable style={styles.mediaHubBackdrop} onPress={closeMediaHub} />
        <View style={styles.mediaHubSheet}>
          <BlurView
            intensity={36}
            tint={isDark ? 'dark' : 'light'}
            style={styles.mediaHubBlur}
          />
          <View style={styles.mediaHubContent}>
            <View style={styles.mediaHubHeader}>
              <Text style={styles.mediaHubTitle}>Media, links & docs</Text>
              <TouchableOpacity style={styles.mediaHubClose} onPress={closeMediaHub}>
                <MaterialCommunityIcons name="close" size={18} color={theme.text} />
              </TouchableOpacity>
            </View>
            <View style={styles.mediaHubTabs}>
              {[
                { key: 'media', label: 'Media' },
                { key: 'links', label: 'Links' },
                { key: 'docs', label: 'Docs' },
              ].map((tab) => {
                const isActive = mediaTab === tab.key;
                return (
                  <Pressable
                    key={tab.key}
                    style={[styles.mediaHubTab, isActive && styles.mediaHubTabActive]}
                    onPress={() => setMediaTab(tab.key as typeof mediaTab)}
                  >
                    <Text style={[styles.mediaHubTabText, isActive && styles.mediaHubTabTextActive]}>
                      {tab.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <ScrollView contentContainerStyle={styles.mediaHubBody}>
              {mediaTab === 'media' ? (
                mediaItems.length === 0 ? (
                  <Text style={styles.mediaHubEmpty}>No media yet.</Text>
                ) : (
                  <View style={styles.mediaGrid}>
                    {mediaItems.map((item) => (
                      <Pressable
                        key={item.id}
                        style={styles.mediaTile}
                        onPress={() => handleOpenMediaItem(item)}
                      >
                        {item.thumbnailUrl || (item.type === 'image' && item.url) ? (
                          <ExpoImage
                            source={{ uri: item.thumbnailUrl || item.url || '' }}
                            style={styles.mediaTileImage}
                            cachePolicy="none"
                            contentFit="cover"
                            transition={0}
                          />
                        ) : (
                          <View style={styles.mediaTilePlaceholder}>
                            <MaterialCommunityIcons
                              name={item.type === 'video' ? 'play-circle' : 'image-outline'}
                              size={26}
                              color={theme.textMuted}
                            />
                            <Text style={styles.mediaTileLabel}>
                              {item.type === 'video' ? 'Video' : 'Photo'}
                            </Text>
                          </View>
                        )}
                        {item.type === 'video' && item.thumbnailUrl ? (
                          <View pointerEvents="none" style={styles.mediaTileVideoBadge}>
                            <MaterialCommunityIcons name="play" size={16} color={Colors.light.background} />
                          </View>
                        ) : null}
                      </Pressable>
                    ))}
                  </View>
                )
              ) : mediaTab === 'links' ? (
                linkItems.length === 0 ? (
                  <Text style={styles.mediaHubEmpty}>No links shared.</Text>
                ) : (
                  <View style={styles.mediaList}>
                    {linkItems.map((item, idx) => (
                      <Pressable
                        key={`${item.id}-${idx}`}
                        style={styles.mediaListItem}
                        onPress={() => openChatExternalLink(item.url)}
                      >
                        <MaterialCommunityIcons name="link-variant" size={18} color={theme.tint} />
                        <View style={styles.mediaListText}>
                          <Text style={styles.mediaListTitle} numberOfLines={1}>
                            {item.url}
                          </Text>
                          <Text style={styles.mediaListMeta} numberOfLines={1}>
                            {formatDayLabel(item.timestamp)} • {formatTime(item.timestamp)}
                          </Text>
                        </View>
                      </Pressable>
                    ))}
                  </View>
                )
              ) : docItems.length === 0 ? (
                <Text style={styles.mediaHubEmpty}>No documents yet.</Text>
              ) : (
                <View style={styles.mediaList}>
                  {docItems.map((item) => (
                    <Pressable
                      key={item.id}
                      style={styles.mediaListItem}
                      onPress={() => {
                        closeMediaHub();
                        void handleOpenDocument(item.message);
                      }}
                    >
                      <MaterialCommunityIcons name="file-document-outline" size={18} color={theme.tint} />
                      <View style={styles.mediaListText}>
                        <Text style={styles.mediaListTitle} numberOfLines={1}>
                          {item.name}
                        </Text>
                        <Text style={styles.mediaListMeta} numberOfLines={1}>
                          {item.typeLabel || 'Document'} • {formatDayLabel(item.timestamp)}
                        </Text>
                      </View>
                    </Pressable>
                  ))}
                </View>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      <ChatMessageActionsSheet
        visible={messageActionsVisible}
        actionMessage={actionMessage}
        styles={styles}
        theme={theme}
        isDark={isDark}
        canRetryActionMessage={canRetryActionMessage}
        canEditAction={canEditAction}
        canReportActionMessage={canReportActionMessage}
        isActionPinned={isActionPinned}
        isChatMuted={isChatMuted}
        onClose={closeMessageActions}
        onReply={(message) => {
          triggerActionHaptic(Haptics.ImpactFeedbackStyle.Light);
          replyToMessage(message);
        }}
        onRetry={(message) => {
          triggerActionHaptic(Haptics.ImpactFeedbackStyle.Medium);
          void retryFailedMessage(message);
        }}
        onEdit={(message) => {
          triggerActionHaptic(Haptics.ImpactFeedbackStyle.Medium);
          startEditMessage(message);
        }}
        onCopy={(message) => {
          triggerActionHaptic(Haptics.ImpactFeedbackStyle.Light);
          void handleCopyMessage(message);
        }}
        onViewEditHistory={(message) => {
          triggerActionHaptic(Haptics.ImpactFeedbackStyle.Light);
          void openEditHistory(message);
        }}
        onTogglePin={(message, currentlyPinned) => {
          triggerActionHaptic(Haptics.ImpactFeedbackStyle.Medium);
          if (currentlyPinned) {
            void unpinMessage(message);
            return;
          }
          void pinMessage(message);
        }}
        onToggleMute={() => {
          triggerActionHaptic(Haptics.ImpactFeedbackStyle.Light);
          handleToggleMute();
        }}
        onReport={(message) => {
          triggerActionHaptic(Haptics.ImpactFeedbackStyle.Medium);
          handleReportMessage(message);
        }}
        onDelete={(message) => {
          triggerActionHaptic(Haptics.ImpactFeedbackStyle.Heavy);
          handleDeleteAction(message);
        }}
      />

      <Modal
        transparent
        visible={editHistoryVisible}
        animationType="fade"
        onRequestClose={closeEditHistory}
      >
        <Pressable style={styles.editHistoryBackdrop} onPress={closeEditHistory} />
        <View style={styles.editHistorySheet}>
          <BlurView
            intensity={34}
            tint={isDark ? 'dark' : 'light'}
            style={styles.editHistoryBlur}
          />
          <View style={styles.editHistoryHeader}>
            <View>
              <Text style={styles.editHistoryTitle}>Edit history</Text>
              <Text style={styles.editHistorySubtitle}>
                {editHistoryMessage
                  ? `${formatDayLabel(editHistoryMessage.timestamp)} ${formatTime(editHistoryMessage.timestamp)}`
                  : 'Message edits'}
              </Text>
            </View>
            <TouchableOpacity onPress={closeEditHistory} style={styles.editHistoryClose}>
              <MaterialCommunityIcons name="close" size={18} color={theme.textMuted} />
            </TouchableOpacity>
          </View>
          <ScrollView contentContainerStyle={styles.editHistoryContent}>
            {editHistoryMessage ? (
              <View style={styles.editHistoryCard}>
                <View style={styles.editHistoryLabelRow}>
                  <MaterialCommunityIcons name="pencil-outline" size={14} color={theme.tint} />
                  <Text style={styles.editHistoryLabel}>Current</Text>
                </View>
                <Text style={styles.editHistoryText}>{editHistoryMessage.text}</Text>
                <Text style={styles.editHistoryMeta}>
                  {formatDayLabel(editHistoryMessage.timestamp)} {formatTime(editHistoryMessage.timestamp)}
                </Text>
              </View>
            ) : null}
            {editHistoryLoading ? (
              <Text style={styles.editHistoryHint}>Loading edit history...</Text>
            ) : editHistoryEntries.length === 0 ? (
              <Text style={styles.editHistoryEmpty}>No edits recorded yet.</Text>
            ) : (
              editHistoryEntries.map((entry) => {
                const editedAt = new Date(entry.created_at);
                return (
                  <View key={entry.id} style={styles.editHistoryCard}>
                    <View style={styles.editHistoryLabelRow}>
                      <MaterialCommunityIcons name="history" size={14} color={theme.textMuted} />
                      <Text style={styles.editHistoryLabel}>Previous</Text>
                    </View>
                    <Text style={styles.editHistoryText}>{entry.previous_text}</Text>
                    <Text style={styles.editHistoryMeta}>
                      {formatDayLabel(editedAt)} {formatTime(editedAt)}
                    </Text>
                  </View>
                );
              })
            )}
          </ScrollView>
        </View>
      </Modal>

      <SecureViewOnceViewer
        visible={Boolean(viewOnceModalMessage)}
        loading={viewOnceDecrypting}
        mediaUri={viewOnceMediaUri}
        isVideo={Boolean(
          viewOnceModalMessage?.type === 'video' ||
          (viewOnceModalMessage?.encryptedMediaMime || '').includes('video')
        )}
        accentColor={theme.tint}
        onClose={() => { void closeViewOnceMessage(); }}
        onReact={() => {
          const message = viewOnceModalMessage;
          if (!message) return;
          void closeViewOnceMessage().then(() => {
            requestAnimationFrame(() => setShowReactions(message.id));
          });
        }}
        onReply={() => {
          if (!viewOnceModalMessage) return;
          replyToMessage(viewOnceModalMessage);
          void closeViewOnceMessage();
        }}
      />

      <Modal
        transparent
        visible={reportModalVisible}
        animationType="fade"
        onRequestClose={closeReportModal}
      >
        <Pressable style={styles.reportBackdrop} onPress={closeReportModal} />
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.reportSheet}
        >
          <BlurView
            intensity={40}
            tint={isDark ? 'dark' : 'light'}
            style={styles.reportBlur}
          />
          <View style={styles.reportContent}>
            <Text style={styles.reportTitle}>
              {reportEvidenceMessage ? 'Report message' : `Report ${userName}`}
            </Text>
            <Text style={styles.reportSubtitle}>
              {reportEvidenceMessage
                ? 'This message will be attached privately for Betweener review.'
                : 'Reports are private. Help us understand what happened so Betweener can review it.'}
            </Text>
            {reportEvidenceMessage && reportEvidencePreview ? (
              <View style={styles.reportEvidenceCard}>
                <View style={styles.reportEvidenceIcon}>
                  <MaterialCommunityIcons name="message-alert-outline" size={17} color={theme.tint} />
                </View>
                <View style={styles.reportEvidenceCopy}>
                  <Text style={styles.reportEvidenceLabel}>Message evidence</Text>
                  <Text style={styles.reportEvidenceText} numberOfLines={3}>
                    {reportEvidencePreview}
                  </Text>
                </View>
              </View>
            ) : null}
            <View style={styles.reportReasonGrid}>
              {REPORT_REASONS.map((reason) => {
                const isSelected = reportReasonId === reason.id;
                return (
                  <TouchableOpacity
                    key={reason.id}
                    style={[
                      styles.reportReasonChip,
                      isSelected && styles.reportReasonChipActive,
                    ]}
                    onPress={() => setReportReasonId(reason.id)}
                  >
                    <Text
                      style={[
                        styles.reportReasonLabel,
                        isSelected && styles.reportReasonLabelActive,
                      ]}
                    >
                      {reason.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            <View style={styles.reportInputWrap}>
              <TextInput
                style={styles.reportInput}
                placeholder="Add details (optional)"
                placeholderTextColor={theme.textMuted}
                value={reportDetails}
                onChangeText={setReportDetails}
                multiline
              />
            </View>
            {!isBlockedByMe ? (
              <TouchableOpacity
                style={[
                  styles.reportBlockOption,
                  reportShouldBlock && styles.reportBlockOptionActive,
                ]}
                onPress={() => setReportShouldBlock((prev) => !prev)}
                activeOpacity={0.85}
              >
                <View style={[
                  styles.reportBlockCheck,
                  reportShouldBlock && styles.reportBlockCheckActive,
                ]}>
                  {reportShouldBlock ? (
                    <MaterialCommunityIcons name="check" size={14} color={Colors.light.background} />
                  ) : null}
                </View>
                <View style={styles.reportBlockCopy}>
                  <Text style={styles.reportBlockTitle}>Also block this member</Text>
                  <Text style={styles.reportBlockText}>
                    They will not be notified, and the chat will move out of your way.
                  </Text>
                </View>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity
              style={[
                styles.reportSubmitButton,
                (!reportReasonId || reportSubmitting) && styles.reportSubmitDisabled,
              ]}
              disabled={!reportReasonId || reportSubmitting}
              onPress={submitReport}
            >
              {reportSubmitting ? (
                <ActivityIndicator size="small" color={Colors.light.background} />
              ) : (
                <Text style={styles.reportSubmitText}>
                  {reportShouldBlock && !isBlockedByMe ? 'Send report & block' : 'Send report'}
                </Text>
              )}
            </TouchableOpacity>
          </View>
          <TouchableOpacity
            style={styles.reportCancel}
            onPress={closeReportModal}
          >
            <Text style={styles.reportCancelText}>Cancel</Text>
          </TouchableOpacity>
        </KeyboardAvoidingView>
      </Modal>

      <ChatImageViewer
        visible={imageViewerVisible}
        uri={imageViewerUrl}
        loading={imageViewerLoading}
        hasError={imageViewerError}
        currentIndex={imageViewerAlbumIndex}
        itemCount={imageViewerAlbumCount}
        caption={imageViewerSourceRef.current?.message.mediaCaption
          ?? imageViewerSourceRef.current?.message.text
          ?? null}
        topInset={insets.top}
        bottomInset={insets.bottom}
        scale={imageScale}
        styles={styles}
        onPinchGesture={onImagePinchEvent}
        onPinchStateChange={onImagePinchStateChange}
        onClose={closeImageViewer}
        onMove={moveMediaViewer}
        onRetry={retryImageViewer}
        onManage={
          imageViewerSourceRef.current?.message.senderId === user?.id
          && ['queued', 'sending', 'failed'].includes(imageViewerSourceRef.current?.message.status ?? '')
          && imageViewerAlbumCount > 1
            ? () => {
                const source = imageViewerSourceRef.current;
                if (!source) return;
                manageAlbumItem(source.message, source.albumIndex);
              }
            : undefined
        }
        onLoadStart={() => {
          setImageViewerLoading(true);
          setImageViewerError(false);
        }}
        onLoad={() => {
          setImageViewerLoading(false);
          setImageViewerError(false);
        }}
        onError={() => {
          setImageViewerLoading(false);
          setImageViewerError(true);
        }}
      />

      <ChatImmersiveVideoViewer
        visible={Boolean(videoViewerUrl)}
        uri={videoViewerUrl}
        onClose={closeVideoViewer}
        currentIndex={imageViewerAlbumIndex}
        itemCount={imageViewerAlbumCount}
        caption={imageViewerSourceRef.current?.message.mediaCaption
          ?? imageViewerSourceRef.current?.message.text
          ?? null}
        onPrevious={() => moveMediaViewer(-1)}
        onNext={() => moveMediaViewer(1)}
        onRetry={retryCurrentAlbumViewerItem}
        onManage={
          imageViewerSourceRef.current?.message.senderId === user?.id &&
          ['queued', 'sending', 'failed'].includes(imageViewerSourceRef.current?.message.status ?? '') &&
          imageViewerAlbumCount > 1
            ? () => {
                const source = imageViewerSourceRef.current;
                if (!source) return;
                manageAlbumItem(source.message, source.albumIndex);
              }
            : undefined
        }
      />

      <ChatDocumentViewer
        visible={Boolean(documentViewer)}
        uri={documentViewer?.uri ?? null}
        title={documentViewer?.title ?? 'Document'}
        readAccessRoot={documentViewer?.readAccessRoot}
        onClose={closeDocumentViewer}
      />

      <ChatLocationViewer
        message={locationViewerMessage}
        currentUserId={user?.id}
        now={nowTick}
        isDark={isDark}
        theme={theme}
        styles={styles}
        onClose={closeLocationViewer}
        onStopSharing={stopLiveSharing}
      />

      <ChatLocationPicker
        visible={locationModalVisible}
        mapRef={mapRef}
        mapInitialRegion={mapInitialRegion}
        selectedPlace={selectedPlace}
        locationStatus={locationStatus}
        sheetAnimation={locationSheetAnim}
        searchQuery={locationSearchQuery}
        searchLoading={searchLoading}
        suggestions={locationSuggestions}
        nearbyPlaces={nearbyPlaces}
        placesLoading={placesLoading}
        hasPlacesKey={hasPlacesKey}
        liveDurationMinutes={liveDurationMinutes}
        locationError={locationError}
        showLoading={showLocationLoading}
        isDark={isDark}
        theme={theme}
        styles={styles}
        onClose={closeLocationModal}
        onMapPress={handleMapPress}
        onSearchQueryChange={setLocationSearchQuery}
        onSuggestionPress={handleSuggestionPress}
        onSelectPlace={selectPlace}
        onLiveDurationChange={setLiveDurationMinutes}
        onSendPin={handleSendLocation}
        onSendLive={handleSendLiveLocation}
      />

      {momentViewerVisible && momentUsersWithContent.length > 0 ? (
        <MomentViewer
          visible={momentViewerVisible}
          users={momentUsersWithContent}
          startUserId={momentViewerUserId}
          onMomentViewed={(momentId) => {
            const normalizedMomentId = String(momentId || "").trim();
            if (!normalizedMomentId) return;
            setViewedMomentIds((prev) => {
              if (prev.has(normalizedMomentId)) return prev;
              const next = new Set(prev);
              next.add(normalizedMomentId);
              return next;
            });
            setViewedMomentIdsReady(true);
          }}
          onClose={handleCloseMomentViewer}
        />
      ) : null}

      {/* Messages */}
      <KeyboardAvoidingView
        style={styles.chatContainer}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={0}
      >
        <ChatBackground tone={isDark ? 'dark' : 'light'} />
        {showJumpToBottom &&
          !showThreadBootstrapLoader &&
          !showMoodStickers &&
          !showImagePicker && (
            <Pressable
              style={[
                styles.jumpToBottomButton,
                {
                  bottom:
                    (replyingTo ? 140 : 96) +
                    (keyboardInset ? Math.max(0, keyboardInset - 12) : 0),
                },
              ]}
              onPress={() => {
                shouldAutoScrollRef.current = true;
                maybeScrollToEnd(true);
              }}
            >
              <MaterialCommunityIcons name="chevron-down" size={20} color={Colors.light.background} />
            </Pressable>
          )}
        {showThreadBootstrapLoader ? (
          <View style={styles.threadBootstrapLoader}>
            <ActivityIndicator size="small" color={theme.tint} />
          </View>
        ) : (
          <>
            <ChatMessageList
              routeKey={routeId}
              listRef={flatListRef}
              messages={renderedMessages}
              journalPeerUserId={!isChatBlocked && !peerHasLeftBetweener ? activePeerMessageUserId : null}
              hasEarlierMessages={hasMore}
              renderItem={renderMessage}
              getItemType={getMessageItemType}
              keyExtractor={keyExtractor}
              contentContainerStyle={styles.messagesList}
              header={renderLoadEarlier}
              empty={null}
              onScroll={handleScroll}
              onStartReached={handleStartReached}
              onContentSizeChange={handleMessagesContentSizeChange}
              onLayout={handleMessagesLayout}
              onScrollBeginDrag={onScrollBeginDrag}
              onScrollEndDrag={onScrollEndDrag}
              onMomentumScrollBegin={onMomentumScrollBegin}
              onMomentumScrollEnd={onMomentumScrollEnd}
              onViewableItemsChanged={onViewableItemsChanged}
              viewabilityConfig={messageListViewabilityConfig}
            />

            {renderTypingIndicator()}
          </>
        )}
        {mediaUploadStatus ? (
          <View style={styles.mediaUploadNotice}>
            <View style={styles.mediaUploadIcon}>
              <MaterialCommunityIcons name={mediaUploadStatus.icon} size={17} color={theme.tint} />
            </View>
            <View style={styles.mediaUploadCopy}>
              <Text style={styles.mediaUploadTitle}>{mediaUploadStatus.title}</Text>
              <Text style={styles.mediaUploadSubtitle}>{mediaUploadStatus.subtitle}</Text>
            </View>
            <ActivityIndicator size="small" color={theme.tint} />
          </View>
        ) : null}

        {mediaSafetyNotice ? (
          <ChatMediaSafetyNotice
            key={mediaSafetyNotice.id}
            notice={mediaSafetyNotice}
            theme={theme}
            isDark={isDark}
            dismissWhenContinued={shouldDismissMediaSafetyNotice}
            onDismiss={() => {
              setMediaSafetyNotice((current) =>
                current?.id === mediaSafetyNotice.id ? null : current,
              );
            }}
            onChooseAnother={() => {
              void handleLibraryPress();
            }}
          />
        ) : null}

        {recoveredMediaRejection?.scope === sendThreadScope && recoveredMediaRejection.owner === mediaOwner &&
          mediaOwner?.isCurrent() ? (
          <ChatRecoveredMediaRejection onDismiss={() => {
            if (!mediaOwner.isCurrent() || !isCurrentSendThread()) return;
            dismissedRecoveredMediaRejectionRef.current = recoveredMediaRejection.id;
            setRecoveredMediaRejection(null);
          }} />
        ) : null}

        {!needsRouteIdentityResolution ? (
          <ChatComposer
            styles={styles}
            theme={theme}
            isDark={isDark}
            inputRef={inputRef}
            inputText={inputText}
            onChangeText={handleInputChange}
            onSelectionChange={handleInputSelectionChange}
            onFocus={handleInputFocus}
            onBlur={handleInputBlur}
            placeholderTextColor={withAlpha(theme.textMuted, isDark ? 0.66 : 0.72)}
            isRecording={isRecording}
            isVoicePreviewReady={isVoicePreviewReady}
            isVoicePreviewPlaying={isVoicePreviewPlaying}
            isUploadingVoice={isUploadingVoice}
            recordingDuration={recordingDuration}
            voiceButtonScale={voiceButtonScale}
            recordingAnimation={recordingAnimation}
            showImagePicker={showImagePicker}
            showMoodStickers={showMoodStickers}
            isInputFocused={isInputFocused}
            replyingTo={replyingTo}
            editingMessage={editingMessage}
            isChatBlocked={isChatBlocked}
            isBlockedByMe={isBlockedByMe}
            onConfirmUnblock={confirmUnblockUser}
            onCancelReply={cancelReply}
            onCancelEdit={cancelEdit}
            onToggleAttachment={toggleComposerAttachmentSheet}
            onToggleMoodStickers={toggleComposerMoodStickers}
            onStartVoiceRecording={startVoiceRecording}
            onDiscardVoiceRecording={discardVoiceRecording}
            onFinishVoiceRecording={finishVoiceRecording}
            onToggleVoicePreview={toggleVoicePreview}
            onSendVoiceRecording={sendVoiceRecording}
            onSendMessage={sendMessage}
          />
        ) : null}

        {renderMoodStickersPanel()}

        {/* Image Picker Actions */}
        {showImagePicker && (
          <Animated.View
            pointerEvents={showImagePicker ? "auto" : "none"}
            style={[
              styles.attachmentSheet,
              {
                opacity: attachmentAnim,
                transform: [
                  {
                    translateY: attachmentAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [attachmentSheetHeight + insets.bottom + 24, 0],
                    }),
                  },
                ],
              },
            ]}
          >
            <BlurView
              pointerEvents="none"
              intensity={40}
              tint={isDark ? "dark" : "light"}
              style={StyleSheet.absoluteFill}
            />
            <View style={styles.attachmentHandle} />
            <View style={styles.imagePickerHeader}>
              <Text style={styles.imagePickerTitle}>Share</Text>
              <View style={styles.imagePickerHeaderActions}>
                <TouchableOpacity
                  accessibilityRole="switch"
                  accessibilityLabel="Send photos in HD"
                  accessibilityHint="Uses more data and preserves more image detail"
                  accessibilityState={{ checked: imageSendQuality === 'hd' }}
                  hitSlop={6}
                  style={[
                    styles.imageQualityButton,
                    imageSendQuality === 'hd' && styles.imageQualityButtonActive,
                  ]}
                  onPress={() => {
                    Haptics.selectionAsync().catch(() => {});
                    setImageSendQuality((current) => current === 'hd' ? 'standard' : 'hd');
                  }}
                >
                  <MaterialCommunityIcons
                    name="high-definition-box"
                    size={17}
                    color={imageSendQuality === 'hd' ? theme.tint : theme.textMuted}
                  />
                  <Text
                    style={[
                      styles.imageQualityButtonText,
                      imageSendQuality === 'hd' && styles.imageQualityButtonTextActive,
                    ]}
                  >
                    HD
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="Close share options"
                  hitSlop={6}
                  style={styles.imagePickerClose}
                  onPress={closeAttachmentSheet}
                >
                  <MaterialCommunityIcons name="close" size={18} color={theme.textMuted} />
                </TouchableOpacity>
              </View>
            </View>

            <ScrollView
              style={styles.attachmentSheetScroll}
              contentContainerStyle={styles.attachmentSheetContent}
              showsVerticalScrollIndicator={false}
              bounces={false}
              keyboardShouldPersistTaps="handled"
            >
              <Animated.View
                style={{
                  opacity: attachmentAnim.interpolate({
                    inputRange: [0.08, 0.42, 1],
                    outputRange: [0, 1, 1],
                    extrapolate: 'clamp',
                  }),
                  transform: [{
                    translateY: attachmentAnim.interpolate({
                      inputRange: [0.08, 0.48, 1],
                      outputRange: [8, 0, 0],
                      extrapolate: 'clamp',
                    }),
                  }],
                }}
              >
                <TouchableOpacity
                  accessibilityRole="switch"
                  accessibilityLabel="View once encrypted media"
                  accessibilityHint="Applies to the next photo or video"
                  accessibilityState={{ checked: viewOnceMode }}
                  style={[
                    styles.viewOnceAttachmentChip,
                    viewOnceMode && styles.viewOnceAttachmentChipActive,
                  ]}
                  onPress={async () => {
                    Haptics.selectionAsync().catch(() => {});
                    if (!viewOnceMode) {
                      if (!await confirmSecureViewOncePolicy()) return;
                      const keys = await ensureViewOnceKeys();
                      if (!keys) return;
                    }
                    setViewOnceMode((prev) => !prev);
                  }}
                >
                  <SecureViewOnceSeal
                    state={viewOnceMode ? 'armed' : 'idle'}
                    color={viewOnceMode ? theme.tint : theme.textMuted}
                    backgroundColor={theme.backgroundSubtle}
                    size={27}
                    iconSize={15}
                    pulse={viewOnceMode}
                  />
                  <Text
                    style={[
                      styles.viewOnceAttachmentChipText,
                      viewOnceMode && styles.viewOnceAttachmentChipTextActive,
                    ]}
                  >
                    View once
                  </Text>
                  {viewOnceMode ? (
                    <MaterialCommunityIcons name="check" size={14} color={theme.tint} />
                  ) : null}
                </TouchableOpacity>
              </Animated.View>

              <View style={styles.imagePickerGrid}>
                <Animated.View
                  style={[
                    styles.imagePickerOptionMotion,
                    {
                      opacity: attachmentAnim.interpolate({
                        inputRange: [0.16, 0.5, 1],
                        outputRange: [0, 1, 1],
                        extrapolate: 'clamp',
                      }),
                      transform: [{
                        translateY: attachmentAnim.interpolate({
                          inputRange: [0.16, 0.56, 1],
                          outputRange: [12, 0, 0],
                          extrapolate: 'clamp',
                        }),
                      }],
                    },
                  ]}
                >
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Camera"
                    style={styles.imagePickerOption}
                    onPress={handleCameraPress}
                  >
                    <View style={styles.imagePickerIcon}>
                      <MaterialCommunityIcons name="camera-outline" size={23} color={theme.tint} />
                    </View>
                    {viewOnceMode && (
                      <View style={styles.viewOnceMediaBadge}>
                        <MaterialCommunityIcons name="lock" size={12} color={Colors.light.background} />
                        <Text style={styles.viewOnceMediaBadgeText}>Once</Text>
                      </View>
                    )}
                    <Text style={styles.imagePickerLabel}>Camera</Text>
                  </TouchableOpacity>
                </Animated.View>

                <Animated.View
                  style={[
                    styles.imagePickerOptionMotion,
                    {
                      opacity: attachmentAnim.interpolate({
                        inputRange: [0.24, 0.58, 1],
                        outputRange: [0, 1, 1],
                        extrapolate: 'clamp',
                      }),
                      transform: [{
                        translateY: attachmentAnim.interpolate({
                          inputRange: [0.24, 0.64, 1],
                          outputRange: [12, 0, 0],
                          extrapolate: 'clamp',
                        }),
                      }],
                    },
                  ]}
                >
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Photos"
                    style={styles.imagePickerOption}
                    onPress={handleLibraryPress}
                  >
                    <View style={styles.imagePickerIcon}>
                      <MaterialCommunityIcons name="image-multiple-outline" size={23} color={theme.tint} />
                    </View>
                    {viewOnceMode && (
                      <View style={styles.viewOnceMediaBadge}>
                        <MaterialCommunityIcons name="lock" size={12} color={Colors.light.background} />
                        <Text style={styles.viewOnceMediaBadgeText}>Once</Text>
                      </View>
                    )}
                    <Text style={styles.imagePickerLabel}>Photos</Text>
                  </TouchableOpacity>
                </Animated.View>

                <Animated.View
                  style={[
                    styles.imagePickerOptionMotion,
                    {
                      opacity: attachmentAnim.interpolate({
                        inputRange: [0.32, 0.66, 1],
                        outputRange: [0, 1, 1],
                        extrapolate: 'clamp',
                      }),
                      transform: [{
                        translateY: attachmentAnim.interpolate({
                          inputRange: [0.32, 0.72, 1],
                          outputRange: [12, 0, 0],
                          extrapolate: 'clamp',
                        }),
                      }],
                    },
                  ]}
                >
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Documents"
                    style={styles.imagePickerOption}
                    onPress={handleDocumentPress}
                  >
                    <View style={styles.imagePickerIcon}>
                      <MaterialCommunityIcons name="file-document-outline" size={23} color={theme.tint} />
                    </View>
                    <Text style={styles.imagePickerLabel}>Documents</Text>
                  </TouchableOpacity>
                </Animated.View>

                <Animated.View
                  style={[
                    styles.imagePickerOptionMotion,
                    {
                      opacity: attachmentAnim.interpolate({
                        inputRange: [0.4, 0.74, 1],
                        outputRange: [0, 1, 1],
                        extrapolate: 'clamp',
                      }),
                      transform: [{
                        translateY: attachmentAnim.interpolate({
                          inputRange: [0.4, 0.8, 1],
                          outputRange: [12, 0, 0],
                          extrapolate: 'clamp',
                        }),
                      }],
                    },
                  ]}
                >
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Location"
                    style={styles.imagePickerOption}
                    onPress={handleLocationPress}
                  >
                    <View style={styles.imagePickerIcon}>
                      <MaterialCommunityIcons name="map-marker-outline" size={23} color={theme.tint} />
                    </View>
                    <Text style={styles.imagePickerLabel}>Location</Text>
                  </TouchableOpacity>
                </Animated.View>
              </View>
            </ScrollView>
          </Animated.View>
        )}
      </KeyboardAvoidingView>

    </ChatThreadView>
  );
}
