import { useAudioPlayer } from 'expo-audio';
import { Image } from 'expo-image';
import { VideoView, useVideoPlayer } from 'expo-video';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, View, useColorScheme } from 'react-native';

import { useChatRecoveryAdmission } from '@/lib/chat/hooks/use-chat-recovery-admission';
import {
  openRecoveredChatMedia,
  readRecoveredChatMedia,
  type RecoveredMediaItem,
  type RecoveredMediaTransport,
} from '@/lib/chat/media/chat-recovered-media';
import { beginChatGenerationProbe } from '@/lib/chat/outbox/chat-outbox-dispatch';
import {
  captureChatGenerationPermission,
  getRecoveredChatGeneration,
} from '@/lib/chat/sync/chat-generation-admission';

type Props = Readonly<{ ownerUserId: string; messageId: string; messageType: string }>;
type ActiveMedia = Readonly<{
  messageId: string;
  item: RecoveredMediaItem;
  signedUrl: string;
  validUntil: number;
  isCurrent: () => boolean;
}>;

function Voice({ uri }: { uri: string }) {
  const player = useAudioPlayer({ uri }, { downloadFirst: false });
  useEffect(() => {
    player.play();
    return () => { try { player.pause(); } catch { /* Native player already released. */ } };
  }, [player]);
  return null;
}

function Video({ uri }: { uri: string }) {
  const player = useVideoPlayer({ uri, useCaching: false });
  return <VideoView style={styles.media} player={player} nativeControls />;
}

/** Renders recovered originals from freshly minted leases, with no file or URL hydration. */
export function RecoveredChatMedia({ ownerUserId, messageId, messageType }: Props) {
  const admission = useChatRecoveryAdmission(ownerUserId);
  const tint = useColorScheme() === 'dark' ? '#9CC7FF' : '#163A78';
  const pending = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<{ messageId: string; values: RecoveredMediaItem[]; isCurrent: () => boolean } | null>(null);
  const [active, setActive] = useState<ActiveMedia | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useLayoutEffect(() => {
    setItems(null);
    setActive(null);
    setUnavailable(false);
    setLoading(false);
    return () => pending.current?.abort();
  }, [admission, messageId, ownerUserId]);

  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') return;
      pending.current?.abort();
      setActive(null);
      setItems(null);
      setLoading(false);
    });
    return () => listener.remove();
  }, []);

  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setActive(current => current === active ? null : current),
      Math.max(0, active.validUntil - performance.now()));
    return () => clearTimeout(timer);
  }, [active]);

  async function request(attachment?: RecoveredMediaItem) {
    const identity = getRecoveredChatGeneration(ownerUserId);
    const dispatch = beginChatGenerationProbe(ownerUserId);
    if (!identity || !dispatch || AppState.currentState !== 'active') return;
    const allowed = captureChatGenerationPermission(ownerUserId, dispatch.sessionGeneration);
    if (!allowed) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const withinRequest = () => pending.current === controller && !controller.signal.aborted;
    const isCurrent = () => {
      const current = getRecoveredChatGeneration(ownerUserId);
      return allowed() && dispatch.isCurrent() && current !== null && current.permit === identity.permit &&
        current.generationId === identity.generationId && current.targetId === identity.targetId &&
        AppState.currentState === 'active';
    };
    const canRequest = () => withinRequest() && isCurrent();
    let brokerValidUntil = 0;
    const transport: RecoveredMediaTransport = {
      isCurrent: canRequest,
      async read(id, attachmentId) {
        const { data, error } = await dispatch.client.rpc('rpc_chat_recovered_media' as never, {
          p_generation_id: identity.generationId, p_target_id: identity.targetId, p_permit: identity.permit,
          p_message_id: id, p_attachment_id: attachmentId,
        } as never).abortSignal(controller.signal);
        if (error) throw error;
        return data;
      },
      async sign(_bucket, _path, expiresIn) {
        if (!canRequest() || !attachment) return null;
        const brokerStartedAt = performance.now();
        const { data, error } = await dispatch.client.functions.invoke('chat-attachment-consume', {
          signal: controller.signal,
          body: {
            mode: 'recovered-media',
            generationId: identity.generationId,
            targetId: identity.targetId,
            permit: identity.permit,
            messageId,
            attachmentId: attachment.id,
            maxLeaseSeconds: expiresIn,
          },
        });
        if (error) throw error;
        if (!canRequest() || !data || data.generationId !== identity.generationId || data.targetId !== identity.targetId ||
          data.messageId !== messageId || data.attachmentId !== attachment.id || typeof data.signedUrl !== 'string' ||
          typeof data.expiresInSeconds !== 'number' || !Number.isInteger(data.expiresInSeconds) ||
          data.expiresInSeconds < 1 || data.expiresInSeconds > expiresIn) return null;
        brokerValidUntil = brokerStartedAt + data.expiresInSeconds * 1000;
        return data.signedUrl;
      },
    };
    setUnavailable(false);
    setActive(null);
    setLoading(true);
    const timer = setTimeout(() => {
      if (canRequest()) {
        setLoading(false);
        setUnavailable(true);
      }
      controller.abort();
    }, 12_000);
    try {
      if (attachment) {
        const lease = await openRecoveredChatMedia(transport, identity, messageId, attachment);
        if (!canRequest()) return;
        if (lease && brokerValidUntil > performance.now()) {
          setActive({ ...lease, validUntil: Math.min(lease.validUntil, brokerValidUntil), item: attachment, messageId, isCurrent });
        } else setUnavailable(true);
      } else {
        const values = await readRecoveredChatMedia(transport, identity, messageId);
        if (!canRequest()) return;
        if (values?.length) setItems({ messageId, values, isCurrent });
        else setUnavailable(true);
      }
    } catch {
      if (pending.current === controller && isCurrent()) setUnavailable(true);
    } finally {
      clearTimeout(timer);
      if (pending.current === controller && isCurrent()) setLoading(false);
    }
  }

  if (!admission.permitted || !getRecoveredChatGeneration(ownerUserId) ||
    !['image', 'video', 'voice', 'document'].includes(messageType)) return null;
  const currentMedia = active?.messageId === messageId && active.isCurrent() && active.validUntil > performance.now() ? active : null;
  const currentItems = items?.messageId === messageId && items.isCurrent() ? items.values : null;
  const button = (label: string, action: () => void, key?: string) => (
    <Pressable key={key} accessibilityRole="button" accessibilityState={{ disabled: loading }} disabled={loading} onPress={action}>
      <Text style={{ color: tint }}>{label}</Text>
    </Pressable>
  );

  return (
    <View style={styles.group}>
      {!currentItems && button(loading ? 'Checking attachment…' : 'Check attachment', () => void request())}
      {currentItems?.map((item, i) => button(
        currentItems.length > 1 ? `Open attachment ${i + 1}` : 'Open attachment',
        () => void request(item), item.id,
      ))}
      {unavailable && <Text accessibilityLiveRegion="polite" style={{ color: tint }}>Attachment unavailable.</Text>}
      {currentMedia && button('Close attachment', () => setActive(null))}
      {currentMedia?.item.kind === 'image' && (
        <Image source={{ uri: currentMedia.signedUrl }} cachePolicy="none" contentFit="contain" style={styles.media} />
      )}
      {currentMedia?.item.kind === 'audio' && <Voice uri={currentMedia.signedUrl} />}
      {currentMedia?.item.kind === 'video' && <Video uri={currentMedia.signedUrl} />}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: 8, paddingVertical: 6 },
  media: { height: 168, width: '100%' },
});
