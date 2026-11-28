/* global __dirname, __filename */
// Package 1 certification uses only the retained synthetic Package B archive.
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const fromRoot = (file) => path.join(root, file);
const evidence = '.tmp/chat-m1-12-mutation-feed-restore-safety';
const packageB = '.tmp/chat-package-b-local-recovery-rehearsal';
const archiveRun = packageB + '/verified-harness-retry';
const roleRun = packageB + '/approved-destination-restore';
const archivePath = fromRoot(archiveRun + '/synthetic-recovery.dump');
const name = 'betweener-chat-m112b-' + randomBytes(6).toString('hex');
const output = fromRoot('.tmp/chat-m1-12b-server-recovery-generation/' + name);
const image = 'sha256:4a4ed8cb814876a1726eb389ddfe2b1c3459e998e0468f0ac6b58aef45e8ebd9';
const archiveHash = 'e7e21bb6f8df3940f27b94924cf3da61bc8565ae1bca7b69a1bf08ff0c1944c3';
const bootstrap = 'supabase_admin';
const socket = '/pbr';
const reloadedSocket = '/pbr/reloaded-socket';
const bindir = '/nix/var/nix/profiles/default/bin';
const fixtureDb = 'chat_package_b_recovery';
const generationDb = 'chat_generation_recovery';
const sender = 'e0110000-0000-4000-8000-000000000001';
const generation = 'b0400000-0000-4000-8000-000000000004';
const target = 'b0400000-0000-4000-8000-000000000005';
const operation = 'b0400000-0000-4000-8000-000000000006';
const conflictingGeneration = 'b0400000-0000-4000-8000-000000000007';
const conflictingTarget = 'b0400000-0000-4000-8000-000000000008';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readJson = (file) => JSON.parse(fs.readFileSync(fromRoot(file), 'utf8'));
const sourceRun = readJson(archiveRun + '/execution-receipt.json');
const sourceEvidence = readJson(archiveRun + '/source-snapshot.json');
const priorRestore = readJson(roleRun + '/execution-receipt.json');
const migrations = readJson(evidence + '/artifact-inventory.json').migrations;
const retained = [readJson(evidence + '/archive-fixture-isolation.json').id, ...Object.values(sourceRun.containers)];
const receipt = { fixture: name, beganUTC: new Date().toISOString(), network: 'none', hostedRequests: 0,
  providerUSD: 0, usesRetainedContainers: false, archiveWrites: 0, restores: 0, steps: [], cases: [],
  runnerSha256: digest(fs.readFileSync(__filename)) };
let id;

function save(file, content) {
  fs.writeFileSync(path.join(output, file), typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n',
    { flag: 'wx' });
}

function run(label, args, { input, timeout = 30000, saveOutput = false, expectedError } = {}) {
  const step = { label, args: ['docker', ...args], utc: new Date().toISOString() };
  receipt.steps.push(step);
  const started = Date.now();
  const result = spawnSync('docker', args, { input, timeout, maxBuffer: 20 * 1024 ** 2 });
  step.elapsedMs = Date.now() - started;
  step.exitCode = result.status;
  const stdout = result.stdout?.toString('utf8') ?? '';
  const stderr = result.stderr?.toString('utf8') ?? '';
  if (saveOutput || result.status !== 0) {
    step.log = label + '.log';
    save(step.log, stdout + stderr);
  }
  if (expectedError) {
    assert.notEqual(result.status, 0, label);
    assert.match(stderr, expectedError, label);
    step.expectedRejection = true;
  } else {
    assert.equal(result.status, 0, `${label}: ${result.error?.message ?? stderr}`);
  }
  return result.stdout;
}

const op = (label, args, options) => run(label, ['--context', 'desktop-linux', ...args], options);
const text = (label, args, options) => op(label, args, options).toString('utf8').trim();
function pgTool(container, tool) {
  assert.ok(id && container === id && !retained.includes(container));
  assert.match(tool, /^[a-z_]+$/);
  return bindir + '/' + tool;
}

function psqlArgs(container, { user = bootstrap, database = fixtureDb, transaction = false, socketDir = socket } = {}) {
  assert.ok([socket,reloadedSocket].includes(socketDir));
  return ['exec', '-i', container, pgTool(container, 'psql'), '-h', socketDir, '-U', user, '-d', database,
    '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', ...(transaction ? ['--single-transaction'] : []), '-f', '-'];
}

const psql = (container, label, sql, options = {}) => text(label, psqlArgs(container, options), { ...options, input: sql });
const sql = (label, command, options) => psql(id, label, command, options);
const readback = require(fromRoot(evidence + '/source-readback.cjs'))({ psql, op, pgTool, socket, bootstrap, db: fixtureDb });
const recipient = readback.receiver;
const outsider = readback.outsider;
const auth = (owner) => readback.syntheticAuth(owner);
const reader = (owner) => auth(owner).replace('set role authenticated;', 'set role chat_recovery_reader;');
const recoverySql = (label, command, options) => sql(label, command, { database: generationDb, ...options });
const literal = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const pageV1 = (label, owner, xid = '0', eventId = '0', limit = 200) => JSON.parse(sql(label, auth(owner) +
  `\nselect public.rpc_chat_mutation_page(${literal(xid)},${literal(eventId)},${limit});`));
