import * as FileSystem from "expo-file-system/legacy";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, Keyboard } from "react-native";
import { encodeBase64 } from "tweetnacl-util";

import type { MessageType } from "@/components/chat/types";
import { getApplicationChatSession } from "@/lib/auth/application-chat-owner";
import {
  createViewOnceOpenAttemptId,
  prepareViewOnceAttachment,
} from "@/lib/chat/attachment-lifecycle";
import { reserveViewOncePlaybackFile } from "@/lib/chat/attachments/view-once-playback-files";
import { ChatRepository } from "@/lib/chat/local/chat-db";
import {
  isViewOnceAlreadyConsumedError,
  mergeViewOnceStatus,
} from "@/lib/chat/view-once-status";
import {
  acquireSecureViewOnceCaptureLease,
  type SecureViewOnceCaptureLease,
} from '@/lib/chat/view-once/secure-view-once-capture';
import { decryptMediaBytes, getOrCreateDeviceKeypair } from "@/lib/e2ee";
import { createSessionBoundDataClient, supabase } from "@/lib/supabase";

type MessageEditRow = {
  id: string;
  message_id: string;
  editor_user_id: string;
  previous_text: string;
  created_at: string;
};

type ReactionSummaryItem = {
  emoji: string;
  count: number;
};

type ReactionListItem = {
  userId: string;
  emoji: string;
};

type UseChatThreadMessageUiArgs = {
  currentUserId?: string | null;
  isChatProjectionCurrent?: () => boolean;
  conversationId?: string | null;
  renderedMessages: MessageType[];
  pinnedMessageIds: string[];
  setShowReactions: React.Dispatch<React.SetStateAction<string | null>>;
  viewOnceStatusRef: React.MutableRefObject<Record<string, { viewedByMe: boolean; viewedByPeer: boolean }>>;
  setViewOnceStatus: React.Dispatch<
    React.SetStateAction<Record<string, { viewedByMe: boolean; viewedByPeer: boolean }>>
  >;
  _chatMediaBucket: string;
};

type ViewOncePlaybackFile = Awaited<ReturnType<typeof reserveViewOncePlaybackFile>>;

type ViewOncePlayback = {
  abort: AbortController;
  isOwnerCurrent: () => boolean;
  publishedFile?: ViewOncePlaybackFile;
  captureLease?: SecureViewOnceCaptureLease;
};

