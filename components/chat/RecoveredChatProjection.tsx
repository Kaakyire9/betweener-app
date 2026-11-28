import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { RecoveredChatMedia } from '@/components/chat/RecoveredChatMedia';
import { Colors } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useChatRecoveryAdmission } from '@/lib/chat/hooks/use-chat-recovery-admission';
import { ChatRepository } from '@/lib/chat/local/chat-db';
import type { ChatHistoryCursor } from '@/lib/chat/local/chat-schema';
import { getChatGenerationAdmission } from '@/lib/chat/sync/chat-generation-admission';

type RecoveredConversation = Awaited<ReturnType<typeof ChatRepository.getRecoveredConversation>>;
type RecoveredMessages = Awaited<ReturnType<typeof ChatRepository.getRecoveredMessages>>;
type Admission = ReturnType<typeof useChatRecoveryAdmission>;
const PAGE_SIZE = 50;
const MEDIA_TYPES = new Set(['image', 'video', 'voice', 'audio', 'document', 'file']);

export function RecoveredChatList({ ownerUserId }: { ownerUserId: string }) {
  const theme = Colors[useColorScheme() ?? 'light'];
  const admission = useChatRecoveryAdmission(ownerUserId);
  const [snapshot, setSnapshot] = useState<{
    admission: Admission;
    conversations: Awaited<ReturnType<typeof ChatRepository.getRecoveredConversations>>;
    held: number;
  } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (admission.phase !== 'RECOVERED' || !admission.permitted) return;
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      const isCurrent = () => request === revision && getChatGenerationAdmission(ownerUserId) === admission;
      void Promise.all([
        ChatRepository.getRecoveredConversations(ownerUserId),
        ChatRepository.getRecoveredPendingCount(ownerUserId),
      ]).then(([conversations, held]) => {
        if (!isCurrent()) return;
        setSnapshot({ admission, conversations, held });
        setFailed(false);
      }).catch(() => {
        if (!isCurrent()) return;
        setSnapshot(null);
        setFailed(true);
      });
    };
    const unsubscribe = ChatRepository.observeThreads(ownerUserId, refresh);
    refresh();
    return () => { revision++; unsubscribe(); };
  }, [admission, ownerUserId]);

  if (admission.phase !== 'RECOVERED' || !admission.permitted) return null;
  const visible = snapshot?.admission === admission ? snapshot : null;
  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: theme.background }]}>
      <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>Chat</Text>
      {!!visible?.held && <Text style={[styles.notice, { color: theme.text }]}>Earlier sends are held on this device. They won’t resend automatically.</Text>}
      <FlatList
        data={visible?.conversations ?? []}
        keyExtractor={(item) => item.peerId}
        ListEmptyComponent={<Text style={[styles.notice, { color: theme.text }]}>{failed ? 'Chat could not load from this device.' : visible ? 'No conversations.' : 'Loading conversations…'}</Text>}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            style={styles.item}
            onPress={() => {
              if (getChatGenerationAdmission(ownerUserId) !== admission) return;
              router.push({ pathname: '/chat/[id]', params: { id: item.peerId, peerUserId: item.peerId } });
            }}
          >
            <Text style={[styles.label, { color: theme.text }]}>{item.peerName ?? 'Conversation'}</Text>
            {item.unreadCount > 0 && <Text style={{ color: theme.text }}>{item.unreadCount} unread</Text>}
          </Pressable>
        )}
      />
    </SafeAreaView>
  );
}