const captureBoundary = (label, owner = recipient, gen = generation) => recoverySql(label, reader(owner) +
  `\nselect private.chat_recovery_capture_live_boundary(${literal(gen)});`);

function pageV2(label, { owner = recipient, gen = generation, cursor, stop = null, limit = 200, expectedError } = {}) {
  const result = recoverySql(label, reader(owner) + `\nselect private.chat_recovery_mutation_page(${literal(gen)},${literal(cursor)},` +
    `${stop === null ? 'null' : literal(stop)},${limit});`, { expectedError });
  return expectedError ? undefined : JSON.parse(result);
}

function eventRows(label, { archived = false, database = fixtureDb, owner = recipient } = {}) {
  return JSON.parse(sql(label, `
    select coalesce(jsonb_agg(jsonb_build_object('txid', e.write_xid::text, 'eventId',e.event_id::text,
      'messageId',e.message_id,'peerId',e.peer_user_id) order by e.write_xid,e.event_id), '[]'::jsonb)
    from private.chat_mutation_events e where e.owner_user_id=${literal(owner)}::uuid ${archived ? '' : `and e.event_id>${sourceEvidence.eventSequence[0]}`}
      and (e.visibility_change or not exists(select 1 from public.message_hides h
        where h.user_id=e.owner_user_id and h.message_id=e.message_id));`, { database }));
}

const seen = (clientId) => `select public.rpc_chat_record_private_seen('${sender}'::uuid,
  array(select id from public.messages where client_message_id=${literal(clientId)}
    and sender_id='${sender}'::uuid and receiver_id='${recipient}'::uuid));`;
const receiptSql = `select jsonb_build_array(recipient_delivered_at,recipient_read_at) from public.messages
  where client_message_id='m16-text' and receiver_id='${recipient}'::uuid;`;
const copyEvent = ({ txid, eventId, peerId, messageId }) => ({ txid, eventId, peerId, messageId });
const key = (event) => event.txid + ':' + event.eventId;
const passed = (label) => receipt.cases.push(label);

function startFixture() {
  assert.equal(os.hostname().toLowerCase(), 'kaakyire-pc1');
  assert.ok(!process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT);
  assert.equal(run('verify-local-context', ['context','inspect','desktop-linux','--format','{{.Endpoints.docker.Host}}'])
    .toString().trim(), 'npipe:////./pipe/dockerDesktopLinuxEngine');
  const bootstrapBody = fs.readFileSync(fromRoot(archiveRun + '/planned-bootstrap.sh'), 'utf8');
  assert.equal(digest(bootstrapBody), 'ef0c7f4979a084087e825a4325974ff7d53a57af166aebdd288999cf0880cd3b');
  assert.equal(text('name-free', ['container','ls','--all','--filter','name=^/'+name+'$','--format','{{.ID}}']), '');
  assert.equal(text('verify-cached-image', ['image','inspect','--format','{{.Id}}',image]), image);
  assert.equal(text('verify-no-image-volumes', ['image','inspect','--format','{{json .Config.Volumes}}',image]), 'null');
  id = text('start-new-disposable-fixture', ['run','-d','--pull=never','--network=none','--name',name,
    '--cpus=1','--memory=1g','--memory-swap=1g','--pids-limit=128','--read-only','--no-healthcheck','--log-driver=local',
    '--log-opt','max-size=4m','--log-opt','max-file=1','--log-opt','compress=false',
    '--tmpfs','/pbr:rw,nosuid,nodev,size=1536m,mode=1777','--user','postgres','--entrypoint','/bin/sh',image,'-ec',bootstrapBody]);
  assert.match(id, /^[a-f0-9]{64}$/);
  assert.ok(!retained.includes(id));
  receipt.container = id;
  const state = JSON.parse(text('verify-new-container-isolation', ['container','inspect','--format',
    '{"name":{{json .Name}},"id":{{json .Id}},"image":{{json .Image}},"network":{{json .HostConfig.NetworkMode}},"ports":{{json .HostConfig.PortBindings}},"mounts":{{json .Mounts}},"networks":{{json .NetworkSettings.Networks}}}', id]));
  assert.equal(state.name, '/' + name);
  assert.equal(state.id, id);
  assert.equal(state.image, image);
  assert.equal(state.network, 'none');
  assert.deepEqual(state.ports, {});
  assert.deepEqual(state.mounts, []);
  assert.deepEqual(Object.keys(state.networks), ['none']);
  assert.ok(!state.networks.none.IPAddress && !state.networks.none.GlobalIPv6Address);
  save('fixture-isolation.json', state);
  assert.equal(text('unix-socket-ready', ['exec',id,'/bin/sh','-ec',
    'n=0; until test -s /pbr/verified-bindir; do n=$((n+1)); test "$n" -lt 30; sleep 1; done\n' +
    'dir=$(cat /pbr/verified-bindir); until "$dir/pg_isready" -q -h /pbr -U supabase_admin -d postgres; do n=$((n+1)); test "$n" -lt 30; sleep 1; done\n' +
    'printf "%s\\n" "$dir"'], { timeout: 34000 }), bindir);
  assert.equal(sql('socket-only-empty-target', `select inet_server_addr() is null and current_setting('listen_addresses')=''
    and current_setting('pg_net.database_name')='pbr_external_calls_disabled' and not exists (
      select 1 from pg_database where datname in ('pbr_external_calls_disabled','${fixtureDb}','chat_generation_recovery'));`,
  { database: 'postgres' }), 't');
}