export const useChatThreadMessageUi = ({
  currentUserId,
  isChatProjectionCurrent,
  conversationId,
  renderedMessages,
  pinnedMessageIds,
  setShowReactions,
  viewOnceStatusRef,
  setViewOnceStatus,
  _chatMediaBucket,
}: UseChatThreadMessageUiArgs) => {
  const [messageActionsVisible, setMessageActionsVisible] = useState(false);
  const [actionMessageId, setActionMessageId] = useState<string | null>(null);
  const [viewOnceModalMessage, setViewOnceModalMessage] = useState<MessageType | null>(null);
  const [viewOnceMediaUri, setViewOnceMediaUri] = useState<string | null>(null);
  const [viewOnceDecrypting, setViewOnceDecrypting] = useState(false);
  const [editHistoryVisible, setEditHistoryVisible] = useState(false);
  const [editHistoryMessage, setEditHistoryMessage] = useState<MessageType | null>(null);
  const [editHistoryEntries, setEditHistoryEntries] = useState<MessageEditRow[]>([]);
  const [editHistoryLoading, setEditHistoryLoading] = useState(false);
  const [reactionSheetVisible, setReactionSheetVisible] = useState(false);
  const [reactionSheetMessageId, setReactionSheetMessageId] = useState<string | null>(null);
  const [reactionSheetEmoji, setReactionSheetEmoji] = useState<string | null>(null);
  const isMountedRef = useRef(true);
  const playbackOwner = getApplicationChatSession().owner;
  const viewScope = useMemo(() => ({ currentUserId, conversationId }), [currentUserId, conversationId]);
  const viewScopeRef = useRef<typeof viewScope | null>(null);
  const activePlayback = useRef<ViewOncePlayback | null>(null);

  const retireViewOncePlayback = useCallback(async () => {
    const retired = activePlayback.current;
    activePlayback.current = null;
    retired?.abort.abort();
    await Promise.allSettled([
      retired?.publishedFile?.discard(),
      retired?.captureLease?.release(),
    ].filter((operation): operation is Promise<void> => Boolean(operation)));
  }, []);

  const closeViewOnceMessage = useCallback(async () => {
    const retired = retireViewOncePlayback();
    setViewOnceModalMessage(null);
    setViewOnceDecrypting(false);
    setViewOnceMediaUri(null);
    await retired;
  }, [retireViewOncePlayback]);

  useLayoutEffect(() => {
    viewScopeRef.current = viewScope;
    void closeViewOnceMessage();
    return () => {
      viewScopeRef.current = null;
      void retireViewOncePlayback();
    };
  }, [viewScope, closeViewOnceMessage, retireViewOncePlayback]);

  useEffect(() => {
    isMountedRef.current = true;
    const unsubscribeOwner = playbackOwner.subscribe(() => {
      if (activePlayback.current && !activePlayback.current.isOwnerCurrent()) void closeViewOnceMessage();
    });
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active" && activePlayback.current) void closeViewOnceMessage();
    });
    return () => {
      isMountedRef.current = false;
      unsubscribeOwner();
      subscription.remove();
      void retireViewOncePlayback();
    };
  }, [playbackOwner, closeViewOnceMessage, retireViewOncePlayback]);

  const actionMessage = useMemo(() => {
    if (!actionMessageId) return null;
    return renderedMessages.find((msg) => msg.id === actionMessageId) ?? null;
  }, [actionMessageId, renderedMessages]);

  const isActionPinned = useMemo(() => {
    if (!actionMessage) return false;
    return pinnedMessageIds.includes(actionMessage.id);
  }, [actionMessage, pinnedMessageIds]);

  const canEditAction = useMemo(() => {
    if (!actionMessage || !currentUserId) return false;
    return (
      actionMessage.senderId === currentUserId &&
      actionMessage.type === "text" &&
      !actionMessage.deletedForAll &&
      !actionMessage.id.startsWith("temp-")
    );
  }, [actionMessage, currentUserId]);

  const canRetryActionMessage = useMemo(() => {
    if (!actionMessage || !currentUserId) return false;
    return (
      actionMessage.senderId === currentUserId &&
      actionMessage.type !== "system" &&
      !actionMessage.isSystem &&
      !actionMessage.isViewOnce &&
      actionMessage.status === "failed" &&
      !actionMessage.deletedForAll
    );
  }, [actionMessage, currentUserId]);

  const canReportActionMessage = useMemo(() => {
    if (!actionMessage || !currentUserId) return false;
    return (
      actionMessage.senderId !== currentUserId &&
      actionMessage.type !== "system" &&
      !actionMessage.isSystem &&
      !actionMessage.deletedForAll &&
      !actionMessage.id.startsWith("temp-")
    );
  }, [actionMessage, currentUserId]);

  const reactionSheetMessage = useMemo(() => {
    if (!reactionSheetMessageId) return null;
    return renderedMessages.find((msg) => msg.id === reactionSheetMessageId) ?? null;
  }, [reactionSheetMessageId, renderedMessages]);

  const reactionSummary = useMemo<ReactionSummaryItem[]>(() => {
    if (!reactionSheetMessage) return [];
    const counts = new Map<string, number>();
    (reactionSheetMessage.reactions ?? []).forEach((reaction) => {
      counts.set(reaction.emoji, (counts.get(reaction.emoji) ?? 0) + 1);
    });
    return Array.from(counts.entries())
      .map(([emoji, count]) => ({ emoji, count }))
      .sort((a, b) => b.count - a.count);
  }, [reactionSheetMessage]);

  const reactionSheetList = useMemo<ReactionListItem[]>(() => {
    if (!reactionSheetMessage) return [];
    const list = reactionSheetMessage.reactions ?? [];
    if (!reactionSheetEmoji) return list;
    return list.filter((reaction) => reaction.emoji === reactionSheetEmoji);
  }, [reactionSheetEmoji, reactionSheetMessage]);

  const ensureOwnKeypair = useCallback(async (client: typeof supabase, assertOpen: () => void) => {
    if (!currentUserId) return null;
    const keypair = await getOrCreateDeviceKeypair();
    assertOpen();
    const { data, error } = await client
      .from("profiles")
      .select("public_key")
      .eq("user_id", currentUserId)
      .maybeSingle();
    assertOpen();
    if (error) {
      console.log("[chat] fetch own public key error", error);
    }
    if (!data?.public_key || data.public_key !== keypair.publicKeyB64) {
      const { error: updateError } = await client
        .from("profiles")
        .update({ public_key: keypair.publicKeyB64 })
        .eq("user_id", currentUserId);
      if (updateError) {
        console.log("[chat] update public key error", updateError);
      }
    }
    return keypair;
  }, [currentUserId]);

  const fetchPeerPublicKey = useCallback(async (client: typeof supabase) => {
    if (!conversationId) return null;
    const { data, error } = await client
      .from("profiles")
      .select("public_key")
      .eq("user_id", conversationId)
      .maybeSingle();
    if (error) {
      console.log("[chat] fetch peer public key error", error);
      return null;
    }
    return data?.public_key ?? null;
  }, [conversationId]);

  const openReactionSheet = useCallback((message: MessageType) => {
    setReactionSheetMessageId(message.id);
    setReactionSheetEmoji(null);
    setReactionSheetVisible(true);
  }, []);

  const closeReactionSheet = useCallback(() => {
    setReactionSheetVisible(false);
    setReactionSheetMessageId(null);
    setReactionSheetEmoji(null);
  }, []);

  const openEditHistory = useCallback(async (message: MessageType) => {
    if (!message.editedAt) return;
    setEditHistoryMessage(message);
    setEditHistoryVisible(true);
    setEditHistoryEntries([]);
    setEditHistoryLoading(true);
    const { data, error } = await supabase
      .from("message_edits")
      .select("id,message_id,editor_user_id,previous_text,created_at")
      .eq("message_id", message.id)
      .order("created_at", { ascending: false });
    if (error) {
      console.log("[chat] edit history error", error);
      setEditHistoryEntries([]);
      setEditHistoryLoading(false);
      return;
    }
    setEditHistoryEntries((data || []) as MessageEditRow[]);
    setEditHistoryLoading(false);
  }, []);

  const closeEditHistory = useCallback(() => {
    setEditHistoryVisible(false);
    setEditHistoryMessage(null);
    setEditHistoryEntries([]);
  }, []);

  const markViewOnceViewedByMe = useCallback((message: MessageType) => {
    if (!currentUserId) return;
    const next = mergeViewOnceStatus(viewOnceStatusRef.current[message.id], {
      viewedByMe: true,
    });
    viewOnceStatusRef.current[message.id] = next;
    setViewOnceStatus((prev) => ({
      ...prev,
      [message.id]: mergeViewOnceStatus(prev[message.id], next),
    }));
    const threadId = conversationId || message.senderId;
    if (threadId) {
      void ChatRepository.upsertViewOnceStatuses(
        currentUserId,
        threadId,
        [{ messageId: message.id, ...next }],
        { priority: 'user-blocking' },
      ).catch((error) => {
        console.log('[chat] persist consumed view-once status error', error);
      });
    }
  }, [conversationId, currentUserId, setViewOnceStatus, viewOnceStatusRef]);

  const openViewOnceMessage = useCallback(async (message: MessageType) => {
    if (!currentUserId || !conversationId || message.senderId !== conversationId || message.senderId === currentUserId) return;
    if (isChatProjectionCurrent && !isChatProjectionCurrent()) return;
    if (!message.isViewOnce || !message.encryptedMedia || message.deletedForAll) return;
    if (!isMountedRef.current || viewScopeRef.current !== viewScope || activePlayback.current || AppState.currentState !== "active") return;
    if (viewOnceStatusRef.current[message.id]?.viewedByMe) {
      const [localStatus] = await ChatRepository.getViewOnceStatuses(currentUserId, [message.id], {
        priority: 'user-blocking',
      });
      const resumable = Boolean(
        localStatus?.open_attempt_id &&
        Date.parse(localStatus.open_attempt_expires_at ?? '') > Date.now(),
      );
      if (!resumable || !isMountedRef.current || viewScopeRef.current !== viewScope || activePlayback.current) return;
    }
    const session = playbackOwner.snapshot();
    if (!session || session.userId !== currentUserId) return;
    const playback: ViewOncePlayback = {
      abort: new AbortController(),
      isOwnerCurrent: () => {
        const live = playbackOwner.snapshot();
        return live?.userId === session.userId && live.generation === session.generation &&
          (isChatProjectionCurrent?.() ?? true);
      },
    };
    const canProjectClaim = () =>
      isMountedRef.current && viewScopeRef.current === viewScope && playback.isOwnerCurrent();
    const isOpen = () =>
      activePlayback.current === playback && canProjectClaim() && AppState.currentState === "active";
    const assertOpen = () => {
      if (!isOpen()) throw new Error("view_once_playback_retired");
    };
    activePlayback.current = playback;
    setViewOnceModalMessage(message);
    setViewOnceMediaUri(null);
    setViewOnceDecrypting(true);
    let reservedFile: ViewOncePlaybackFile | undefined;
    let cipherBytes: Uint8Array | undefined;
    let plaintext: Uint8Array | null | undefined;
    let localOpenAttempt: { attemptId: string; expiresAt: string } | undefined;

    try {
      playback.captureLease = await acquireSecureViewOnceCaptureLease();
      assertOpen();
      const client = createSessionBoundDataClient(() => {
        assertOpen();
        return playbackOwner.accessToken(session);
      });
      const keypair = await ensureOwnKeypair(client, assertOpen);
      assertOpen();
      if (!keypair) throw new Error("missing_keypair");

      const localAttempt = await ChatRepository.getOrCreateViewOnceOpenAttempt(
        currentUserId,
        conversationId,
        message.id,
        createViewOnceOpenAttemptId(),
        new Date(Date.now() + 2 * 60_000).toISOString(),
      );
      localOpenAttempt = localAttempt;
      assertOpen();
      const prepared = await prepareViewOnceAttachment(message.id, localAttempt.attemptId, client);
      assertOpen();
      const senderPublicKey = prepared.senderPublicKey || await fetchPeerPublicKey(client);
      assertOpen();
      if (!senderPublicKey) throw new Error("missing_sender_key");

      const res = await fetch(prepared.signedUrl, { signal: playback.abort.signal });
      assertOpen();
      if (!res.ok) throw new Error("view_once_download_failed");
      cipherBytes = new Uint8Array(await res.arrayBuffer());
      assertOpen();
      plaintext = await decryptMediaBytes({
        cipherBytes,
        mediaNonceB64: prepared.encryptedMediaNonce,
        keyNonceB64: prepared.encryptedKeyNonce,
        encryptedKeyB64: prepared.encryptedKeyReceiver,
        senderPublicKeyB64: senderPublicKey,
        receiverSecretKeyB64: keypair.secretKeyB64,
      });
      cipherBytes.fill(0);
      assertOpen();
      if (!plaintext) throw new Error("decrypt_failed");

      const isVideo = message.type === "video" || (prepared.mimeType || "").includes("video");
      reservedFile = await reserveViewOncePlaybackFile(isVideo ? "mp4" : "jpg");
      assertOpen();
      const base64 = encodeBase64(plaintext);
      plaintext.fill(0);
      await FileSystem.writeAsStringAsync(reservedFile.uri, base64, {
        encoding: FileSystem.EncodingType?.Base64 ?? "base64",
      });
      assertOpen();
      const completed = await ChatRepository.completeViewOnceOpenAttempt(
        currentUserId,
        conversationId,
        message.id,
        localAttempt.attemptId,
      );
      assertOpen();
      if (!completed) throw new Error('view_once_attempt_completion_failed');
      markViewOnceViewedByMe(message);
      playback.publishedFile = reservedFile;
      setViewOnceMediaUri(reservedFile.uri);
    } catch (error) {
      const alreadyConsumed = isViewOnceAlreadyConsumedError(error);
      if (alreadyConsumed && canProjectClaim()) {
        if (localOpenAttempt) {
          await ChatRepository.completeViewOnceOpenAttempt(
            currentUserId,
            conversationId,
            message.id,
            localOpenAttempt.attemptId,
          ).catch(() => false);
        }
        if (canProjectClaim()) markViewOnceViewedByMe(message);
      }
      if (!isOpen()) return;
      void closeViewOnceMessage();
      const errorCode = String(
        (error as { code?: string })?.code || (error as { message?: string })?.message || "",
      ).toLowerCase();
      Alert.alert(
        "View once",
        alreadyConsumed
          ? "This media has already been viewed."
          : errorCode.includes("not_found") || errorCode.includes("unavailable")
            ? "This media is no longer available."
            : errorCode.includes('capture_protection')
              ? 'Screen protection is unavailable, so this media was not opened.'
            : errorCode.includes("access_denied")
              ? "Only the recipient can open this media."
              : "Unable to open media. Please try again.",
      );
    } finally {
      cipherBytes?.fill(0);
      plaintext?.fill(0);
      if (!playback.publishedFile) await reservedFile?.discard();
      if (isOpen()) setViewOnceDecrypting(false);
    }
  }, [
    closeViewOnceMessage,
    conversationId,
    currentUserId,
    ensureOwnKeypair,
    fetchPeerPublicKey,
    isChatProjectionCurrent,
    markViewOnceViewedByMe,
    playbackOwner,
    viewScope,
    viewOnceStatusRef,
  ]);

  const closeMessageActions = useCallback(() => {
    setMessageActionsVisible(false);
    setActionMessageId(null);
  }, []);

  const handleLongPress = useCallback((messageId: string) => {
    const target = renderedMessages.find((msg) => msg.id === messageId);
    if (!target) return;
    Keyboard.dismiss();
    setShowReactions((prev) => (prev === messageId ? null : messageId));
    Haptics.selectionAsync().catch(() => {});
  }, [renderedMessages, setShowReactions]);

  const playbackIsVisible = viewScopeRef.current === viewScope &&
    activePlayback.current?.isOwnerCurrent() && AppState.currentState === "active";
  return {
    messageActionsVisible,
    setMessageActionsVisible,
    actionMessageId,
    setActionMessageId,
    actionMessage,
    isActionPinned,
    canEditAction,
    canRetryActionMessage,
    canReportActionMessage,
    viewOnceModalMessage: playbackIsVisible ? viewOnceModalMessage : null,
    viewOnceMediaUri: playbackIsVisible ? viewOnceMediaUri : null,
    viewOnceDecrypting: Boolean(playbackIsVisible && viewOnceDecrypting),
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
  };
};