export function RecoveredChatThread({ ownerUserId, peerId, hasEarlierDraft }: {
  ownerUserId: string;
  peerId: string;
  hasEarlierDraft?: boolean;
}) {
  const theme = Colors[useColorScheme() ?? 'light'];
  const admission = useChatRecoveryAdmission(ownerUserId);
  const [snapshot, setProjection] = useState<{
    admission: Admission; peerId: string; conversation: RecoveredConversation; rows: RecoveredMessages;
    held: number; hasEarlier: boolean;
  } | null>(null);
  const [pageCount, setPageCount] = useState(1);
  const [failed, setFailed] = useState(false);
  const projection = snapshot?.admission === admission && snapshot.peerId === peerId ? snapshot : null;

  useEffect(() => {
    if (admission.phase !== 'RECOVERED' || !admission.permitted) return;
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      const isCurrent = () => request === revision && getChatGenerationAdmission(ownerUserId) === admission;
      void (async () => {
        const conversation = await ChatRepository.getRecoveredConversation(ownerUserId, peerId);
        if (!isCurrent()) return;
        const held = conversation ? await ChatRepository.getRecoveredPendingCount(ownerUserId, peerId) : 0;
        let rows: RecoveredMessages = [];
        let before: ChatHistoryCursor | null = null;
        let hasEarlier = false;
        for (let index = 0; conversation && index < pageCount && isCurrent(); index++) {
          const page = await ChatRepository.getRecoveredMessages(ownerUserId, peerId, { limit: PAGE_SIZE, before });
          const oldest = page[0];
          rows = [...page, ...rows];
          hasEarlier = page.length === PAGE_SIZE;
          if (!oldest || !hasEarlier) break;
          before = { id: oldest.id, createdAt: oldest.server_created_at ?? oldest.created_at };
        }
        if (!isCurrent()) return;
        setProjection({ admission, peerId, conversation, rows, held, hasEarlier });
        setFailed(false);
      })().catch(() => {
        if (!isCurrent()) return;
        setProjection(null);
        setFailed(true);
      });
    };
    const unsubscribeMessages = ChatRepository.observeMessages(ownerUserId, peerId, refresh);
    const unsubscribeThreads = ChatRepository.observeThreads(ownerUserId, refresh);
    refresh();
    return () => { revision++; unsubscribeMessages(); unsubscribeThreads(); };
  }, [admission, ownerUserId, pageCount, peerId]);

  if (admission.phase !== 'RECOVERED' || !admission.permitted) return null;
  const rows = projection?.rows ?? [];
  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: theme.background }]}>
      <Pressable accessibilityRole="button" onPress={() => router.back()} style={styles.item}>
        <Text style={{ color: theme.text }}>Back</Text>
      </Pressable>
      <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>{projection?.conversation?.peerName ?? 'Chat'}</Text>
      {!!projection?.held && <Text style={[styles.notice, { color: theme.text }]}>Earlier sends are held on this device. They won’t resend automatically.</Text>}
      {hasEarlierDraft && <Text style={[styles.notice, { color: theme.text }]}>An earlier draft is held separately.</Text>}
      {projection?.hasEarlier && (
        <Pressable accessibilityRole="button" onPress={() => setPageCount((current) => current + 1)} style={styles.item}>
          <Text style={{ color: theme.text }}>Load earlier messages</Text>
        </Pressable>
      )}
      <FlatList
        data={rows}
        keyExtractor={(item) => item.id}
        ListEmptyComponent={<Text style={[styles.notice, { color: theme.text }]}>{failed ? 'Chat could not load from this device.' : !projection ? 'Loading messages…' : projection.conversation ? 'No messages.' : 'This conversation is unavailable.'}</Text>}
        renderItem={({ item }) => (
          <View style={styles.item}>
            <Text style={{ color: theme.text }}>{item.status === 'deleted' ? 'Message deleted' : item.body || (item.is_view_once ? 'View-once attachment unavailable' : 'Attachment')}</Text>
            {item.status !== 'deleted' && !item.is_view_once && MEDIA_TYPES.has(item.message_type) && (
              <RecoveredChatMedia ownerUserId={ownerUserId} messageId={item.id} messageType={item.message_type} />
            )}
            {item.sender_user_id === ownerUserId && item.status !== 'deleted' && (
              <Text style={{ color: theme.text }}>{item.recipient_read_at ? 'Read' : item.recipient_delivered_at ? 'Delivered' : 'Sent'}</Text>
            )}
          </View>
        )}
      />
      {projection?.conversation && (
        <Text style={[styles.notice, { color: theme.text }]}>Sending is paused while Chat recovery is being verified.</Text>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  title: { paddingHorizontal: 20, paddingVertical: 12, fontSize: 22, fontWeight: '600' },
  notice: { paddingHorizontal: 20, paddingVertical: 10 },
  item: { minHeight: 44, paddingHorizontal: 20, paddingVertical: 10, justifyContent: 'center' },
  label: { fontSize: 16, fontWeight: '600' },
});
