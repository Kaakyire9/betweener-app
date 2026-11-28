/* global __dirname */
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { compileFunction } = require('node:vm');

const root = path.resolve(__dirname, '..');
const historyHarness = 'scripts/test-chat-authorized-recovery-local.cjs';
const pinnedHistoryHarnessSha = 'ff36545e012ee5385250e5867e6177cc9e00adbe5fb75c63271f4f3a2ea8f330';
const liveMigration = 'supabase/migrations/20261120235124_chat_recovery_mobile_live.sql';
const evidence = '.tmp/chat-m1-12e-live-continuation';

function replaceExpected(source, original, replacement) {
  assert.equal(source.split(original).length, 2, 'The frozen harness no longer has its expected hook');
  return source.replace(original, () => replacement);
}

async function runMobileLiveChecks(context) {
  const {
    complete, owner, sender, session, outsider, outsiderSession, otherSession,
    expiredSession, generation, target, segment2, missingAck, sql, safeSql,
    claims, ownerHide, withOpenWriter, privateLivePage, receipt, save,
  } = context;

  function live(label, { user = owner, sid = session, role = 'authenticated', gen = generation,
    targetId = target, recovery = complete.recoveryId, proof = complete.proof, ack = null, expected } = {}) {
    const result = sql(label, claims(user, sid, role) + `select public.rpc_chat_recovery_live_step(
      ${safeSql(gen)}, ${safeSql(targetId)}, ${safeSql(recovery)}, ${safeSql(proof)}, ${safeSql(ack)});`, { expected });
    if (expected) return undefined;
    const page = JSON.parse(result);
    assert.equal(page.recoveryId, recovery, label);
    assert.equal(page.generationId, gen, label);
    assert.equal(page.targetId, targetId, label);
    assert.equal(page.proof, proof, label);
    assert.ok(Number.isSafeInteger(page.pageIndex));
    if (page.stage === 'live_idle') {
      assert.ok(typeof page.checkpointCursor === 'string' && page.checkpointCursor.length > 0, label);
      assert.equal(page.pageAck, undefined);
      assert.equal(page.entries, undefined);
      assert.equal(page.events, undefined);
    } else {
      assert.equal(page.stage, 'live');
      assert.match(page.pageAck, /^[0-9a-f-]{36}$/);
      assert.ok(page.events.length > 0 && page.events.length <= 16);
      assert.ok(page.entries.length <= 16);
      assert.equal(page.checkpointCursor, undefined);
    }
    return page;
  }

  function captureFixtureEvent(clientId) {
    // Test-only active feed write. The existing table trigger assigns segment and XID.
    return `insert into private.chat_mutation_events(owner_user_id,peer_user_id,message_id)
      select '${owner}','${sender}',id from public.messages where client_message_id=${safeSql(clientId)}
        and receiver_id='${owner}' and sender_id='${sender}' returning message_id;`;
  }

  const tuples = (events) => events.map(({ segment, txid, eventId, messageId }) =>
    [segment, txid, eventId, messageId]);

  assert.equal(sql('live-privilege-surface', `select
    has_function_privilege('authenticated','public.rpc_chat_recovery_live_step(uuid,uuid,uuid,uuid,uuid)','execute')
    and not has_function_privilege('anon','public.rpc_chat_recovery_live_step(uuid,uuid,uuid,uuid,uuid)','execute')
    and not has_function_privilege('service_role','public.rpc_chat_recovery_live_step(uuid,uuid,uuid,uuid,uuid)','execute')
    and not has_function_privilege('authenticated','private.chat_recovery_live_projection(private.chat_recovery_traversals,text,text,bytea)','execute')
    and not has_table_privilege('authenticated','private.chat_recovery_live_traversals','SELECT,INSERT,UPDATE,DELETE');`), 't');
  live('live-anonymous-denied', { role: 'anon', expected: /42501:/ });
  live('live-absent-proof-denied', { proof: null, expected: /42501: CHAT_RECOVERY_PROOF_REQUIRED/ });
  live('live-wrong-proof-denied', { proof: missingAck, expected: /42501: CHAT_RECOVERY_INVALID_PROOF/ });
  live('live-expired-session-denied', { sid: expiredSession, expected: /42501:/ });
  live('live-owner-forged-with-outsider-session', { sid: outsiderSession, expected: /42501:/ });
  live('live-other-session-denied', { sid: otherSession, expected: /22023: CHAT_RECOVERY_INVALID_TRAVERSAL/ });
  live('live-independently-admitted-outsider-denied', { user: outsider, sid: outsiderSession,
    expected: /22023: CHAT_RECOVERY_INVALID_TRAVERSAL/ });
  live('live-stale-generation-denied', { gen: segment2, expected: /22023:/ });
  live('live-wrong-target-denied', { targetId: segment2, expected: /22023:/ });
  live('live-unissued-ack-denied', { ack: missingAck, expected: /22023: CHAT_RECOVERY_INVALID_ACK/ });
  receipt.cases.push('Mobile live role surface is narrow and verifies owner, actual Auth session, generation, target and proof');

  const first = live('mobile-live-from-completion-boundary');
  assert.equal(first.pageIndex, complete.pageIndex + 1);
  assert.deepEqual(tuples(first.events),
    tuples(JSON.parse(sql('mobile-live-matches-private-xid-order', privateLivePage(complete.resumeCursor))).events));
  assert.equal(first.events.length, 2);
  assert.equal(first.entries.find((item) => item.messageId === first.events[0].messageId).kind, 'remove');
  assert.doesNotMatch(JSON.stringify(first), /signedUrl|storagePath|storage_path|encrypted_key|object_path/i);

  const thirdId = sql('append-after-mobile-live-page-was-issued', captureFixtureEvent('m16-unproven-history'));
  assert.equal(thirdId, first.events[1].messageId);
  assert.deepEqual(live('fixed-mobile-live-page-across-append'), first);
  const changed = live('mobile-ack-first-staged-range', { ack: first.pageAck });
  assert.equal(changed.pageIndex, first.pageIndex + 1);
  assert.deepEqual(changed.events.map((entry) => entry.messageId), [thirdId]);
  assert.deepEqual(live('retry-mobile-first-ack-after-lost-response', { ack: first.pageAck }), changed);
  receipt.cases.push('Appends cannot expand an issued live range, and repeating a durable ACK returns the next page once');

  assert.equal(sql('hide-message-after-mobile-live-page-issued', ownerHide('m16-unproven-history')), thirdId);
  live('changed-mobile-page-rejects-original-ack', { ack: changed.pageAck, expected: /40001: CHAT_RECOVERY_PAGE_CHANGED/ });
  const revised = live('refetch-reprojects-the-same-mobile-live-range');
  assert.equal(revised.pageIndex, changed.pageIndex);
  assert.notEqual(revised.pageAck, changed.pageAck);
  assert.deepEqual(tuples(revised.events), tuples(changed.events));
  assert.deepEqual(revised.entries, [{ messageId: thirdId, kind: 'remove' }]);
  assert.equal(revised.events[0].kind, 'remove');
  assert.equal(revised.events[0].peerId, null);
  live('old-ack-cannot-skip-reprojection', { ack: changed.pageAck, expected: /22023: CHAT_RECOVERY_INVALID_ACK/ });
  const fourth = live('ack-reprojected-page', { ack: revised.pageAck });
  assert.equal(fourth.pageIndex, revised.pageIndex + 1);
  assert.equal(fourth.events.length, 1);
  assert.equal(fourth.events[0].messageId, thirdId);
  assert.ok(BigInt(fourth.events[0].txid) > BigInt(revised.events[0].txid));
  const idle = live('ack-final-mobile-live-page', { ack: fourth.pageAck });
  assert.equal(idle.stage, 'live_idle');
  assert.equal(idle.pageIndex, fourth.pageIndex + 1);
  assert.deepEqual(live('repeat-final-ack-returns-idle', { ack: fourth.pageAck }), idle);
  assert.deepEqual(live('new-connection-idle-retains-boundary'), idle);
  receipt.cases.push('Current tombstone replacement renews ACK at the same page and idle preserves the last durable checkpoint');

  let longId;
  let shortId;
  await withOpenWriter(captureFixtureEvent('m16-text'), async (olderId) => {
    longId = olderId;
    shortId = sql('live-later-transaction-commits-first', captureFixtureEvent('m16-unproven-history'));
    assert.notEqual(longId, shortId);
    assert.deepEqual(live('held-older-xid-keeps-last-acknowledged-boundary'), idle);
  });
  const later = live('mobile-resume-after-long-transaction-commits');
  assert.equal(later.pageIndex, idle.pageIndex);
  assert.deepEqual(later.events.map(({ messageId }) => messageId), [longId, shortId]);
  assert.ok(BigInt(later.events[0].txid) < BigInt(later.events[1].txid));
  const endIdle = live('ack-post-idle-ordered-page', { ack: later.pageAck });
  assert.equal(endIdle.pageIndex, later.pageIndex + 1);
  assert.equal(endIdle.stage, 'live_idle');
  assert.notEqual(endIdle.checkpointCursor, idle.checkpointCursor);
  assert.deepEqual(JSON.parse(sql('live-checkpoint-is-the-exact-incremental-anchor', privateLivePage(endIdle.checkpointCursor))).events, []);
  assert.doesNotMatch(JSON.stringify([first, revised, fourth, later]), /signedUrl|storagePath|storage_path|encrypted_key|object_path/i);
  save('owner-live-pages.json', [first, revised, fourth, idle, later, endIdle]);
  receipt.mobileContinuation = { initialPageIndex: first.pageIndex, finalPageIndex: endIdle.pageIndex,
    orderedEvents: first.events.length + revised.events.length + fourth.events.length + later.events.length };
  receipt.cases.push('Mobile resumes after idle in strict XID order and cannot overtake an uncommitted write');

  sql('live-new-row-before-range-loss', captureFixtureEvent('m16-text'));
  const doomed = live('issue-live-range-before-loss');
  assert.equal(doomed.events.length, 1);
  const lostEventId = doomed.events[0].eventId;
  assert.match(lostEventId, /^\d+$/);
  sql('remove-pending-event-in-synthetic-fixture-only', `delete from private.chat_mutation_events
    where owner_user_id='${owner}' and segment=3 and event_id=${lostEventId};`);
  live('missing-pending-live-event-refuses-ack', { ack: doomed.pageAck, expected: /42501: CHAT_RECOVERY_LIVE_RANGE_CHANGED/ });
  assert.equal(sql('range-loss-does-not-advance-server-anchor', `select cursor from private.chat_recovery_live_traversals
    where recovery_id='${complete.recoveryId}';`), endIdle.checkpointCursor);
  receipt.cases.push('Loss within a fixed live range cannot silently advance its acknowledged cursor');

  return live;
}

