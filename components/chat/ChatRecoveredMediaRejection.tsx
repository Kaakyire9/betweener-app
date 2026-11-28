import React from 'react';
import { Pressable, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { Colors } from '@/constants/theme';

export default function ChatRecoveredMediaRejection({ onDismiss }: { onDismiss: () => void }) {
  const theme = useColorScheme() === 'dark' ? Colors.dark : Colors.light;
  return (
    <View style={[styles.card, { borderColor: theme.tint }]}>
      <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={[styles.copy, { color: theme.text }]}>
        {"Photo not sent. This photo doesn't meet Betweener's media guidelines."}
      </Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Dismiss photo send notice" onPress={onDismiss} hitSlop={8}>
        <Text style={{ color: theme.tint }}>Dismiss</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { alignItems: 'center', borderRadius: 12, borderWidth: 1, flexDirection: 'row', gap: 12, margin: 8, padding: 12 },
  copy: { flex: 1, fontSize: 14 },
});
