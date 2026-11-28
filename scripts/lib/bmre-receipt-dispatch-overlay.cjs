// Diagnostic source transform. Never use as a release outbox implementation.
const FILES = Object.freeze({
  screen: 'components/chat/ChatScreen.tsx',
  drafts: 'lib/chat/outbox/chat-outbox-drafts.ts',
  outbox: 'lib/chat/outbox/chat-outbox-service.ts',
  repository: 'lib/chat/local/chat-repository.ts',
});

function replaceOnce(source, before, after) {
  const at = source.indexOf(before);
  if (at < 0 || source.indexOf(before, at + before.length) >= 0) throw new Error('Dispatch overlay anchor missing or duplicated');
  return source.slice(0, at) + after + source.slice(at + before.length);
}

function makeDispatchOverlay(original) {
  const result = {};
  result[FILES.repository] = replaceOnce(original[FILES.repository],
    'options?: { legacyEnvelope?: true },\n  ): Promise<void> {',
    'options?: { legacyEnvelope?: true; requireNew?: true },\n  ): Promise<void> {');
  result[FILES.repository] = replaceOnce(result[FILES.repository],
    '      return existing.length > 0;\n    };\n    const messageParams',
    "      if (options?.requireNew && existing.length) throw new Error('diagnostic_identity_already_exists');\n      return existing.length > 0;\n    };\n    const messageParams");
  // The singleton is written in the same transaction as the fresh outbox row.
  // It intentionally has no automatic expiry: after a crash or ambiguous result,
  // a new runtime must not gain another attempt in this diagnostic database.
  result[FILES.repository] = replaceOnce(result[FILES.repository],
    '    const messageParams = toMessageParams(message);\n    const outboxParams =',
    `    const diagnosticReservationTable = \`create table if not exists bmre_diagnostic_attempt (
      singleton integer primary key check (singleton = 1), owner_user_id text not null, local_message_id text not null
    )\`;
    const diagnosticReservationInsert = \`insert into bmre_diagnostic_attempt (singleton, owner_user_id, local_message_id) values (1, ?, ?)\`;
    const messageParams = toMessageParams(message);
    const outboxParams =`);
  result[FILES.repository] = replaceOnce(result[FILES.repository],
    '        txn.runSync(messageQuery, ...messageParams);\n        txn.runSync(outboxQuery, ...outboxParams);',
    '        if (options?.requireNew) {\n          txn.runSync(diagnosticReservationTable);\n          txn.runSync(diagnosticReservationInsert, ownerUserId, item.local_message_id);\n        }\n        txn.runSync(messageQuery, ...messageParams);\n        txn.runSync(outboxQuery, ...outboxParams);');
  result[FILES.repository] = replaceOnce(result[FILES.repository],
    '        await txn.runAsync(messageQuery, ...messageParams);\n        await txn.runAsync(outboxQuery, ...outboxParams);',
    '        if (options?.requireNew) {\n          await txn.runAsync(diagnosticReservationTable);\n          await txn.runAsync(diagnosticReservationInsert, ownerUserId, item.local_message_id);\n        }\n        await txn.runAsync(messageQuery, ...messageParams);\n        await txn.runAsync(outboxQuery, ...outboxParams);');
  result[FILES.repository] = replaceOnce(result[FILES.repository],
    '  async markOutboxItemAttempting(\n    item: ChatPendingOutboxRow,\n    assertActive?: () => void,\n  ): Promise<boolean> {',
    '  async markOutboxItemAttempting(\n    item: ChatPendingOutboxRow,\n    assertActive?: () => void,\n    diagnosticNoOtherWork = false,\n  ): Promise<boolean> {');
  result[FILES.repository] = replaceOnce(result[FILES.repository],
    "             and status = ? and attempt_count = ? and updated_at = ? and payload_json = ?`}\n    `;\n    const outboxParams = guarded",
    "             and status = ? and attempt_count = ? and updated_at = ? and payload_json = ?`}\n" +
    "        ${diagnosticNoOtherWork ? `and not exists (select 1 from chat_pending_outbox other where\n" +
    "          other.owner_user_id = ? and other.local_message_id <> ? and other.status in ('queued', 'sending', 'failed'))` : ''}\n" +
    "    `;\n    const outboxParams = guarded");
  result[FILES.repository] = replaceOnce(result[FILES.repository],
    "        updatedAt, ownerUserId, item.id, item.status, item.attempt_count, item.updated_at, item.payload_json,\n      ] as const;\n    const updateMessageQuery = `",
    "        updatedAt, ownerUserId, item.id, item.status, item.attempt_count, item.updated_at, item.payload_json,\n      ] as const;\n" +
    "    const diagnosticOutboxParams = diagnosticNoOtherWork ? [...outboxParams, ownerUserId, localMessageId] : outboxParams;\n    const updateMessageQuery = `");
  result[FILES.repository] = replaceOnce(result[FILES.repository],
    "if (txn.runSync(updateOutboxQuery, ...outboxParams).changes === 0) return false;",
    "if (txn.runSync(updateOutboxQuery, ...diagnosticOutboxParams).changes === 0) return false;");
  result[FILES.repository] = replaceOnce(result[FILES.repository],
    "const result = await txn.runAsync(updateOutboxQuery, ...outboxParams);\n        if (result.changes === 0) return false;",
    "const result = await txn.runAsync(updateOutboxQuery, ...diagnosticOutboxParams);\n        if (result.changes === 0) return false;");
  result[FILES.repository] = replaceOnce(result[FILES.repository],
    '  async getPendingOutboxItems(\n',
    `  // Refuse the experiment if any unrelated local outbox item remains unresolved.
  async hasOtherDiagnosticOutboxWork(ownerUserId: string, localMessageId: string): Promise<boolean> {
    const db = await getChatDb();
    const query = \`select 1 as present from chat_pending_outbox
      where owner_user_id = ? and local_message_id <> ?
        and status in ('queued', 'sending', 'failed') limit 1\`;
    const row = await runBoundedSerializedRead(
      () => db.getFirstSync<{ present: number }>(query, ownerUserId, localMessageId),
      () => db.getFirstAsync<{ present: number }>(query, ownerUserId, localMessageId),
      { priority: 'user-blocking', label: 'diagnostic-other-outbox-work' },
    );
    return Boolean(row);
  },

  async getPendingOutboxItems(
`);
  result[FILES.drafts] = replaceOnce(original[FILES.drafts],
    '    buildTextOutboxRow({ ownerUserId, threadId, message: queuedMessage }),\n  );',
    '    buildTextOutboxRow({ ownerUserId, threadId, message: queuedMessage }),\n    { requireNew: true },\n  );');
  result[FILES.screen] = replaceOnce(original[FILES.screen],
    '        committed = await enqueueLocalTextMessage({\n          ownerUserId: user.id,\n          threadId: activePeerMessageUserId,\n          message,\n        });',
    `        committed = await ChatOutboxService.enqueueDiagnosticFreshText({
          ownerUserId: user.id,
          threadId: activePeerMessageUserId,
          message,
        }, () => !retryMessageId && isCurrentSendThread());`);
  result[FILES.screen] = replaceOnce(result[FILES.screen], '  enqueueLocalTextMessage,\n', '');
  const anchor = 'export const ChatOutboxService = {';
  const prefix = `// Ephemeral, one-attempt-only permission. Never persisted or shared with another session.
let diagnosticText: { owner: string; peer: string; id: string; dispatch: ChatOutboxDispatch } | null = null;
let diagnosticAttemptUsed = false;
// Hard release gate: the cross-process writer boundary is not qualified.
const diagnosticDispatchQualified: boolean = false;
const diagnosticTextEnabled = () => diagnosticDispatchQualified && typeof __DEV__ !== 'undefined' && __DEV__ === true &&
  hasStagingChatMaintenance() && process.env.EXPO_PUBLIC_STAGING_RECEIPT_DIAGNOSTIC === 'true' &&
  process.env.EXPO_PUBLIC_STAGING_RECEIPT_ONE_TEXT_ONLY === 'true';

`;
  result[FILES.outbox] = replaceOnce(original[FILES.outbox],
    "import { beginChatOutboxDispatch, type ChatOutboxDispatch } from '@/lib/chat/outbox/chat-outbox-dispatch';",
    "import { beginChatOutboxDispatch, type ChatOutboxDispatch } from '@/lib/chat/outbox/chat-outbox-dispatch';\n" +
    "import { enqueueLocalTextMessage } from '@/lib/chat/outbox/chat-outbox-drafts';\n" +
    "import type { MessageType } from '@/components/chat/types';");
  result[FILES.outbox] = replaceOnce(result[FILES.outbox], anchor, prefix + anchor + `
  async enqueueDiagnosticFreshText(input: { ownerUserId: string; threadId: string; message: MessageType }, scopeCurrent: () => boolean) {
    const dispatch = beginChatOutboxDispatch(input.ownerUserId);
    const eligible = diagnosticTextEnabled() && !diagnosticAttemptUsed && dispatch?.ownerUserId === input.ownerUserId &&
      !dispatch.recovered && dispatch.isCurrent() && scopeCurrent() && input.message.type === 'text' &&
      !input.message.providerMedia && !input.message.storagePath && Boolean(input.message.text.trim());
    // Do not accept a caller-provided identity as a diagnostic capability.
    const freshId = eligible ? createChatClientMessageId('text') : null;
    // A closed gate or invalid scope must not create an undeliverable local row
    // or consume the durable singleton reservation in the isolated database.
    if (!freshId) throw new Error('diagnostic_enqueue_not_eligible');
    const draft = { ...input, message: { ...input.message, id: freshId, clientMessageId: freshId } };
    // The permission is created here only after the repository has atomically inserted
    // a fresh identity. There is no public method that arms an existing outbox row.
    const committed = await enqueueLocalTextMessage(draft);
    const id = committed.clientMessageId ?? committed.id;
    if (eligible && id === freshId && diagnosticTextEnabled() && !diagnosticAttemptUsed && dispatch?.ownerUserId === input.ownerUserId &&
        !dispatch.recovered && dispatch.isCurrent() && scopeCurrent() && id &&
        committed.type === 'text' && !committed.providerMedia && !committed.storagePath && committed.text.trim()) {
      diagnosticAttemptUsed = true;
      diagnosticText = { owner: input.ownerUserId, peer: input.threadId, id, dispatch };
    }
    return committed;
  },`);
  result[FILES.outbox] = replaceOnce(result[FILES.outbox],
    'if (!await ChatRepository.markOutboxItemAttempting(item, dispatch.assertActive)) return pending;',
    'if (!await ChatRepository.markOutboxItemAttempting(item, dispatch.assertActive, true)) return pending;');
  const start = result[FILES.outbox].indexOf('  async flushPending(ownerUserId: string, options?: { limit?: number }): Promise<FlushResult> {');
  const end = result[FILES.outbox].indexOf('\n  },\n};', start);
  if (start < 0 || end < 0 || result[FILES.outbox].indexOf('\n  },\n};', end + 1) >= 0) throw new Error('Diagnostic flush anchor mismatch');
  const replacement = `  async flushPending(ownerUserId: string, _options?: { limit?: number }): Promise<FlushResult> {
    const empty: FlushResult = { attemptedCount: 0, sentCount: 0, failedCount: 0, touchedThreadIds: [] };
    return outboxFlushGate.run(ownerUserId, async () => {
      const candidate = diagnosticText;
      if (!candidate || candidate.owner !== ownerUserId || !diagnosticTextEnabled()) return empty;
      diagnosticText = null; // Consume before any await: no automatic retries or old queue scan.
      const { dispatch } = candidate;
      if (!dispatch.isCurrent() || !await isOutboxNetworkAvailable() || !dispatch.isCurrent()) return empty;
      const item = await ChatRepository.getOutboxItem(ownerUserId, candidate.id);
      if (!dispatch.isCurrent() || !item || item.owner_user_id !== ownerUserId ||
          item.thread_id !== candidate.peer || item.local_message_id !== candidate.id ||
          item.id !== candidate.id || item.status !== 'queued' || item.attempt_count !== 0 ||
          item.error_code !== null || item.recovery_quarantined) return empty;
      const payload = parseTextPayload(item);
      if (!payload || payload.kind !== 'chat_text_send' || payload.messageType !== 'text' ||
          payload.senderId !== ownerUserId || payload.receiverId !== candidate.peer ||
          payload.clientMessageId !== candidate.id || payload.guardedDeliveryState !== 'never_claimed' ||
          payload.providerMedia || payload.storagePath || !payload.text.trim()) return empty;
      if (await ChatRepository.hasOtherDiagnosticOutboxWork(ownerUserId, candidate.id) || !dispatch.isCurrent()) return empty;
      // Only the original RPC's missing-function response is waived. A real hold stays held.
      if (await isStagingChatWriteHeld(dispatch, { allowMissingForText: true }) || !dispatch.isCurrent()) return empty;
      try {
        const result = await sendTextOutboxItem(dispatch, item);
        return { attemptedCount: 1, sentCount: result.sent ? 1 : 0, failedCount: result.sent ? 0 : 1,
          touchedThreadIds: dispatch.isCurrent() ? [candidate.peer] : [] };
      } catch {
        // The durable same-ID item stays in its existing state; do not resend.
        return empty;
      }
    });
  `;
  result[FILES.outbox] = result[FILES.outbox].slice(0, start) + replacement + result[FILES.outbox].slice(end);
  return result;
}

module.exports = { FILES, makeDispatchOverlay };
