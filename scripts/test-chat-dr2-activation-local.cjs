/* global __dirname */
// Replay the immutable, synthetic archive on the pinned socket-only fixture.
// The controlled DR-2 rotation is exercised here, inside the new fixture only.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { compileFunction } = require('node:vm');

const historyHarness = 'test-chat-authorized-recovery-local.cjs';
const pinnedHistoryHarness = 'ff36545e012ee5385250e5867e6177cc9e00adbe5fb75c63271f4f3a2ea8f330';
const activationMigrations = [
  '20261120235124_chat_recovery_mobile_live.sql',
  '20261121090000_chat_dr1_recovered_projection.sql',
  '20261121091000_chat_dr1_recovered_media_authority.sql',
  '20261121100000_chat_dr2_controlled_activation.sql',
  '20261121101000_chat_dr2_permit_renewal.sql',
  '20261121102000_chat_dr2_transport_enforcement.sql',
];
const containmentMigration = '20261121103000_chat_dr2a_privileged_containment.sql';
const operation = 'da220000-0000-4000-8000-000000000001';
const ownerOperation = 'set session authorization dr2_fixture_operator;\n';
const attestOperation = 'set session authorization dr2_fixture_attestor;\n';

function replaceOne(source, original, replacement) {
  assert.equal(source.split(original).length, 2, 'Frozen harness hook changed');
  return source.replace(original, () => replacement);
}

