/* global __dirname */
// Run DR-1 against the frozen synthetic restore fixture on network-disabled Docker.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { compileFunction } = require('node:vm');
const { verifyDr1Media } = require('./lib/chat-dr1-media-fixture.cjs');

const historyHarness = 'test-chat-authorized-recovery-local.cjs';
const pinnedHistoryHarness = 'ff36545e012ee5385250e5867e6177cc9e00adbe5fb75c63271f4f3a2ea8f330';
const postgresMigrations = [
  '20261120235124_chat_recovery_mobile_live.sql',
  '20261121090000_chat_dr1_recovered_projection.sql',
  '20261121091000_chat_dr1_recovered_media_authority.sql',
];
const prefeed = 'da130000-0000-4000-8000-000000000001';
const mediaPeer = 'e0110000-0000-4000-8000-000000000003';
const ownerProfile = 'e0120000-0000-4000-8000-000000000002';
const mediaPeerProfile = 'e0120000-0000-4000-8000-000000000003';

function replaceOne(source, original, replacement) {
  assert.equal(source.split(original).length, 2, 'Frozen harness hook changed');
  return source.replace(original, () => replacement);
}

async function verifyDr1(context) {
  const { pages, complete, owner, sender, session, outsider, outsiderSession,
    otherSession, generation, target, missingAck, sql, safeSql, claims, withOpenWriter, receipt, save } = context;
  const scope = [generation, target, complete.recoveryId, complete.proof].map(safeSql).join(', ');

  const invoke = (label, statement, { user = owner, sid = session, role = 'authenticated', expected } = {}) => {
    const response = sql(label, claims(user, sid, role) + statement, { expected });
    return expected ? undefined : JSON.parse(response);
  };
  const getLive = (label, ack = null) => invoke(label,
    `select public.rpc_chat_recovery_live_step(${scope}, ${safeSql(ack)});`);
  const snapshot = (label, ack = null, actor) => invoke(label,
    `select public.rpc_chat_recovery_snapshot_page(${scope}, ${safeSql(ack)});`, actor);
  const ordinary = (label, permit, cursor, actor, limit = 16) => invoke(label,
    `select public.rpc_chat_mutation_page_v2('${generation}','${target}',${safeSql(permit)},${safeSql(cursor)},${limit});`, actor);
  const event = (id, peer = sender) => `insert into private.chat_mutation_events (owner_user_id,peer_user_id,message_id)
    values ('${owner}','${peer}','${id}') returning message_id;`;
  const livePages = [];

  function drainLive(prefix) {
    let page = getLive(prefix + '-start');
    for (let n = 0; page.stage !== 'live_idle' && n < 20; n += 1) {
      livePages.push(page);
      page = getLive(prefix + '-ack-' + n, page.pageAck);
    }
    assert.equal(page.stage, 'live_idle', prefix);
    livePages.push(page);
    return page;
  }

  assert.ok(pages.some((page) => page.stage === 'manifest' &&
    page.entries.some((entry) => entry.messageId === prefeed && entry.message?.body === 'Imported pre-feed content')));
  assert.equal(sql('fixture-pre-feed-content-has-no-events', `select count(*) from private.chat_mutation_events
    where message_id='${prefeed}';`), '0');
  receipt.cases.push('Unchanged authorized pre-feed message is reconstructed by the proof-bound historical manifest');

  assert.equal(sql('dr1-privilege-surface', `select
    has_function_privilege('authenticated','public.rpc_chat_recovery_snapshot_page(uuid,uuid,uuid,uuid,uuid)','EXECUTE')
    and has_function_privilege('authenticated','public.rpc_chat_mutation_page_v2(uuid,uuid,uuid,text,integer)','EXECUTE')
    and not has_function_privilege('anon','public.rpc_chat_recovery_snapshot_page(uuid,uuid,uuid,uuid,uuid)','EXECUTE')
    and not has_function_privilege('service_role','public.rpc_chat_mutation_page_v2(uuid,uuid,uuid,text,integer)','EXECUTE')
    and not has_function_privilege('authenticated','private.chat_recovery_check_promoted_session(uuid,uuid,uuid)','EXECUTE')
    and not has_function_privilege('authenticated','private.chat_dr1_conversations(uuid,uuid[])','EXECUTE')
    and not has_table_privilege('authenticated','private.chat_recovery_promotions','SELECT,INSERT,UPDATE,DELETE');`), 't');
  snapshot('promotion-hold-before-live-init', null, { expected: /40001: CHAT_RECOVERY_LIVE_CATCHUP_REQUIRED/ });
  snapshot('outsider-cannot-request-owner-snapshot', null, { user: outsider, sid: outsiderSession, expected: /22023:/ });
  snapshot('second-session-cannot-request-owner-snapshot', null, { sid: otherSession, expected: /22023:/ });
  snapshot('anon-snapshot-denied', null, { role: 'anon', expected: /42501:/ });
  const initialIdle = drainLive('dr1-projected-live');
  snapshot('snapshot-wrong-page-ack-refused', missingAck, { expected: /22023: CHAT_RECOVERY_INVALID_ACK/ });
  const first = snapshot('snapshot-first-page');
  assert.equal(first.stage, 'snapshot');
  assert.equal(first.checkpointCursor, initialIdle.checkpointCursor);
  assert.equal(first.conversations.length, 16);
  assert.deepEqual(snapshot('snapshot-retry-without-ack'), first);

  // This later commit is visible in the database but fenced by the older
  // transaction in the normal ordered feed.
  await withOpenWriter(event(prefeed), async () => {
    sql('later-owner-commit-fenced-in-live-order', event(prefeed));
    assert.deepEqual(getLive('live-idle-behind-older-xid'), initialIdle);
    snapshot('fenced-owner-event-cannot-be-skipped-at-promotion', first.pageAck,
      { expected: /40001: CHAT_RECOVERY_LIVE_CATCHUP_REQUIRED/ });
  });
  const advancedIdle = drainLive('dr1-follow-fenced-commits');
  assert.notEqual(advancedIdle.checkpointCursor, initialIdle.checkpointCursor);
  snapshot('stale-snapshot-ack-after-live-advance', first.pageAck, { expected: /40001: CHAT_RECOVERY_SNAPSHOT_RESTART/ });
  const restarted = snapshot('snapshot-restarts-after-live-advance');
  assert.equal(restarted.pageIndex, 0);
  assert.equal(restarted.checkpointCursor, advancedIdle.checkpointCursor);
  assert.notEqual(restarted.pageAck, first.pageAck);
  receipt.cases.push('Committed changes behind an unresolved XID block promotion and stale snapshot ACKs cannot advance');

  const conversations = [];
  const snapshotPages = [];
  let page = restarted;
  for (let n = 0; page.stage === 'snapshot' && n < 20; n += 1) {
    snapshotPages.push(page);
    conversations.push(...page.conversations);
    const next = snapshot('snapshot-ordered-ack-' + n, page.pageAck);
    assert.equal(next.pageIndex, page.pageIndex + 1);
    assert.deepEqual(snapshot('replay-snapshot-ack-' + n, page.pageAck), next);
    page = next;
  }
  assert.equal(page.stage, 'promotion_ready');
  assert.equal(page.checkpointCursor, restarted.checkpointCursor);
  assert.equal(typeof page.shareReadReceipts, 'boolean');
  assert.ok(snapshotPages.length >= 2 && conversations.length >= 18);
  assert.equal(new Set(conversations.map((row) => row.peerId)).size, conversations.length);
  assert.ok(conversations.some((row) => row.peerId === sender && row.latestMessageId === prefeed));
  assert.ok(conversations.some((row) => row.peerId === mediaPeer && row.canSend && row.latestMessageId === null));
  assert.ok(!conversations.some((row) => row.peerId === outsider));
  assert.doesNotMatch(JSON.stringify(snapshotPages), /signedUrl|storagePath|storage_path|encrypted_key|object_path/i);
  snapshot('ready-unknown-ack-refused', missingAck, { expected: /22023: CHAT_RECOVERY_INVALID_ACK/ });
  receipt.cases.push('Bounded acknowledged conversation snapshot has complete authorized peers, safe pre-feed latest values, and one replay-safe promotion permit');

  const { permit, cursor } = page;
  const initial = ordinary('promoted-v2-idle', permit, cursor);
  assert.deepEqual(initial, { generationId: generation, targetId: target, events: [], entries: [],
    conversations: [], nextCursor: cursor, hasMore: false });
  ordinary('owner-cannot-reuse-recovery-cursor-for-ordinary-v2', permit, advancedIdle.checkpointCursor, { expected: /22023:/ });
  ordinary('stale-permit-denied', missingAck, cursor, { expected: /42501:/ });
  ordinary('cross-account-ordinary-permit-denied', permit, cursor, { user: outsider, sid: outsiderSession, expected: /42501:/ });
  ordinary('cross-session-ordinary-permit-denied', permit, cursor, { sid: otherSession, expected: /42501:/ });
  ordinary('anonymous-ordinary-denied', permit, cursor, { role: 'anon', expected: /42501:/ });

  await withOpenWriter(event(prefeed), async () => {
    sql('normal-v2-later-commit', event(prefeed));
    assert.deepEqual(ordinary('normal-v2-holds-at-xid-horizon', permit, cursor), initial);
  });
  const next = ordinary('normal-v2-committed-ordered-page', permit, cursor, undefined, 1);
  assert.equal(next.hasMore, true);
  assert.deepEqual(ordinary('normal-v2-page-retry', permit, cursor, undefined, 1), next);
  assert.equal(next.events[0].messageId, prefeed);
  assert.equal(next.entries[0].message.body, 'Imported pre-feed content');
  assert.ok(next.conversations.some((row) => row.peerId === sender));
  const last = ordinary('normal-v2-next-page', permit, next.nextCursor);
  assert.deepEqual(last.events.map((entry) => entry.messageId), [prefeed]);
  assert.ok(BigInt(next.events[0].txid) < BigInt(last.events[0].txid));
  assert.deepEqual(ordinary('normal-v2-complete', permit, last.nextCursor).events, []);
  save('dr1-owner-authorized-wire.json', {
    historicalPages: [...pages, complete], livePages, snapshotPages, ready: page, ordinaryPages: [next, last],
  });
  receipt.cases.push('Ordinary v2 resumes exact cut, is owner and Auth-session scoped, and does not overtake an unresolved XID');

  await verifyDr1Media({ ...context, sender: mediaPeer, permit });

  sql('owner-pref-change-outside-mutation-log', `insert into public.chat_prefs (user_id,peer_id,muted)
    values ('${owner}','${sender}',true) on conflict (user_id,peer_id) do update set muted = not chat_prefs.muted;`);
  ordinary('no-event-owner-scope-change-fails-closed', permit, last.nextCursor,
    { expected: /42501: CHAT_RECOVERY_VISIBILITY_CHANGED/ });
  receipt.cases.push('Owner presentation change outside the mutation log re-holds ordinary v2');
}