function restore(label, database, archive) {
  assert.ok([fixtureDb,generationDb].includes(database));
  sql(label + '-create', `CREATE DATABASE ${database} WITH OWNER postgres
    TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER libc LOCALE 'C';`, { database: 'postgres' });
  receipt.restores++;
  op(label + '-restore', ['exec','-i',id,pgTool(id,'pg_restore'),'-h',socket,'-U',bootstrap,'-d',database,
    '--exit-on-error','--single-transaction','--no-tablespaces'], { input: archive, timeout: 180000 });
}

function legacyCounterexample(archive) {
  restore('legacy-destination', fixtureDb, archive);
  receipt.synthetic = readback.proveSynthetic(id, 'verify-restored-data-is-synthetic-and-offline');
  assert.deepEqual(readback.snapshot(id), sourceEvidence);
  assert.deepEqual(readback.authority(id), sourceRun.sourceAuthority);
  assert.equal(digest(readback.dumpSchema(id)), sourceRun.sourceIdentity.schemaSha256);
  const archived = eventRows('original-archived-event-rows', { archived: true });
  const tail = archived.at(-1);
  const snapshotXmin = sql('original-horizon', 'select pg_snapshot_xmin(pg_current_snapshot())::text;');
  assert.equal(archived.length, 12);
  assert.equal(snapshotXmin, '741');
  assert.equal(key(tail), '13337:63');
  const originalPage = pageV1('legacy-archive-invisible', recipient);
  assert.deepEqual(originalPage, { events: [], hasMore: false });
  const prior = sql('original-public-receipts', auth(recipient) + '\n' + receiptSql);
  assert.deepEqual(JSON.parse(prior).map(v => typeof v), ['string', 'string']);
  assert.equal(sql('original-native-private-seen', auth(recipient) + '\n' + seen('m16-text')), '1');
  const native = eventRows('original-native-event').at(-1);
  assert.equal(key(native), '741:64');
  assert.deepEqual(pageV1('legacy-sees-native-from-zero', recipient).events, [native]);
  assert.deepEqual(pageV1('legacy-cursor-silently-skips-native', recipient, tail.txid, tail.eventId), originalPage);
  assert.equal(pageV1('legacy-outsider-anchor-rejected', outsider, tail.txid, tail.eventId).resetRequired, true);
  assert.equal(sql('original-receipts-unchanged', auth(recipient) + '\n' + receiptSql), prior);
  receipt.legacy = { snapshotXmin, originalPage, archived, oldCursor: key(tail), native, skippedAuthorizedEvents: 1 };
  passed('Exact archived 0/12 and old 13337:63 cursor skipping committed 741:64 reproduced');
}

function discover(label, owner = recipient, options) {
  return JSON.parse(recoverySql(label, auth(owner) + '\nselect public.rpc_chat_recovery_generation();', options));
}

function startReplay(label, owner = recipient) {
  return JSON.parse(recoverySql(label, reader(owner) + `\nselect private.chat_recovery_start(${literal(generation)});`));
}

function activation({ before, archiveSize, newGeneration = generation, newTarget = target, maxEventId } = {}) {
  return `select private.chat_activate_recovery_generation(${literal(operation)},${literal(before.generationId)},` +
    `${literal(newGeneration)},${literal(before.targetId)},${literal(newTarget)},${literal(archiveHash)},${archiveSize},${maxEventId});`;
}

function assertEventShape(event) {
  assert.deepEqual(Object.keys(event).sort(), ['eventId','kind','messageId','peerId','segment','txid']);
  assert.match(event.segment, /^[1-9][0-9]*$/);
  assert.match(event.txid, /^[1-9][0-9]*$/);
  assert.match(event.eventId, /^[1-9][0-9]*$/);
  assert.ok(['invalidate','remove'].includes(event.kind));
  if (event.kind === 'remove') assert.equal(event.peerId, null);
}

function hideMessage(clientId) {
  return auth(recipient) + `
    insert into public.message_hides(message_id,user_id,peer_id)
    select id, '${recipient}', '${sender}' from public.messages
    where sender_id='${sender}' and receiver_id='${recipient}' and client_message_id=${literal(clientId)}
    returning message_id;`;
}

