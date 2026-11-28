const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const { DatabaseSync } = require('node:sqlite');
const ts = require('typescript');

const sourcePath = 'lib/chat/local/chat-repository.ts';
const sourceText = readFileSync(sourcePath, 'utf8');
const source = ts.createSourceFile(sourcePath, sourceText, ts.ScriptTarget.Latest, true);
const members = new Set([
  'cancelGuardedOutboxItem', 'requeueGuardedOutboxItem', 'markOutboxItemAttempting', 'markOutboxItemStatus',
]);
const variables = new Set([
  'guardedOutboxPayload', 'GUARDED_OUTBOX_SNAPSHOT_SCOPE', 'guardedOutboxSnapshotParams',
  'matchesGuardedOutboxIdentity', 'OUTBOX_LOCAL_MESSAGE_SCOPE', 'OUTBOX_SNAPSHOT_SCOPE', 'outboxSnapshotParams',
]);
const repository = source.statements.flatMap((statement) => statement.declarationList?.declarations ?? [])
  .find((declaration) => declaration.name.getText(source) === 'ChatRepository');
const declarations = source.statements.flatMap((statement) => statement.declarationList?.declarations ?? [])
  .filter((declaration) => variables.has(declaration.name.getText(source)))
  .map((declaration) => `const ${declaration.getText(source)};`);
