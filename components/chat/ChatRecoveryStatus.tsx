import { Pressable, StyleSheet, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Colors } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import type { getChatGenerationAdmission } from '@/lib/chat/sync/chat-generation-admission';

type Phase = ReturnType<typeof getChatGenerationAdmission>['phase'];

export function ChatRecoveryStatus({ phase, onBack }: { phase: Phase; onBack?: () => void }) {
  const theme = Colors[useColorScheme() ?? 'light'];
  const checking = phase === 'NORMAL' || phase === 'RECOVERED';
  const reconciling = phase === 'RECONCILING' || phase === 'LIVE_CATCHUP' || phase === 'PROMOTION_READY';
  const title = checking ? 'Checking Chat' : reconciling ? 'Checking your conversations' : 'Chat sync is paused';
  const message = checking
    ? 'Your conversations will open after Chat verifies the connection.'
    : 'Chat is checking which conversations are safe to show. Queued messages remain on this device. Sends with uncertain delivery will stay queued until their status is resolved.';

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.background }]}>
      <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={[styles.title, { color: theme.text }]}>
        {title}
      </Text>
      <Text style={[styles.message, { color: theme.text }]}>{message}</Text>
      {onBack ? (
        <Pressable accessibilityRole="button" onPress={onBack} style={styles.back}>
          <Text style={[styles.backLabel, { color: theme.text }]}>Back</Text>
        </Pressable>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: 'center', paddingHorizontal: 24 },
  title: { fontSize: 22, fontWeight: '600' },
  message: { marginTop: 8, fontSize: 16, lineHeight: 23 },
  back: { alignSelf: 'flex-start', marginTop: 12, minHeight: 48, justifyContent: 'center', paddingHorizontal: 10 },
  backLabel: { fontSize: 16, fontWeight: '600' },
});
