import { normalizeChatComposerDraft } from '@/lib/chat/drafts/chat-composer-draft';
import type { ChatComposerDraftRow } from '@/lib/chat/local/chat-schema';
import { getChatDb, runSerializedChatDbOperation } from '@/lib/storage/sqlite';

type Listener = () => void;

const listeners = new Map<string, Set<Listener>>();

const notify = (ownerUserId: string) => {
  listeners.get(ownerUserId)?.forEach((listener) => {
    try {
      listener();
    } catch {
      // A local observer must never break a durable write.
    }
  });
};

export const ChatComposerDraftRepository = {
  observe(ownerUserId: string, listener: Listener) {
    const scoped = listeners.get(ownerUserId) ?? new Set<Listener>();
    scoped.add(listener);
    listeners.set(ownerUserId, scoped);
    return () => {
      const current = listeners.get(ownerUserId);
      current?.delete(listener);
      if (current?.size === 0) listeners.delete(ownerUserId);
    };
  },

  async get(ownerUserId: string, threadId: string): Promise<ChatComposerDraftRow | null> {
    const db = await getChatDb();
    return runSerializedChatDbOperation(
      () => db.getFirstAsync<ChatComposerDraftRow>(
        `select owner_user_id, thread_id, text, updated_at
         from chat_composer_drafts
         where owner_user_id = ? and thread_id = ? limit 1`,
        ownerUserId,
        threadId,
      ),
      { priority: 'user-blocking', label: 'read-chat-composer-draft' },
    );
  },

  async getAll(ownerUserId: string): Promise<ChatComposerDraftRow[]> {
    const db = await getChatDb();
    return runSerializedChatDbOperation(
      () => db.getAllAsync<ChatComposerDraftRow>(
        `select owner_user_id, thread_id, text, updated_at
         from chat_composer_drafts where owner_user_id = ?`,
        ownerUserId,
      ),
      { label: 'read-chat-composer-drafts' },
    );
  },

  async save(ownerUserId: string, threadId: string, value: string): Promise<void> {
    const text = normalizeChatComposerDraft(value);
    const db = await getChatDb();
    await runSerializedChatDbOperation(async () => {
      if (!text.trim()) {
        await db.runAsync(
          'delete from chat_composer_drafts where owner_user_id = ? and thread_id = ?',
          ownerUserId,
          threadId,
        );
      } else {
        await db.runAsync(
          `insert into chat_composer_drafts (owner_user_id, thread_id, text, updated_at)
           values (?, ?, ?, ?)
           on conflict(owner_user_id, thread_id) do update set
             text = excluded.text,
             updated_at = excluded.updated_at`,
          ownerUserId,
          threadId,
          text,
          new Date().toISOString(),
        );
      }
    }, { priority: 'user-blocking', label: 'save-chat-composer-draft' });
    notify(ownerUserId);
  },

  async clear(ownerUserId: string, threadId: string, expectedText?: string): Promise<void> {
    const db = await getChatDb();
    await runSerializedChatDbOperation(
      () => expectedText === undefined
        ? db.runAsync(
            'delete from chat_composer_drafts where owner_user_id = ? and thread_id = ?',
            ownerUserId,
            threadId,
          )
        : db.runAsync(
            `delete from chat_composer_drafts
             where owner_user_id = ? and thread_id = ? and text = ?`,
            ownerUserId,
            threadId,
            normalizeChatComposerDraft(expectedText),
          ),
      { priority: 'user-blocking', label: 'clear-chat-composer-draft' },
    );
    notify(ownerUserId);
  },
};