assert.equal(declarations.length, variables.size);
const methods = repository.initializer.properties.filter((member) => members.has(member.name.getText(source)));
assert.equal(methods.length, members.size);
const { outputText } = ts.transpileModule(`${declarations.join('\n')}\n({${methods.map((method) => method.getText(source)).join(',')}});`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
});
const recoverySource = readFileSync('lib/chat/local/chat-outbox-recovery.ts', 'utf8');
const quarantinePredicate = /export const OUTBOX_OPERATION_NOT_QUARANTINED = `([^`]+)`/.exec(recoverySource)[1];
const queryPath = 'lib/chat/local/chat-outbox-query.ts';
const querySource = ts.createSourceFile(queryPath, readFileSync(queryPath, 'utf8'), ts.ScriptTarget.Latest, true);
const headPredicateDeclaration = querySource.statements.flatMap((statement) => statement.declarationList?.declarations ?? [])
  .find((declaration) => declaration.name.getText(querySource) === 'outboxConversationHeadPredicate');
const retiredPredicateDeclaration = querySource.statements.flatMap((statement) => statement.declarationList?.declarations ?? [])
  .find((declaration) => declaration.name.getText(querySource) === 'notRetiredByRecoveredGeneration');
const headPredicateJs = ts.transpileModule(`const ${retiredPredicateDeclaration.getText(querySource)}; const ${headPredicateDeclaration.getText(querySource)}; outboxConversationHeadPredicate;`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const outboxConversationHeadPredicate = vm.runInNewContext(headPredicateJs, { CHAT_MEDIA_OUTCOME_UNRESOLVED: 'MEDIA_OUTCOME_UNRESOLVED' });
const date = '2026-11-23T12:00:00.000Z';

function operation(state = 'never_claimed', overrides = {}) {
  return {
    id: 'local-text', owner_user_id: 'owner', local_message_id: 'local-text', thread_id: 'peer', status: 'queued',
    attempt_count: 0, max_attempts: 3, created_at: date, updated_at: date, error_code: null, error_message: null, next_retry_at: null,
    payload_json: JSON.stringify({ kind: 'chat_text_send', senderId: 'owner', guardedDeliveryState: state }),
    ...overrides,
  };
}

function selectRows(db, table, rows, where, bindings, related = {}) {
  const inputs = { ...related, [table]: rows };
  const args = [];
  const ctes = Object.entries(inputs).map(([name, items]) => {
    const [first] = items;
    const keys = Object.keys(first);
    const rowQueries = items.map((row) => {
      args.push(...keys.map((key) => row[key]));
      return `select ${keys.map((key) => `? as ${key}`).join(', ')}`;
    });
    return `${name} as (${rowQueries.join(' union all ')})`;
  });
  return db.prepare(`with ${ctes.join(', ')} select * from ${table} where ${where}`).all(...args, ...bindings);
}

function fixture(t, initial, { asyncTransaction = false, quarantined = false } = {}) {
  // Evaluate the production predicates with SELECT over literals. The database
  // has no tables and accepts no writes. A JS transaction models app termination.
  const db = new DatabaseSync(':memory:', { readOnly: true });
  t.after(() => db.close());
  const quarantine = { chat_outbox_recovery_quarantine: [{
    outbox_id: quarantined ? initial.id : null, owner_user_id: initial.owner_user_id,
    recovery_generation_id: null, recovery_target_id: null,
  }], chat_outbox_sequence: [{ outbox_id: initial.id, sequence: 1 }],
  chat_mutation_generation: [{ owner_user_id: initial.owner_user_id, phase: 'NORMAL',
    active_generation_id: null, active_target_id: null }] };
  const owned = { id: 'local-text', local_id: 'local-text', thread_id: 'peer', owner_user_id: 'owner',
    sender_user_id: 'owner', local_only: 1, server_created_at: null };
  let current = initial;
  let bubbles = [owned, { ...owned, id: 'canonical', local_only: 0, server_created_at: date },
    { ...owned, id: 'peer-bubble', sender_user_id: 'peer' },
    { ...owned, id: 'foreign-bubble', owner_user_id: 'other', sender_user_id: 'other' }];
  let abortCleanup = false;
  let summaryUpdates = 0;
  const run = (sql, ...args) => {
    const statement = sql.trim();
    if (statement.startsWith('update chat_pending_outbox')) {
      const start = statement.indexOf('where owner_user_id');
      const beforeWhere = statement.slice(0, start);
      const where = statement.slice(start + 'where '.length);
      const binds = args.slice((beforeWhere.match(/\?/g) ?? []).length);
      if (!selectRows(db, 'chat_pending_outbox', [current], where, binds, quarantine).length) return { changes: 0 };
      if (beforeWhere.includes("status = 'cancelled'")) current = { ...current, status: 'cancelled', next_retry_at: null };
      else if (beforeWhere.includes("status = 'sending'")) current = { ...current, status: 'sending',
        attempt_count: current.attempt_count + 1, payload_json: JSON.stringify({ ...JSON.parse(current.payload_json),
          guardedDeliveryState: 'uncertain' }) };
      else if (beforeWhere.includes("status = 'queued'")) {
        assert.doesNotMatch(beforeWhere, /attempt_count|max_attempts|payload_json|error_code/);
        current = { ...current, status: 'queued', next_retry_at: null };
      } else if (beforeWhere.includes('set status = ?')) {
        assert.match(beforeWhere, /attempt_count = attempt_count - \?/);
        const [status, refund, retry, code, message, updatedAt, state] = args;
        assert.ok(refund === 0 || refund === 1);
        current = { ...current, status, attempt_count: current.attempt_count - refund, next_retry_at: retry,
          error_code: code, error_message: message, updated_at: updatedAt,
          payload_json: beforeWhere.includes('json_set')
            ? JSON.stringify({ ...JSON.parse(current.payload_json), guardedDeliveryState: state })
            : current.payload_json };
      } else assert.fail('Unexpected outbox transition');
      return { changes: 1 };
    }
    if (statement.startsWith('delete from chat_messages')) {
      if (abortCleanup) throw Error('fixture process retired before cleanup');
      const where = statement.slice(statement.indexOf(' where ') + ' where '.length);
      const selected = selectRows(db, 'chat_messages', bubbles, where, args,
        { chat_pending_outbox: [current] });
      bubbles = bubbles.filter((bubble) => !selected.some((row) => row.id === bubble.id));
      return { changes: selected.length };
    }
    assert.match(statement, /^(delete from chat_message_media|update chat_messages)/);
    return { changes: 0 };
  };
  const getChatDb = () => null;
  const repo = vm.runInNewContext(outputText, {
    CHAT_MEDIA_PREPARING: 'MEDIA_PREPARING',
    OUTBOX_OPERATION_NOT_QUARANTINED: quarantinePredicate,
    outboxConversationHeadPredicate,
    nowIso: () => date,
    getChatDb,
    mapOutboxStatusToMessageStatus: () => 'pending',
    withBoundedSerializedTransaction: async (_db, sync, asyncRun, { assertActive }) => {
      const saved = { current, bubbles };
      const getFirst = () => ({ thread_id: current.thread_id });
      try {
        assertActive?.();
        const result = asyncTransaction
          ? await asyncRun({ runAsync: run, getFirstAsync: getFirst })
          : sync({ runSync: run, getFirstSync: getFirst });
        assertActive?.();
        return result;
      } catch (error) {
        ({ current, bubbles } = saved);
        throw error;
      }
    },
    refreshThreadSummaryFromMessagesSync: () => { summaryUpdates += 1; },
    refreshThreadSummaryFromMessages: () => { summaryUpdates += 1; },
    threadListeners: null, messageListeners: null, notify() {}, threadMessageKey() {},
  });
  return { repo, read: () => current, bubbles: () => bubbles.map((bubble) => bubble.id),
    abortCleanup: (abort) => { abortCleanup = abort; }, summaryUpdates: () => summaryUpdates };
}

test('same-clock late hold and competing claim leave guarded cancellation ineligible', async (t) => {
  const never = operation();
  const race = fixture(t, never);
  assert.equal(await race.repo.markOutboxItemAttempting(never), true);
  assert.equal(await race.repo.markOutboxItemAttempting(never), false);
  assert.equal(await race.repo.cancelGuardedOutboxItem(never, false), false);
  const expectedItem = race.read();
  const error = { code: 'CHAT_MAINTENANCE_HELD' };
  assert.equal(await race.repo.markOutboxItemStatus('owner', never.id, 'queued', error, {
    expectedItem, returnClaimedAttempt: true,
  }), false);
  assert.equal(await race.repo.markOutboxItemStatus('owner', never.id, 'queued', error, {
    expectedItem, guardedDeliveryState: 'uncertain', nextRetryAt: date,
  }), true);
  const held = operation('uncertain', { attempt_count: 1, error_code: error.code, next_retry_at: date });
  assert.equal(await race.repo.cancelGuardedOutboxItem(never, false), false);
  assert.deepEqual(race.read(), held);
});

test('guarded SQL claim enforces the persisted retry budget', async (t) => {
  const exhausted = operation('uncertain', { attempt_count: 3 });
  const f = fixture(t, exhausted, { asyncTransaction: true });
  assert.equal(await f.repo.markOutboxItemAttempting(exhausted), false);
  assert.equal(f.read().attempt_count, 3);
});

test('explicit guarded requeue preserves attempted evidence and respects the remaining budget', async (t) => {
  const held = operation('uncertain', { attempt_count: 2, error_code: 'CHAT_MAINTENANCE_HELD', next_retry_at: date });
  const f = fixture(t, held);
  assert.equal(await f.repo.requeueGuardedOutboxItem(held), true);
  assert.deepEqual(f.read(), { ...held, next_retry_at: null });
  assert.equal(await f.repo.cancelGuardedOutboxItem(f.read(), true), false);
  const rejected = operation('rejected', { status: 'failed', attempt_count: 2 });
  const terminal = fixture(t, rejected);
  assert.equal(await terminal.repo.cancelGuardedOutboxItem(rejected, false), false);
  assert.equal(await terminal.repo.cancelGuardedOutboxItem(rejected, true), true);
  const manual = fixture(t, rejected);
  assert.equal(await manual.repo.requeueGuardedOutboxItem(rejected), true);
  assert.deepEqual(manual.read(), { ...rejected, status: 'queued' });
  assert.equal(await manual.repo.markOutboxItemAttempting(manual.read()), true);
  assert.equal(manual.read().attempt_count, 3);
  const exhausted = operation('rejected', { status: 'failed', attempt_count: 3 });
  const atLimit = fixture(t, exhausted);
  assert.equal(await atLimit.repo.requeueGuardedOutboxItem(exhausted), false);
});

test('guarded cancellation commits owner-only provisional cleanup atomically and can repeat after restart', async (t) => {
  const never = operation();
  const f = fixture(t, never, { asyncTransaction: true });
  f.abortCleanup(true);
  await assert.rejects(f.repo.cancelGuardedOutboxItem(never, false), /process retired/);
  assert.deepEqual(f.read(), never);
  assert.ok(f.bubbles().includes('local-text'));
  f.abortCleanup(false);
  assert.equal(await f.repo.cancelGuardedOutboxItem(never, false), true);
  assert.equal(f.read().status, 'cancelled');
  assert.deepEqual(f.bubbles(), ['canonical', 'peer-bubble', 'foreign-bubble']);
  assert.equal(f.summaryUpdates(), 1);

  const restarted = fixture(t, f.read());
  assert.equal(await restarted.repo.cancelGuardedOutboxItem(restarted.read(), false), true);
  assert.deepEqual(restarted.bubbles(), ['canonical', 'peer-bubble', 'foreign-bubble']);
  const held = fixture(t, never, { quarantined: true });
  assert.equal(await held.repo.cancelGuardedOutboxItem(never, false), false);
});