async function withOpenWriter(label, command, action, settle = 'rollback') {
  assert.ok(['commit','rollback'].includes(settle));
  const args = ['--context','desktop-linux', ...psqlArgs(id, { database: generationDb })];
  const step = { label, args: ['docker', ...args], utc: new Date().toISOString(), settle, input: command };
  receipt.steps.push(step);
  const started = Date.now();
  const child = spawn('docker', args);
  let stdout = '';
  let stderr = '';
  const exited = new Promise((resolve) => {
    child.once('close', (code) => resolve(code));
    child.once('error', (error) => { stderr += error.message; resolve(null); });
  });
  child.stderr.setEncoding('utf8').on('data', (data) => { stderr += data; });
  child.stdout.setEncoding('utf8').on('data', (data) => { stdout += data; });
  const marker = 'PACKAGE_B_WRITER_READY';
  const ready = new Promise((resolve, reject) => {
    child.stdout.on('data', () => { if (stdout.includes(marker)) resolve(); });
    void exited.then((code) => reject(new Error(`Writer ${label} exited ${code} before barrier: ${stderr}`)));
  });
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => { child.kill(); reject(new Error(`Writer ${label} exceeded 20-second barrier deadline`)); }, 20000);
  });
  child.stdin.on('error', (error) => { stderr += error.message; });
  child.stdin.write(`begin;\n${command}\n\\echo ${marker}\n`);
  try {
    await Promise.race([ready, deadline]);
    const queryResults = stdout.split(/\r?\n/).filter((line) => line && line !== marker);
    await action(queryResults);
  } finally {
    child.stdin.end(`${settle};\n`);
    try {
      step.exitCode = await Promise.race([exited, deadline]);
      assert.equal(step.exitCode, 0, `Writer ${label}: ${stderr}`);
    } finally {
      clearTimeout(timer);
      step.elapsedMs = Date.now() - started;
      step.log = label + '.log';
      save(step.log, stdout + stderr);
    }
  }
}