async function controlledActivation(context) {
  const { sql, claims, safeSql, owner, sender, session, otherSession, outsiderSession, generation, target,
    evidenceId, receipt, pinnedArchiveSha, withOpenWriter, save } = context;
  const json = (label, statement) => JSON.parse(sql(label, statement, { saveOutput: true }));
  const routeState = (label) => json(label, `set role service_role; set request.jwt.claim.role = 'service_role';
    select public.rpc_service_chat_dr2_route_state();`).state;
  const discover = (label) => json(label, claims(owner, session) + 'select public.rpc_chat_recovery_generation();');
  const head = json('restored-head', `select jsonb_build_object('generation',generation_id,'target',target_id,
    'system',(select system_identifier::text from pg_control_system()),
    'count',(select count(*)::text from private.chat_mutation_events),
    'max',(select max(event_id)::text from private.chat_mutation_events)) from private.chat_feed_generations where segment=1;`);
  assert.deepEqual([head.count, head.max], ['57', '63']);
  sql('fixture-trusted-role-identities', `create role dr2_fixture_operator nologin;
    create role dr2_fixture_attestor nologin;
    grant chat_recovery_operator to dr2_fixture_operator;
    grant chat_recovery_attestor to dr2_fixture_attestor;`);
  const expire = sql('capture-evidence-expiry', "select (statement_timestamp() + interval '40 minutes')::text;");
  const fenceArgs = [operation, head.generation, head.target, generation, target,
    head.system, pinnedArchiveSha, head.count, head.max];
  const fence = (args = fenceArgs) => `select private.chat_dr2_fence(${args.map(safeSql).join(',')});`;
  const action = (name) => `select private.chat_dr2_${name}(${safeSql(operation)});`;
  const attest = (kind, digest) => `select private.chat_dr2_attest(${[operation, kind, digest, expire].map(safeSql).join(',')});`;
  const grantOwner = () => `select private.chat_dr2_admit_owner(${[operation, owner, evidenceId, 'a'.repeat(64), expire].map(safeSql).join(',')});`;
  const inventory = `select count(*) from private.chat_dr2_operations;`;

  assert.equal(routeState('healthy-edge-mode'), 'normal');
  assert.equal(discover('healthy-mobile-mode').state, 'normal');
  assert.ok(Array.isArray(json('healthy-v1', claims(owner, session) + 'select public.rpc_chat_mutation_page();').events));
  if (context.privileged) context.privileged.prepareDr2aPrivileges(context);
  sql('ordinary-mobile-cannot-fence', claims(owner, session) + fence(), { expected: /42501:/ });
  assert.equal(sql('legacy-activation-primitive-revoked', `select not has_function_privilege('chat_recovery_operator',
    'private.chat_activate_recovery_generation(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint)','execute');`), 't');
  sql('ordinary-operator-cannot-detach-realtime', ownerOperation + 'select private.chat_dr2_isolate_realtime();', { expected: /55000:/ });
  await withOpenWriter('lock table private.chat_mutation_events in row exclusive mode;', async () => {
    sql('fence-refuses-concurrent-writer', ownerOperation + fence(), { expected: /55P03:/ });
  });
  assert.equal(sql('no-fence-after-refused-lock', inventory), '0');
  sql('interrupted-fence-rolls-back', `begin; ${ownerOperation}${fence()} rollback;`);
  assert.equal(sql('no-fence-after-interruption', inventory), '0');
  assert.equal(routeState('still-healthy-after-rollback'), 'normal');
  const wrongTarget = [...fenceArgs];
  wrongTarget[5] = '1';
  sql('fence-refuses-wrong-database', ownerOperation + fence(wrongTarget), { expected: /22023:/ });
  receipt.cases.push('Healthy generation compatible. Role checks and failed or interrupted activation keep the prior state');

  const fenced = json('explicit-fence', ownerOperation + fence());
  assert.equal(fenced.phase, 'fenced');
  assert.deepEqual(json('fence-exact-replay', ownerOperation + fence()), fenced);
  const conflicting = [...fenceArgs];
  conflicting[6] = 'f'.repeat(64);
  sql('fence-conflicting-replay-rejected', ownerOperation + fence(conflicting), { expected: /22023:/ });
  assert.equal(routeState('edge-holds-fenced-same-lineage'), 'hold');
  assert.equal(discover('mobile-holds-fenced-same-lineage').state, 'hold');
  sql('fenced-v1-rejects-legacy', claims(owner, session) + 'select public.rpc_chat_mutation_page();',
    { expected: /PT426: CHAT_CLIENT_UPGRADE_REQUIRED/ });
  sql('fenced-mutation-capture-is-closed', `insert into private.chat_mutation_events(owner_user_id,peer_user_id,message_id)
    select '${owner}','${sender}',id from public.messages where client_message_id='m16-text'
      and receiver_id='${owner}' and sender_id='${sender}';`, { expected: /42501: CHAT_RECOVERY_HOLD/ });
  sql('seal-needs-independent-prerequisites', ownerOperation + action('seal'), { expected: /42501:/ });
  sql('fence-isolates-exact-chat-publication', ownerOperation + 'select private.chat_dr2_isolate_realtime();');
  assert.equal(sql('realtime-isolation-readback', 'select private.chat_dr2_realtime_isolated();'), 't');
  sql('fence-isolates-direct-service-chat-reads', ownerOperation + `select private.chat_dr2_isolate_service_reads('${operation}');`);
  assert.equal(sql('service-chat-read-isolation-readback', 'select private.chat_dr2_service_reads_isolated();'), 't');
  sql('prove-overlapping-role-cannot-self-attest', `grant chat_recovery_attestor to dr2_fixture_operator;`);
  sql('self-attestation-rejected', ownerOperation + attest('authorization', 'b'.repeat(64)), { expected: /42501:/ });
  sql('remove-intentional-test-role-overlap', 'revoke chat_recovery_attestor from dr2_fixture_operator;');
  const kinds = ['authorization', 'archive', 'first_boot', 'workers', 'client', 'transport'];
  kinds.slice(0, 4).forEach((kind, index) => sql('attest-' + kind, attestOperation + attest(kind, String(index + 1).repeat(64))));
  sql('same-evidence-replays-idempotently', attestOperation + attest('authorization', '1'.repeat(64)));
  const sealed = json('controlled-seal', ownerOperation + action('seal'));
  assert.equal(sealed.phase, 'sealed');
  assert.equal(sealed.publicAdmission, false);
  assert.deepEqual(json('seal-replay', ownerOperation + action('seal')), sealed);
  assert.equal(discover('sealed-target-stays-closed').state, 'hold');
  sql('sealed-target-needs-client-and-transport-evidence', ownerOperation + action('prepare'), { expected: /42501:/ });
  kinds.slice(4).forEach((kind, index) => sql('attest-' + kind, attestOperation + attest(kind, String(index + 5).repeat(64))));
  assert.equal(json('scoped-validation-prepared', ownerOperation + action('prepare')).phase, 'validation');
  assert.equal(routeState('legacy-edge-upgrade-required'), 'upgrade_required');
  assert.equal(discover('compatible-recovery-discovery').state, 'recovery_required');
  sql('certification-requires-actual-dr1-permit', ownerOperation + `select private.chat_dr2_certify('${operation}','${operation}');`,
    { expected: /42501: CHAT_RECOVERY_VERIFIED_TRANSCRIPT_REQUIRED/ });
  sql('unattested-owner-holds', claims(owner, session) + `select public.rpc_chat_recovery_step('${generation}','${target}');`,
    { expected: /42501:/ });
  sql('admit-scoped-owner', attestOperation + grantOwner());
  sql('admit-owner-exact-replay', attestOperation + grantOwner());
  assert.equal(sql('one-owner-evidence-audit', `select count(*) from private.chat_dr2_audit where action='owner_admitted';`), '1');
  receipt.cases.push('Exact-plan idempotency, distinct attestor evidence, old-generation legacy hold, actual Realtime catalog isolation, and limited owner validation');

  const recoveryPrefix = claims(owner, session);
  const history = [];
  let step = json('recovery-first-page', recoveryPrefix + `select public.rpc_chat_recovery_step('${generation}','${target}');`);
  while (step.stage !== 'complete') {
    history.push(step);
    assert.ok(history.length < 120);
    step = json('recovery-page-' + history.length, recoveryPrefix + `select public.rpc_chat_recovery_step(
      '${generation}','${target}','${step.recoveryId}','${step.pageAck}');`);
  }
  assert.equal(history.filter((page) => page.stage === 'archive').flatMap((page) => page.events).length, 12);
  const args = [generation, target, step.recoveryId, step.proof].map(safeSql).join(',');
  const live = json('recovery-proof-live-cut', recoveryPrefix + `select public.rpc_chat_recovery_live_step(${args},null);`);
  assert.equal(live.stage, 'live_idle');
  const snapshots = [];
  let snapshot = json('recovery-first-snapshot', recoveryPrefix + `select public.rpc_chat_recovery_snapshot_page(${args},null);`);
  while (snapshot.stage !== 'promotion_ready') {
    snapshots.push(snapshot);
    assert.ok(snapshots.length < 120);
    snapshot = json('recovery-snapshot-' + snapshots.length,
      recoveryPrefix + `select public.rpc_chat_recovery_snapshot_page(${args},'${snapshot.pageAck}');`);
  }
  const { permit, cursor } = snapshot;
  const v2 = `select public.rpc_chat_mutation_page_v2(${[generation, target, permit,cursor].map(safeSql).join(',')});`;
  assert.ok(Array.isArray(json('compatible-v2-feed', recoveryPrefix + v2).events));
  sql('wrong-session-cannot-use-promoted-v2', claims(owner, otherSession) + v2, { expected: /42501:/ });
  sql('foreign-session-cannot-use-owner-v2', claims(owner, outsiderSession) + v2, { expected: /42501:/ });
  const certify = `select private.chat_dr2_certify('${operation}','${permit}');`;
  const certified = json('proof-bound-certify', ownerOperation + certify);
  assert.deepEqual([certified.phase, certified.publicAdmission], ['ready_held', false]);
  assert.deepEqual(json('proof-bound-certify-replay', ownerOperation + certify), certified);
  sql('synthetic-post-certification-event', `insert into private.chat_mutation_events(owner_user_id,peer_user_id,message_id)
    select '${owner}','${sender}',id from public.messages where client_message_id='m16-text'
      and receiver_id='${owner}' and sender_id='${sender}';`);
  const continued = json('post-certification-ordinary-v2-continuation', recoveryPrefix + v2);
  assert.equal(continued.events.length, 1);
  assert.notEqual(continued.nextCursor, cursor);
  const idleV2 = json('ordinary-v2-idle-at-new-cursor', recoveryPrefix + `select public.rpc_chat_mutation_page_v2(
    ${[generation, target, permit, continued.nextCursor].map(safeSql).join(',')});`);
  assert.deepEqual(idleV2.events, []);
  assert.equal(idleV2.nextCursor, continued.nextCursor);
  sql('certify-rejects-older-cut-after-new-event', ownerOperation + certify,
    { expected: /40001: CHAT_RECOVERY_LIVE_CATCHUP_REQUIRED/ });
  receipt.cases.push('Twelve archived owned events, actual D/E and DR1 snapshot/promotion, selected v2 session and auditable ready-held certification');
  save('dr2-owner-authorized-wire.json', { historicalPages: [...history,step], livePages: [live], snapshotPages: snapshots,
    ready: snapshot, ordinaryPages: [continued,idleV2] });

  if (context.runTransports) await context.runTransports({ ...context, permit, cursor, operation,
    expiresAt: expire, evidenceId, ownerOperation, attestOperation, preparedReports: Boolean(context.privileged) });
  if (context.privileged) context.privileged.verifyDr2aPrivileges({ ...context, permit, cursor, operation });
  if (context.runRenewal) await context.runRenewal({ ...context, permit, cursor, operation,
    expiresAt: expire, evidenceId, ownerOperation, attestOperation });
  const held = json('explicit-idempotent-emergency-hold', ownerOperation + action('hold'));
  assert.deepEqual([held.phase, held.publicAdmission], ['held', false]);
  assert.deepEqual(json('emergency-hold-exact-replay', ownerOperation + action('hold')), held);
  assert.equal(routeState('edge-closed-after-hold'), 'hold');
  assert.equal(discover('mobile-closed-after-hold').state, 'hold');
  sql('previous-v2-request-rejected-after-hold', recoveryPrefix + v2, { expected: /42501:/ });
  assert.equal(sql('audit-actions-are-paired-with-real-transitions', `select count(*) from private.chat_dr2_audit
    where action in ('fenced','sealed','validation','ready_held','held');`), '5');
  receipt.cases.push('Atomic emergency hold closes prepared, previously promoted clients and preserves single-transition audit rows');
}