function main() {
  // Run the existing archive setup and assertions in the same disposable database.
  // Verify the exact source before attaching the migration and mobile-only cases.
  const frozen = fs.readFileSync(path.join(root, historyHarness), 'utf8');
  assert.equal(createHash('sha256').update(frozen).digest('hex'), pinnedHistoryHarnessSha);
  let source = replaceExpected(frozen, "const evidence = '.tmp/chat-m1-12d-authorized-recovery-contract';", `const evidence = '${evidence}';`);
  source = replaceExpected(source, "const fixture = 'betweener-chat-m112d-' + randomBytes(6).toString('hex');",
    "const fixture = 'betweener-chat-m112e-' + randomBytes(6).toString('hex');");
  source = replaceExpected(source, "const db = 'chat_m112d_synthetic_only';", "const db = 'chat_m112e_synthetic_only';");
  source = replaceExpected(source, 'let id;', 'let id, writerLogIndex = 0;');
  source = replaceExpected(source, "save('overlapping-writer.log', stdout + stderr);",
    "save('overlapping-writer-' + (++writerLogIndex) + '.log', stdout + stderr);");
  const install = "  sql('install-authorized-recovery-migration', migration, { saveOutput: true });";
  source = replaceExpected(source, install, install + `
  assert.equal(sql('historical-contract-has-no-mobile-live-rpc',"select to_regprocedure('public.rpc_chat_recovery_live_step(uuid,uuid,uuid,uuid,uuid)') is null;"), 't');
  const liveMigration = read('${liveMigration}');
  receipt.liveMigration = {file:'${liveMigration}', sha256:sha256(liveMigration)};
  sql('install-proof-bound-mobile-live-migration', liveMigration, { saveOutput:true });`);
  const firstHook = "  receipt.cases.push('Private live reader resumes issued boundary without a gap or overtaking an unresolved XID');";
  source = replaceExpected(source, firstHook, firstHook + `
  const mobileLive = await runMobileLiveChecks({complete, owner, sender, session, outsider, outsiderSession, otherSession,
    expiredSession, generation, target, segment2, missingAck, sql, safeSql, claims, ownerHide, withOpenWriter,
    privateLivePage, receipt, save});`);
  const visibilityHook = "  sql('restore-fixture-owner-visibility',";
  source = replaceExpected(source, visibilityHook, `
  mobileLive('live-projected-visibility-no-longer-authorized', { expected: /42501: CHAT_RECOVERY_VISIBILITY_CHANGED/ });
${visibilityHook}`);
  const authHook = "  receipt.cases.push('A missing sealed event and a revoked Auth session cannot accept completion');";
  source = replaceExpected(source, authHook, `
  mobileLive('live-revoked-auth-session-denied', { expected: /42501: CHAT_RECOVERY_AUTH_REQUIRED/ });
${authHook}`);
  compileFunction(source, ['require', '__dirname', 'runMobileLiveChecks'],
    { filename: path.join(root, historyHarness) })(require, __dirname, runMobileLiveChecks);
}

main();