async function certifyRecovery(archive, newMigrationSql) {
  restore('recoverable-destination', generationDb, archive);
  const archiveEvents = eventRows('recoverable-original-archived-rows', { archived: true, database: generationDb });
  assert.deepEqual(archiveEvents, receipt.legacy.archived);
  const [archiveSize, maxEventId] = JSON.parse(recoverySql('measure-closed-archive-boundary',
    'select jsonb_build_array(count(*),max(event_id)) from private.chat_mutation_events;'));
  assert.deepEqual([archiveSize,maxEventId], [sourceEvidence.data['private.chat_mutation_events'][0], sourceEvidence.eventSequence[0]]);
  recoverySql('install-forward-only-generation-migration', newMigrationSql, { saveOutput: true });
  const before = discover('authenticated-generation-discovery-before-seal');
  assert.match(before.generationId, /^[a-f0-9-]{36}$/);
  assert.match(before.targetId, /^[a-f0-9-]{36}$/);
  assert.equal(before.recoveryRequired, false);
  assert.equal(recoverySql('normal-v1-page-contract', auth(recipient) + '\nselect public.rpc_chat_mutation_page();'),
    '{"events": [], "hasMore": false}');
  passed('Post-migration pre-seal discovery and v1 RPC contract remain available');

  const rotate = activation({ before, archiveSize, maxEventId });
  recoverySql('authenticated-cannot-rotate-generation', auth(recipient) + '\n' + rotate, { expectedError: /42501:/ });
  recoverySql('service-role-cannot-rotate-generation', 'set role service_role;\n' + rotate, { expectedError: /42501:/ });
  recoverySql('anonymous-cannot-discover-generation', 'set role anon; select public.rpc_chat_recovery_generation();', { expectedError: /42501:/ });
  recoverySql('authenticated-empty-actor-cannot-discover', auth('') + '\nselect public.rpc_chat_recovery_generation();', { expectedError: /42501:/ });
  recoverySql('nonexistent-authenticated-actor-cannot-discover', auth('e0110000-0000-4000-8000-000000000099') +
    '\nselect public.rpc_chat_recovery_generation();', { expectedError: /42501: CHAT_RECOVERY_AUTH_REQUIRED/ });
  recoverySql('authenticated-cannot-directly-replay', auth(recipient) + `\nselect private.chat_recovery_start('${before.generationId}');`,
    { expectedError: /42501:/ });
  assert.equal(recoverySql('private-generation-role-shape', `select bool_and(not rolcanlogin and not rolsuper
    and not rolbypassrls and not rolcreaterole and not rolcreatedb and not rolreplication)
    and count(*)=2 from pg_roles where rolname in ('chat_recovery_reader','chat_recovery_operator');`), 't');
  assert.equal(recoverySql('private-generation-catalog-rls-and-grants', `select count(*)=15 and bool_and(class.relrowsecurity
    and not has_table_privilege(actor.role_name,class.oid,'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'))
    from pg_class class cross join (values ('anon'),('authenticated'),('service_role'),
      ('chat_recovery_reader'),('chat_recovery_operator')) as actor(role_name)
    where class.oid in ('private.chat_feed_generations'::regclass,'private.chat_feed_state'::regclass,
      'private.chat_mutation_events'::regclass);`), 't');
  passed('Generation discovery and operation privileges separate authenticated, service, anonymous, and dedicated roles');

  const operator = 'set role chat_recovery_operator;\n';
  await withOpenWriter('preseal-mutation-event-writer-lock', 'lock table private.chat_mutation_events in row exclusive mode;', () => {
    recoverySql('seal-refuses-while-writer-open', operator + rotate, { expectedError: /55P03:/ });
  });
  assert.deepEqual(discover('discovery-after-contended-seal'), before);
  const activated = JSON.parse(recoverySql('seal-verified-restored-table', operator + rotate));
  const after = discover('authenticated-discovery-after-real-seal');
  assert.equal(activated.generationId, generation);
  assert.equal(activated.targetId, target);
  assert.notEqual(after.generationId, before.generationId);
  assert.notEqual(after.targetId, before.targetId);
  assert.equal(after.generationId, activated.generationId);
  assert.equal(after.targetId, activated.targetId);
  assert.equal(after.recoveryRequired, true);
  assert.equal(recoverySql('verify-auditable-activation-record', `select count(*)=1 from private.chat_feed_generations
    where operation_id='${operation}' and generation_id='${generation}' and target_id='${target}'
      and predecessor_id='${before.generationId}' and archive_sha256='${archiveHash}'
      and archived_event_count=${archiveSize} and archived_max_event_id=${maxEventId}
      and activated_by='${bootstrap}'::name and activated_at is not null;`), 't');
  assert.deepEqual(JSON.parse(recoverySql('repeat-same-operation-idempotent', operator + rotate)), activated);
  recoverySql('same-operation-different-generation-denied', operator + activation({ before, archiveSize, maxEventId,
    newGeneration: conflictingGeneration, newTarget: conflictingTarget }), { expectedError: /ERROR:/ });
  assert.deepEqual(discover('generation-unchanged-after-conflict'), after);
  passed('Real rotation seals the verified archive, refuses a concurrent writer, and binds idempotent audited identity');

  for (const [label, cursorArgs] of [['old-anchor-refused', "'13337','63',100"], ['legacy-zero-refused', '']]) {
    recoverySql(label, auth(recipient) + `\nselect public.rpc_chat_mutation_page(${cursorArgs});`,
      { expectedError: /42501: CHAT_CLIENT_UPGRADE_REQUIRED/ });
  }
  const lease = startReplay('open-owner-bootstrap');
  assert.ok(lease.archiveCursor && lease.startLiveCursor && lease.archiveCursor !== lease.startLiveCursor);
  pageV2('old-generation-rejected-before-resume', { cursor: lease.archiveCursor, gen: before.generationId,
    expectedError: /22023: CHAT_GENERATION_MISMATCH/ });
  pageV2('unknown-generation-rejected', { cursor: lease.archiveCursor, gen: conflictingGeneration,
    expectedError: /22023: CHAT_GENERATION_MISMATCH/ });
  pageV2('owner-cursor-cannot-be-reused-by-outsider', { cursor: lease.archiveCursor, owner: outsider,
    expectedError: /22023: CHAT_INVALID_RECOVERY_CURSOR/ });
  pageV2('changed-cursor-rejected', { cursor: lease.archiveCursor + 'x', expectedError: /22023: CHAT_INVALID_RECOVERY_CURSOR/ });
  const staleNumericCursor = '13337:63';
  pageV2('legacy-numeric-is-not-a-v2-checkpoint', { cursor: staleNumericCursor, expectedError: /22023: CHAT_INVALID_RECOVERY_CURSOR/ });
  assert.deepEqual(pageV2('outsider-own-archive-empty', { owner: outsider, cursor: startReplay('open-outsider-bootstrap', outsider).archiveCursor }).events, []);
  passed('Real rotation refuses both v1 entry cursors and v2 unknown, tampered, numeric, and wrong-owner scope');

  const first = pageV2('archive-first-page', { cursor: lease.archiveCursor, limit: 2 });
  assert.equal(first.hasMore, true);
  assert.equal(first.events.length, 2);
  assert.ok(first.nextCursor);
  const resumed = pageV2('archive-resume-on-another-connection', { cursor: first.nextCursor, limit: 2 });
  const replayed = pageV2('lost-archive-response-replayed', { cursor: first.nextCursor, limit: 2 });
  assert.deepEqual(replayed.events, resumed.events);
  const archived = [...first.events, ...resumed.events];
  let page = resumed;
  for (let pageNumber = 3; page.hasMore; pageNumber++) {
    assert.ok(pageNumber <= archiveEvents.length);
    assert.ok(page.nextCursor);
    page = pageV2(`archive-page-${pageNumber}`, { cursor: page.nextCursor, limit: 2 });
    archived.push(...page.events);
  }
  assert.equal(page.complete, true);
  archived.forEach(assertEventShape);
  const tuple = ({ txid, eventId, messageId }) => ({ txid, eventId, messageId });
  assert.deepEqual(archived.map(tuple), archiveEvents.map(tuple));
  for (const [index, event] of archived.entries()) {
    if (event.kind === 'invalidate') assert.equal(event.peerId, archiveEvents[index].peerId);
  }
  assert.equal(new Set(archived.map(key)).size, archiveEvents.length);
  assert.equal(new Set(archived.map(({ segment }) => segment)).size, 1);
  assert.notEqual(String(activated.activeSegment), archived[0].segment);
  passed('Twelve exact sealed events replay with deterministic pages, harmless repeat and no source XID rewrite');

  const restoredCanonical = JSON.parse(recoverySql('canonical-edit-tombstone-reaction-receipt', auth(recipient) + `
    select jsonb_build_object('edited', edited.text='Edited while offline',
      'receipt', edited.recipient_delivered_at is not null and edited.recipient_read_at is not null,
      'tombstone', removed.deleted_for_all, 'tombstoneId', removed.id, 'reaction', exists(select 1 from public.message_reactions r
       where r.message_id=edited.id and r.user_id='${sender}' and r.emoji='👍'))
    from public.messages edited cross join public.messages removed
    where edited.client_message_id='m16-text' and removed.client_message_id='m16-photo';`));
  const { tombstoneId, ...canonical } = restoredCanonical;
  assert.deepEqual(canonical, { edited: true, receipt: true, tombstone: true, reaction: true });
  const tombstoneEvents = archived.filter((event) => event.messageId === tombstoneId);
  assert.ok(tombstoneEvents.length > 0);
  assert.ok(tombstoneEvents.every((event) => event.kind === 'remove' && event.peerId === null));
  const priorReceipt = recoverySql('recovered-public-receipts', auth(recipient) + '\n' + receiptSql);
  assert.equal(recoverySql('postseal-authenticated-private-seen', auth(recipient) + '\n' + seen('m16-text')), '1');
  assert.equal(recoverySql('postseal-duplicate-private-seen', auth(recipient) + '\n' + seen('m16-text')), '0');
  assert.equal(recoverySql('postseal-public-receipts-unchanged', auth(recipient) + '\n' + receiptSql), priorReceipt);
  const [native] = eventRows('postseal-native-row', { database: generationDb });
  assert.equal(native.eventId, '64');
  assert.ok(BigInt(native.txid) < BigInt(archiveEvents.at(-1).txid));
  const stop = captureBoundary('capture-finite-live-stop');
  const live = pageV2('postseal-live-finite-page', { cursor: lease.startLiveCursor, stop });
  assert.equal(live.complete, true);
  assert.equal(live.hasMore, false);
  assert.ok(live.resumeCursor);
  live.events.forEach(assertEventShape);
  assert.deepEqual(live.events.map(copyEvent), [native]);
  assert.equal(live.events[0].segment, String(activated.activeSegment));
  const archivedAgain = pageV2('postseal-archive-excludes-live-row', { cursor: lease.archiveCursor });
  assert.deepEqual(archivedAgain.events, archived);
  passed('Canonical edit, tombstone, reaction and receipt survive; new valid event moves in live scope only');

  let earlyId;
  let lateId;
  await withOpenWriter('long-running-live-writer', hideMessage('m16-text'), (results) => {
    [earlyId] = results;
    assert.match(earlyId, /^[a-f0-9-]{36}$/);
    const late = recoverySql('later-live-writer-commits-first', auth(recipient) + `
      select id from public.messages where client_message_id='m16-unproven-history';
      ${seen('m16-unproven-history')}`).split(/\r?\n/);
    [lateId] = late;
    assert.equal(late[1], '1');
    assert.match(lateId, /^[a-f0-9-]{36}$/);
    assert.notEqual(lateId, earlyId);
    const held = pageV2('snapshot-holds-later-and-uncommitted-event', { cursor: live.resumeCursor });
    assert.deepEqual(held.events, []);
  }, 'commit');
  const released = pageV2('snapshot-releases-ordered-writers', { cursor: live.resumeCursor });
  assert.deepEqual(released.events.map(({ messageId }) => messageId), [earlyId,lateId]);
  assert.deepEqual(released.events.map(({ kind }) => kind), ['remove','invalidate']);
  assert.ok(BigInt(released.events[0].txid) < BigInt(released.events[1].txid));
  let rolledBackId;
  await withOpenWriter('rolled-back-live-writer', hideMessage('m16-unproven-history'), (results) => {
    [rolledBackId] = results;
    assert.equal(rolledBackId, lateId);
    assert.deepEqual(pageV2('rolled-back-row-invisible-before-settlement', { cursor: released.nextCursor }).events, []);
  });
  assert.deepEqual(pageV2('rolled-back-row-never-replayed', { cursor: released.nextCursor }).events, []);
  assert.equal(recoverySql('rolled-back-owner-hide-absent', `select count(*) from public.message_hides
    where (message_id,user_id)=(${literal(rolledBackId)},'${recipient}');`), '0');
  assert.equal(recoverySql('owner-hide-preserves-other-participant', auth(sender) + `\nselect count(*) from public.messages
    where id=${literal(earlyId)};`), '1');
  const redact = (event) => event.messageId === earlyId ? { ...event, peerId: null, kind: 'remove' } : event;
  const archiveWithHide = pageV2('archive-re-evaluates-current-owner-hide', { cursor: lease.archiveCursor }).events;
  assert.deepEqual(archiveWithHide, archived.map(redact));
  passed('Uncommitted and rolled-back writes stay invisible; commits resume in stable live XID order');

  receipt.recovery = { archiveSize, maxEventId, before, after, activated, native, archivedReturned: archived.length,
    archivedFirst: key(archived[0]), archivedTail: key(archived.at(-1)), liveConcurrentEvents: released.events.map(key),
    originalArchiveAndNativeSeparated: true, invalidationHasNoContent: true, canonical: restoredCanonical };
  return { active: after, archive: archiveWithHide, live: [...live.events,...released.events].map(redact), previousCursor: released.nextCursor };
}

