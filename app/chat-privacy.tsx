import { router } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Colors } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useAuth } from '@/lib/auth-context';
import { ChatRepository } from '@/lib/chat/local/chat-db';
import { readPreferenceSettingsRow } from '@/lib/chat/local/chat-read-preference-settings-store';
import { beginChatOutboxDispatch } from '@/lib/chat/outbox/chat-outbox-dispatch';
import { fetchReadPreferenceConfirmation } from '@/lib/chat/read-state/fetch-read-preference-confirmation';
import { fetchReadPreferenceSnapshot } from '@/lib/chat/read-state/fetch-read-preference-snapshot';
import { CHAT_PUBLIC_READ_REPLAY_ENABLED } from '@/lib/chat/read-state/public-read-replay';
import { loadReadPreferenceSettings, type PreferenceSettingsView } from '@/lib/chat/read-state/read-preference-settings';
import { setReadPreference } from '@/lib/chat/read-state/set-read-preference';

const deps = {
  generation: (owner: string) => ChatRepository.getMutationGenerationState(owner),
  read: readPreferenceSettingsRow,
  refresh: (dispatch: NonNullable<ReturnType<typeof beginChatOutboxDispatch>>, generation: Parameters<typeof fetchReadPreferenceSnapshot>[1]) =>
    fetchReadPreferenceSnapshot(dispatch, generation, ChatRepository),
  confirm: (dispatch: NonNullable<ReturnType<typeof beginChatOutboxDispatch>>, generation: Parameters<typeof fetchReadPreferenceConfirmation>[1]) =>
    fetchReadPreferenceConfirmation(dispatch, generation, ChatRepository),
};

export default function ChatPrivacyScreen() {
  const { user, isAuthenticated, canPerformAuthenticatedWrites } = useAuth();
  const theme = Colors[useColorScheme() === 'dark' ? 'dark' : 'light'];
  const [view, setView] = useState<PreferenceSettingsView>({ kind: 'unavailable' });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const epoch = useRef(0);
  const owner = isAuthenticated && canPerformAuthenticatedWrites ? user?.id ?? null : null;

  const reload = useCallback(async () => {
    const request = ++epoch.current;
    const dispatch = owner ? beginChatOutboxDispatch(owner) : null;
    if (!dispatch) { setView({ kind: 'unavailable' }); return; }
    setBusy(true);
    const next = await loadReadPreferenceSettings(dispatch, deps);
    if (epoch.current === request && dispatch.isCurrent()) { setView(next); setBusy(false); }
  }, [owner]);

  useEffect(() => {
    if (CHAT_PUBLIC_READ_REPLAY_ENABLED) void reload();
    return () => { epoch.current++; };
  }, [reload]);

  const change = async (enabled: boolean) => {
    if (!CHAT_PUBLIC_READ_REPLAY_ENABLED || busy || !owner || view.kind !== 'ready' || !view.row) return;
    const dispatch = beginChatOutboxDispatch(owner);
    if (!dispatch) { setNotice('Unable to change this setting right now.'); return; }
    const request = ++epoch.current;
    const generation = view.generation;
    // Only a freshly displayed server snapshot can authorize an opt-in.
    const revision = enabled ? view.confirmation?.revision ?? null : null;
    setBusy(true); setNotice('');
    const outcome = await setReadPreference(dispatch, generation, enabled, ChatRepository, 10_000, revision, view.row.localChangeEpoch);
    if (epoch.current !== request || !dispatch.isCurrent()) return;
    if (outcome === 'updated') setNotice(enabled ? 'Your preference was updated.' : 'Read receipts are turned off.');
    else if (outcome === 'pending') setNotice(enabled
      ? 'Your request is waiting to sync. Check the current setting before confirming again.'
      : 'Your request is waiting to sync. It has not yet been confirmed on your other devices.');
    else if (outcome === 'blocked') setNotice('Check the current setting, then confirm your choice again.');
    else setNotice('The setting could not be saved. Please try again.');
    setBusy(false);
    await reload();
  };

  const confirmed = view.kind === 'ready' ? view.confirmation : null;
  return (
    <SafeAreaView style={[styles.page, { backgroundColor: theme.background }]}>
      <ScrollView contentContainerStyle={styles.content}>
        <Pressable accessibilityRole="button" onPress={() => router.back()} style={styles.button}>
          <Text style={{ color: theme.tint }}>Back</Text>
        </Pressable>
        <Text style={[styles.title, { color: theme.text }]}>Chat privacy</Text>
        <Text style={[styles.heading, { color: theme.text }]}>Read receipts</Text>
        {!CHAT_PUBLIC_READ_REPLAY_ENABLED ? (
          <Text style={{ color: theme.textMuted }}>Read receipts are temporarily unavailable in this version. Your private unread status still works independently.</Text>
        ) : (
          <>
            <Text style={{ color: theme.textMuted }}>Choose whether others can see when you read their messages. Your unread messages are tracked privately.</Text>
            {busy ? <ActivityIndicator accessibilityLabel="Checking read receipt setting" /> : null}
            {view.kind !== 'ready' ? (
              <Text style={{ color: theme.textMuted }}>The current setting is unavailable. Connect and try again.</Text>
            ) : (
              <>
                <Text style={{ color: theme.text }}>
                  {view.row?.pending ? (view.row.desired ? 'Turning on requires confirmation.' : 'Turning off is waiting to sync.') :
                    confirmed ? `Current server setting: ${confirmed.enabled ? 'on' : 'off'}.` : 'Current server setting is unavailable.'}
                </Text>
                <Pressable accessibilityRole="button" disabled={busy || !view.row} onPress={() => void change(false)} style={styles.button}>
                  <Text style={{ color: theme.tint }}>Turn off</Text>
                </Pressable>
                <Pressable accessibilityRole="button" disabled={busy || !view.row} onPress={() => void change(true)} style={styles.button}>
                  <Text style={{ color: theme.tint }}>{confirmed ? 'Confirm turn on' : 'Request turn on'}</Text>
                </Pressable>
              </>
            )}
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => void reload()} style={styles.button}>
              <Text style={{ color: theme.tint }}>Check current setting</Text>
            </Pressable>
            {notice ? <Text accessibilityLiveRegion="polite" style={{ color: theme.text }}>{notice}</Text> : null}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 }, content: { padding: 24, gap: 18 },
  title: { fontSize: 28, fontWeight: '700' }, heading: { fontSize: 20, fontWeight: '600' },
  button: { paddingVertical: 12 },
});