function main() {
  const verifyContainment = process.argv.includes('--containment');
  const privileged = verifyContainment ? require('./lib/chat-dr2a-privileged-fixture.cjs') : null;
  const migrations = verifyContainment ? [...activationMigrations, containmentMigration] : activationMigrations;
  const frozen = fs.readFileSync(path.join(__dirname, historyHarness), 'utf8');
  assert.equal(createHash('sha256').update(frozen).digest('hex'), pinnedHistoryHarness);
  let source = replaceOne(frozen, "const evidence = '.tmp/chat-m1-12d-authorized-recovery-contract';", "const evidence = '.tmp/chat-dr2-activation';");
  source = replaceOne(source, "const fixture = 'betweener-chat-m112d-' + randomBytes(6).toString('hex');",
    "const fixture = 'betweener-chat-dr2-' + randomBytes(6).toString('hex');");
  source = replaceOne(source, "const db = 'chat_m112d_synthetic_only';", "const db = 'chat_dr2_synthetic_only';");
  const install = "  sql('install-authorized-recovery-migration', migration, { saveOutput: true });";
  const fixtureEnd = source.indexOf('\n}\n\nfunction authorizeFixture()', source.indexOf(install));
  assert.ok(fixtureEnd > 0);
  source = source.slice(0, source.indexOf(install) + install.length) + `
  receipt.dr2Migrations = [];
  for (const file of ${JSON.stringify(migrations)}) {
    const bytes = read('supabase/migrations/' + file);
    receipt.dr2Migrations.push({ file, sha256: sha256(bytes) });
    sql('install-' + file, bytes, { saveOutput: true });
  }
  sql('fixture-auth-sessions', \`insert into auth.sessions(id,user_id,created_at,updated_at,not_after) values
    ('\${session}', '\${owner}', now(),now(),now()+interval '1 hour'),
    ('\${otherSession}', '\${owner}', now(),now(),now()+interval '1 hour'),
    ('\${outsiderSession}', '\${outsider}', now(),now(),now()+interval '1 hour'),
    ('\${expiredSession}', '\${owner}', now(),now(),now()-interval '1 hour');\`);` + source.slice(fixtureEnd);
  source = replaceOne(source, '    authorizeFixture();\n    expectPermissions();\n    await checkProtocol();', `    await controlledActivation({
      sql, claims, safeSql, owner, sender, session, otherSession, outsider, outsiderSession, expiredSession,
      generation, target, evidenceId, pinnedArchiveSha, withOpenWriter, receipt, save, runTransports, runRenewal, privileged,
    });
    receipt.syntheticControlledSeal = true;`);
  const runRenewal = process.argv.includes('--renewal') ? require('./lib/chat-dr2-renewal-fixture.cjs').verifyDr2Renewal : null;
  const runTransports = process.argv.includes('--transport') ? require('./lib/chat-dr2-transport-fixture.cjs').verifyDr2Transports : null;
  compileFunction(source, ['require', '__dirname', 'controlledActivation', 'runRenewal', 'runTransports', 'privileged'],
    { filename: path.join(__dirname, historyHarness) })(require, __dirname, controlledActivation, runRenewal, runTransports, privileged);
}

main();