function certifySecondCluster(roles, { active, archive, live, previousCursor }) {
  const newGeneration = 'b0400000-0000-4000-8000-000000000011';
  const newTarget = 'b0400000-0000-4000-8000-000000000012';
  const newOperation = 'b0400000-0000-4000-8000-000000000013';
  const pathname = '/pbr/reloaded-data';
  const cluster = { socketDir: reloadedSocket };
  const execute = (label, command, options) => recoverySql(label, command, { ...cluster, ...options });
  const lineage = 'select system_identifier::text from pg_control_system();';
  const sourceLineage = recoverySql('read-source-postgresql-lineage', lineage);
  const selectInventory = 'select jsonb_build_array(count(*),max(event_id)) from private.chat_mutation_events;';
  const originalInventory = JSON.parse(recoverySql('inventory-source-versioned-archive', selectInventory));
  const dump = op('create-ephemeral-synthetic-versioned-archive', ['exec',id,pgTool(id,'pg_dump'),'-h',socket,
    '-U',bootstrap,'-d',generationDb,'-Fc','--no-publications','--no-subscriptions'], { timeout: 90000 });
  const dumpHash = digest(dump);
  assert.ok(dump.length > 0);
  op('init-distinct-local-lineage', ['exec',id,'/bin/sh','-ec',`umask 077
    test "$(cat /pbr/verified-bindir)" = '${bindir}'
    test ! -e '${pathname}' && test ! -e '${reloadedSocket}'
    mkdir '${reloadedSocket}'
    '${bindir}/initdb' -D '${pathname}' -U '${bootstrap}' --auth-local=trust --auth-host=reject --no-sync --locale=C -E UTF8
    '${bindir}/pg_ctl' -D '${pathname}' -l /pbr/reloaded-postgres.log -w -t 25 ` +
    `-o '-c listen_addresses= -c unix_socket_directories=${reloadedSocket} -c shared_buffers=32MB ` +
    `-c shared_preload_libraries=pg_net,pg_stat_statements -c pg_net.database_name=pbr_external_calls_disabled' start`],
    { saveOutput: true, timeout: 55000 });
  try {
    const reloadedLineage = execute('read-target-postgresql-lineage', lineage, { database: 'postgres' });
    assert.notEqual(reloadedLineage, sourceLineage);
    assert.equal(execute('reloaded-cluster-socket-only', `select inet_server_addr() is null and current_setting('listen_addresses')=''
      and current_setting('pg_net.database_name')='pbr_external_calls_disabled';`, { database: 'postgres' }), 't');
    execute('reloaded-cluster-synthetic-roles', roles + `
      create role chat_recovery_operator nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
      create role chat_recovery_reader nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;`,
    { database: 'postgres', transaction: true });
    execute('reloaded-cluster-create-database', `create database ${generationDb} with owner postgres
      template template0 encoding 'UTF8' locale_provider libc locale 'C';`, { database: 'postgres' });
    receipt.restores++;
    op('restore-versioned-database-into-new-cluster', ['exec','-i',id,pgTool(id,'pg_restore'),'-h',reloadedSocket,
      '-U',bootstrap,'-d',generationDb,'--exit-on-error','--single-transaction','--no-tablespaces'], { input: dump, timeout: 180000 });
    assert.deepEqual(JSON.parse(execute('reloaded-closed-inventory', selectInventory)), originalInventory);
    assert.deepEqual(discover('reloaded-discovery-holds-before-activation', recipient, cluster), { state: 'hold', recoveryRequired: true });
    execute('reloaded-v1-holds-before-activation', auth(recipient) + '\nselect public.rpc_chat_mutation_page();',
      { expectedError: /42501: CHAT_CLIENT_UPGRADE_REQUIRED/ });
    execute('reloaded-v2-holds-before-activation', reader(recipient) + `\nselect private.chat_recovery_mutation_page(
      ${literal(active.generationId)},${literal(previousCursor)});`, { expectedError: /42501: CHAT_RECOVERY_HOLD/ });
    execute('reloaded-writer-holds-before-activation', hideMessage('m16-unproven-history'),
      { expectedError: /42501: CHAT_RECOVERY_HOLD/ });
    assert.deepEqual(JSON.parse(execute('held-writer-leaves-event-inventory-unchanged', selectInventory)), originalInventory);
    const sealed = JSON.parse(execute('reloaded-privileged-activate-next-generation', `set role chat_recovery_operator;
      select private.chat_activate_recovery_generation(${literal(newOperation)},${literal(active.generationId)},
      ${literal(newGeneration)},${literal(active.targetId)},${literal(newTarget)},${literal(dumpHash)},${originalInventory[0]},${originalInventory[1]});`));
    assert.deepEqual(sealed, { generationId: newGeneration, targetId: newTarget, activeSegment: '3' });
    const newState = discover('reloaded-discovery-after-activation', recipient, cluster);
    assert.equal(newState.generationId, newGeneration);
    assert.equal(newState.targetId, newTarget);
    execute('generation-2-cursor-rejected-after-generation-3', reader(recipient) + `\nselect private.chat_recovery_mutation_page(
      ${literal(active.generationId)},${literal(previousCursor)});`, { expectedError: /22023: CHAT_GENERATION_MISMATCH/ });
    const replay = JSON.parse(execute('reloaded-replay-two-sealed-segments', reader(recipient) + `
      select private.chat_recovery_mutation_page(${literal(newGeneration)},
        private.chat_recovery_start(${literal(newGeneration)})->>'archiveCursor');`));
    assert.equal(replay.complete, true);
    assert.deepEqual(replay.events, [...archive,...live]);
    receipt.secondCluster = { sourceLineage, reloadedLineage, dumpHash, dumpBytes: dump.length, activated: sealed,
      replayedEvents: replay.events.length, sealedSegments: [...new Set(replay.events.map(({ segment }) => segment))] };
    passed('A second real logical restore detects foreign lineage, holds v1/v2 and writers, and replays both sealed segments after next activation');
  } finally {
    op('stop-the-new-second-postgresql-cluster', ['exec',id,pgTool(id,'pg_ctl'),'-D',pathname,'-m','fast','-w','-t','10','stop'],
      { saveOutput: true, timeout: 16000 });
  }
}