function main() {
  const frozen = fs.readFileSync(path.join(__dirname, historyHarness), 'utf8');
  assert.equal(createHash('sha256').update(frozen).digest('hex'), pinnedHistoryHarness);
  let source = replaceOne(frozen, "const evidence = '.tmp/chat-m1-12d-authorized-recovery-contract';",
    "const evidence = '.tmp/chat-dr1-server';");
  source = replaceOne(source, "const fixture = 'betweener-chat-m112d-' + randomBytes(6).toString('hex');",
    "const fixture = 'betweener-chat-dr1-' + randomBytes(6).toString('hex');");
  source = replaceOne(source, "const db = 'chat_m112d_synthetic_only';", "const db = 'chat_dr1_synthetic_only';");
  source = replaceOne(source, 'let id;', 'let id, writerLogIndex = 0;');
  source = replaceOne(source, "save('overlapping-writer.log', stdout + stderr);",
    "save('overlapping-writer-' + (++writerLogIndex) + '.log', stdout + stderr);");
  const install = "  sql('install-authorized-recovery-migration', migration, { saveOutput: true });";
  source = replaceOne(source, install, install + `
  receipt.dr1Migrations = [];
  for (const file of ${JSON.stringify(postgresMigrations)}) {
    const bytes = read('supabase/migrations/' + file);
    if (file.startsWith('20261120235124')) assert.equal(sha256(bytes),
      'fdc7fdf468bddc3c4fd7dbc3a89992068a7047f1acea073094c3d985c5b90a89');
    receipt.dr1Migrations.push({ file, sha256: sha256(bytes) });
    sql('install-' + file, bytes, { saveOutput: true });
  }`);
  const first = "  const first = step('start-owner');";
  source = replaceOne(source, first, `
  sql('seed-restored-pre-feed-only-history', \`begin;
    do $$ begin
      if current_database() <> '\${db}' or inet_server_addr() is not null then
        raise exception 'unsafe fixture';
      end if;
    end $$;
    insert into auth.users(id) select ('da131000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
      from generate_series(1,17) n;
    insert into public.notification_prefs (user_id,push_enabled,matches) select id,false,false
      from auth.users where id::text like 'da131000-0000-4000-8000-%';
    alter table public.messages disable trigger chat_enforce_publication_consent;
    alter table public.messages disable trigger chat_m15_capture_message_mutation;
    insert into public.messages (id,sender_id,receiver_id,text,client_message_id)
      values ('${prefeed}','\${sender}','\${owner}','Imported pre-feed content','dr1-imported-pre-feed');
    insert into public.messages (sender_id,receiver_id,text,client_message_id)
      select id,'\${owner}','Imported peer history','dr1-peer-'||id::text
      from auth.users where id::text like 'da131000-0000-4000-8000-%';
    alter table public.messages enable trigger chat_m15_capture_message_mutation;
    alter table public.messages enable trigger chat_enforce_publication_consent;
    -- Different restored history may no longer authorize media. Build a
    -- separate current consent pair from two synthetic authenticated actions.
    select set_config('request.jwt.claim.sub','\${owner}',true);
    select private.relationship_record_decision('${ownerProfile}','${mediaPeerProfile}',
      'reconfirmation','dr1-synthetic-media');
    select set_config('request.jwt.claim.sub','${mediaPeer}',true);
    select private.relationship_record_decision('${mediaPeerProfile}','${ownerProfile}',
      'reconfirmation','dr1-synthetic-media');
    select private.relationship_finish_acceptance('${ownerProfile}','${mediaPeerProfile}',
      'reconfirmation','dr1-synthetic-media');
    do $$ begin
      if not private.chat_pair_can_publish('\${owner}','${mediaPeer}') then
        raise exception 'synthetic media consent was not established';
      end if;
    end $$;
    commit;\`);
` + first);
  const hook = "  receipt.cases.push('Private live reader resumes issued boundary without a gap or overtaking an unresolved XID');";
  source = replaceOne(source, hook, hook + `
  await verifyDr1({pages,complete,owner,sender,session,outsider,outsiderSession,otherSession,
    generation,target,missingAck,sql,safeSql,claims,withOpenWriter,receipt,save});`);
  // A focused rerun keeps the same restored archive, proof, D/E traversal and
  // DR-1 checks while skipping the already recorded M1.12D replay assertions.
  if (process.argv.includes('--focused')) {
    source = replaceOne(source, first, first + `
  {
    const pages = [];
    let current = first;
    while (current.stage !== 'complete') {
      assert.ok(pages.length < 120, 'Recovery traversal did not terminate');
      pages.push(current);
      current = step('focused-ack-' + current.pageIndex, { recovery: current.recoveryId, ack: current.pageAck });
    }
    const archive = pages.filter((page) => page.stage === 'archive').flatMap((page) => page.events);
    assert.equal(archive.filter((event) => event.segment === '1').length, 12);
    assert.equal(archive.filter((event) => event.segment === '2').length, 1);
    sql('give-outsider-independent-focused-evidence', \`insert into private.chat_recovery_authority
      (generation_id,target_id,owner_user_id,evidence_id,archived_event_count,expires_at)
      select '\${generation}','\${target}','\${outsider}','\${outsiderEvidenceId}',count(*),now()+interval '30 minutes'
      from private.chat_mutation_events where owner_user_id='\${outsider}' and segment<3;\`);
    receipt.cases.push('Focused rerun acknowledged the real D traversal and all twelve original restored events plus the second seal');
    save('owner-recovery-pages.json', [...pages, current]);
    await verifyDr1({pages, complete: current, owner,sender,session,outsider,outsiderSession,otherSession,
      generation,target,missingAck,sql,safeSql,claims,withOpenWriter,receipt,save});
    return;
  }`);
  }
  compileFunction(source, ['require', '__dirname', 'verifyDr1'],
    { filename: path.join(__dirname, historyHarness) })(require, __dirname, verifyDr1);
}

main();
