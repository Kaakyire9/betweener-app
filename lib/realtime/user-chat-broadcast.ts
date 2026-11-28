import { supabase } from '@/lib/supabase';

export type UserChatBroadcastChange = {
  eventType: 'INSERT' | 'UPDATE' | 'DELETE';
  table: 'messages' | 'system_messages';
  new: Record<string, unknown> | null;
  old: Record<string, unknown> | null;
};

type Listener = (change: UserChatBroadcastChange) => void;
type StatusListener = (status: string) => void;
type JournalHint = { callId: string; version: number; deleted?: boolean };
type Entry = {
  channel: ReturnType<typeof supabase.channel> | null;
  listeners: Set<Listener>;
  statusListeners: Set<StatusListener>;
  journalListeners: Set<(hint?: JournalHint) => void>;
  status: string | null;
  startPromise: Promise<void> | null;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  retryAttempt: number;
};

const entries = new Map<string, Entry>();
const INITIAL_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;

const normalizeChange = (
  eventType: UserChatBroadcastChange['eventType'],
  envelope: any,
): UserChatBroadcastChange | null => {
  const payload = envelope?.payload ?? envelope;
  const table = payload?.table;
  if (table !== 'messages' && table !== 'system_messages') return null;
  // realtime.broadcast_changes publishes rows as record/old_record. Keep
  // accepting new/old for older broadcasts and existing in-app producers.
  const newRow = payload?.record ?? payload?.new;
  const oldRow = payload?.old_record ?? payload?.old;
  return {
    eventType,
    table,
    new: newRow && typeof newRow === 'object' && !Array.isArray(newRow) ? newRow : null,
    old: oldRow && typeof oldRow === 'object' && !Array.isArray(oldRow) ? oldRow : null,
  };
};

const start = (userId: string, entry: Entry) => {
  if (entry.channel || entry.startPromise || entry.retryTimer) return;
  entry.startPromise = (async () => {
    await supabase.realtime.setAuth();
    if (entries.get(userId) !== entry || entry.listeners.size === 0) return;

    const notify = (eventType: UserChatBroadcastChange['eventType'], envelope: any) => {
      const change = normalizeChange(eventType, envelope);
      if (!change) return;
      entry.listeners.forEach((listener) => listener(change));
    };
    const channel = supabase
      .channel(`user:${userId}:chat`, { config: { private: true } })
      .on('broadcast', { event: 'INSERT' }, (payload) => notify('INSERT', payload))
      .on('broadcast', { event: 'UPDATE' }, (payload) => notify('UPDATE', payload))
      .on('broadcast', { event: 'DELETE' }, (payload) => notify('DELETE', payload))
      .on('broadcast', { event: 'CONNECT_JOURNAL' }, envelope => {
        const hint = envelope?.payload;
        if (typeof hint?.call_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(hint.call_id)
          || !Number.isSafeInteger(hint.version) || hint.version < 1) return;
        entry.journalListeners.forEach(listener => listener({ callId: hint.call_id, version: hint.version, deleted: hint.deleted === true }));
      });
    entry.channel = channel;
    channel.subscribe((status) => {
      entry.status = status;
      if (status === 'SUBSCRIBED') entry.retryAttempt = 0;
      entry.statusListeners.forEach((listener) => listener(status));
    });
  })().catch(() => {
    if (entries.get(userId) !== entry) return;
    const channel = entry.channel;
    entry.channel = null;
    if (channel) void supabase.removeChannel(channel);
    entry.status = 'CHANNEL_ERROR';
    entry.statusListeners.forEach((listener) => listener('CHANNEL_ERROR'));
    if (entry.listeners.size && !entry.retryTimer) {
      const delay = Math.min(MAX_RETRY_MS, INITIAL_RETRY_MS * 2 ** entry.retryAttempt);
      entry.retryAttempt = Math.min(entry.retryAttempt + 1, 5);
      entry.retryTimer = setTimeout(() => {
        entry.retryTimer = null;
        if (entries.get(userId) === entry && entry.listeners.size) start(userId, entry);
      }, delay);
    }
  }).finally(() => {
    entry.startPromise = null;
  });
};

export const subscribeUserChatBroadcast = (
  userId: string,
  listener: Listener,
  statusListener?: StatusListener,
) => {
  let entry = entries.get(userId);
  if (!entry) {
    entry = {
      channel: null,
      listeners: new Set(),
      statusListeners: new Set(),
      journalListeners: new Set(),
      status: null,
      startPromise: null,
      cleanupTimer: null,
      retryTimer: null,
      retryAttempt: 0,
    };
    entries.set(userId, entry);
  }
  if (entry.cleanupTimer) clearTimeout(entry.cleanupTimer);
  entry.cleanupTimer = null;
  entry.listeners.add(listener);
  if (statusListener) {
    entry.statusListeners.add(statusListener);
    if (entry.status) statusListener(entry.status);
  }
  start(userId, entry);

  return () => {
    const current = entries.get(userId);
    if (current !== entry) return;
    entry.listeners.delete(listener);
    if (statusListener) entry.statusListeners.delete(statusListener);
    if (entry.listeners.size > 0 || entry.cleanupTimer) return;
    if (entry.retryTimer) clearTimeout(entry.retryTimer);
    entry.retryTimer = null;
    entry.cleanupTimer = setTimeout(() => {
      entry!.cleanupTimer = null;
      if (entry!.listeners.size > 0 || entries.get(userId) !== entry) return;
      entries.delete(userId);
      const channel = entry!.channel;
      entry!.channel = null;
      entry!.status = null;
      if (channel) void supabase.removeChannel(channel);
    }, 1_000);
  };
};

/** Reuses the private owner chat subscription. Hints are never authoritative records. */
export function subscribeUserConnectJournal(userId: string, listener: (hint?: JournalHint) => void) {
  const release = subscribeUserChatBroadcast(userId, () => {}, status => { if (status === 'SUBSCRIBED') listener(); });
  const entry = entries.get(userId)!; entry.journalListeners.add(listener);
  return () => { entry.journalListeners.delete(listener); release(); };
}