async function main() {
  fs.mkdirSync(output, { recursive: true });
  try {
    const archive = fs.readFileSync(archivePath);
    assert.equal(archive.length, 6198784);
    assert.equal(priorRestore.archive.sha256, archiveHash);
    assert.equal(digest(archive), archiveHash);
    assert.equal(migrations.length, 9);
    for (const migration of migrations) assert.equal(digest(fs.readFileSync(fromRoot(migration.path))), migration.expected, migration.path);
    const newMigration = fs.readdirSync(fromRoot('supabase/migrations')).filter((file) => file.endsWith('_chat_recovery_generation.sql'));
    assert.equal(newMigration.length, 1, 'Expected one Package 1 forward-only migration');
    const newMigrationSql = fs.readFileSync(fromRoot('supabase/migrations/' + newMigration[0]), 'utf8');
    receipt.migration = { file: newMigration[0], sha256: digest(newMigrationSql) };
    const roles = fs.readFileSync(fromRoot(roleRun + '/role-prerequisites.sql'), 'utf8');
    assert.equal(digest(roles), 'e5a482994366d8781a83a30266024e020674d8d447e9f9e9071c0f21f58449c4');
    startFixture();
    sql('restore-approved-password-free-roles', roles, { database: 'postgres', transaction: true });
    legacyCounterexample(archive);
    const verifiedRecovery = await certifyRecovery(archive, newMigrationSql);
    certifySecondCluster(roles, verifiedRecovery);
    receipt.result = 'PASS';
  } catch (error) {
    receipt.failure = error.stack;
    receipt.result = 'FAIL';
    process.exitCode = 1;
  } finally {
    if (id && /^[a-f0-9]{64}$/.test(id) && !retained.includes(id)) {
      try { op('postgres-log', ['container','logs','--tail','100',id], { saveOutput: true, timeout: 12000 }); }
      catch (error) { receipt.logFailure = error.message; }
      try {
        op('stop-and-retain-new-fixture', ['container','stop','--timeout','3',id], { timeout: 12000 });
        receipt.fixtureStopped = true;
      } catch (error) { receipt.stopFailure = error.message; process.exitCode = 1; }
    }
    receipt.archiveIntact = digest(fs.readFileSync(archivePath)) === archiveHash;
    if (!receipt.archiveIntact) process.exitCode = 1;
    receipt.endedUTC = new Date().toISOString();
    save('receipt.json', receipt);
    console.log(JSON.stringify({ result: receipt.result, failure: receipt.failure, cases: receipt.cases,
      receipt: path.join(output, 'receipt.json'), archiveIntact: receipt.archiveIntact, fixtureStopped: receipt.fixtureStopped }, null, 2));
  }
}

void main();
