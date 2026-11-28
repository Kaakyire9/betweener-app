/* global __dirname */
// Read the frozen synthetic backup in a fresh socket-only fixture. No activation RPC.
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file));
const json = (file) => JSON.parse(read(file));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const packageB = '.tmp/chat-package-b-local-recovery-rehearsal';
const source = packageB + '/verified-harness-retry';
const originalArchive = source + '/synthetic-recovery.dump';
const pinnedArchiveSha = 'e7e21bb6f8df3940f27b94924cf3da61bc8565ae1bca7b69a1bf08ff0c1944c3';
const m112b = '.tmp/chat-m1-12b-server-recovery-generation';
const m112c = '.tmp/chat-m1-12c-generation-aware-client';
const finalM112b = m112b + '/betweener-chat-m112b-ec7bb0c66e4e';
const evidence = '.tmp/chat-m1-12d-authorized-recovery-contract';
const fixture = 'betweener-chat-m112d-' + randomBytes(6).toString('hex');
const output = path.join(root, evidence, fixture);
const image = 'sha256:4a4ed8cb814876a1726eb389ddfe2b1c3459e998e0468f0ac6b58aef45e8ebd9';
const socket = '/pbr';
const bindir = '/nix/var/nix/profiles/default/bin';
const bootstrap = 'supabase_admin';
const db = 'chat_m112d_synthetic_only';
const sender = 'e0110000-0000-4000-8000-000000000001';
const owner = 'e0110000-0000-4000-8000-000000000002';
const outsider = 'e0110000-0000-4000-8000-000000000019';
const session = 'b12d0000-0000-4000-8000-000000000001';
const otherSession = 'b12d0000-0000-4000-8000-000000000002';
const outsiderSession = 'b12d0000-0000-4000-8000-000000000003';
const expiredSession = 'b12d0000-0000-4000-8000-000000000004';
const segment2 = 'b12d0000-0000-4000-8000-000000000005';
const generation = 'b12d0000-0000-4000-8000-000000000006';
const target = 'b12d0000-0000-4000-8000-000000000007';
const evidenceId = 'b12d0000-0000-4000-8000-000000000008';
const missingAck = 'b12d0000-0000-4000-8000-000000000009';
const outsiderEvidenceId = 'b12d0000-0000-4000-8000-000000000010';
const unprovenPath = sender + '/' + owner + '/m16-unproven/history.jpg';
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const retainedRuns = [json(source + '/execution-receipt.json'), json(finalM112b + '/fixture-isolation.json')];
const retainedIds = new Set([...Object.values(retainedRuns[0].containers), retainedRuns[1].id]);
const receipt = {
  fixture, beganUTC: new Date().toISOString(), network: 'none', hostedRequests: 0, providerUSD: 0,
  usesRetainedContainers: false, archiveWrites: 0, recoveryActivations: 0, steps: [], cases: [],
};
let id;

const safeSql = (value) => value === null ? 'null' : "'" + String(value).replaceAll("'", "''") + "'";
const save = (file, value) => fs.writeFileSync(path.join(output, file),
  typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });

function docker(label, args, { input, timeout = 30_000, expected, saveOutput = false, localContext = true } = {}) {
  const complete = localContext ? ['--context', 'desktop-linux', ...args] : args;
  const start = Date.now();
  const result = spawnSync('docker', complete, { input, timeout, maxBuffer: 20 * 1024 ** 2, windowsHide: true });
  const stdout = result.stdout?.toString('utf8') ?? '';
  const stderr = result.stderr?.toString('utf8') ?? '';
  receipt.steps.push({ label, args: complete, exitCode: result.status, elapsedMs: Date.now() - start });
  if (saveOutput || result.status !== 0) save(label + '.log', stdout + stderr);
  if (expected) {
    assert.notEqual(result.status, 0, label);
    assert.match(stderr, expected, label);
  } else {
    assert.equal(result.status, 0, `${label}: ${result.error?.message ?? stderr}`);
  }
  return result.stdout;
}

function pgTool(container, tool) {
  assert.ok(container === id && id && !retainedIds.has(id));
  assert.match(tool, /^[a-z_]+$/);
  return bindir + '/' + tool;
}

function psqlArgs(container, { database = db, user = bootstrap, transaction = false } = {}) {
  assert.ok([db, 'postgres'].includes(database));
  return ['exec','-i',container,pgTool(container, 'psql'),'-h',socket,'-U',user,'-d',database,
    '-X','-qAt','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose', ...(transaction ? ['--single-transaction'] : []), '-f','-'];
}

const rawSql = (container, label, input, options) => docker(label, psqlArgs(container, options),
  { input, timeout: 120_000, ...options }).toString('utf8').trim();
const sql = (label, input, options) => rawSql(id, label, input, options);

function claims(user, sessionId, role = 'authenticated') {
  assert.ok(['authenticated', 'anon', 'chat_recovery_reader'].includes(role));
  const jwt = JSON.stringify({ sub: user, role: role === 'anon' ? 'anon' : 'authenticated', session_id: sessionId });
  return `set role ${role}; set request.jwt.claim.sub = ${safeSql(user)};
    set request.jwt.claim.role = ${safeSql(role)}; set request.jwt.claims = ${safeSql(jwt)};\n`;
}

function step(label, { user = owner, sid = session, role = 'authenticated', gen = generation, recovery = null,
  ack = null, expected, targetId = target } = {}) {
  const response = sql(label, claims(user, sid, role) + `select public.rpc_chat_recovery_step(
    ${safeSql(gen)}, ${safeSql(targetId)}, ${safeSql(recovery)}, ${safeSql(ack)});`, { expected });
  if (expected) return;
  const data = JSON.parse(response);
  assert.match(data.recoveryId, uuid, label);
  if (recovery) assert.equal(data.recoveryId, recovery, label);
  assert.equal(data.generationId, gen, label);
  assert.equal(data.targetId, targetId, label);
  assert.ok(Number.isSafeInteger(data.pageIndex) && data.pageIndex >= 0, label);
  if (data.stage === 'complete') {
    assert.ok(typeof data.proof === 'string' && data.proof.length > 0, label);
    assert.ok(typeof data.resumeCursor === 'string' && data.resumeCursor.length > 0, label);
  } else {
    assert.ok(['manifest','archive','catchup'].includes(data.stage), label);
    assert.match(data.pageAck, uuid, label);
    assert.ok(Array.isArray(data.entries) && data.entries.length <= 16, label);
    assert.ok(Array.isArray(data.events) && data.events.length <= 16, label);
  }
  return data;
}

function startFixture() {
  assert.equal(os.hostname().toLowerCase(), 'kaakyire-pc1');
  assert.ok(!process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT);
  assert.equal(docker('local-context',['context','inspect','desktop-linux','--format','{{.Endpoints.docker.Host}}'],
    { localContext: false }).toString().trim(), 'npipe:////./pipe/dockerDesktopLinuxEngine');
  assert.equal(docker('name-free',['container','ls','--all','--filter','name=^/'+fixture+'$','--format','{{.ID}}']).toString().trim(), '');
  assert.equal(docker('cached-image',['image','inspect','--format','{{.Id}}',image]).toString().trim(), image);
  assert.equal(docker('no-image-volumes',['image','inspect','--format','{{json .Config.Volumes}}',image]).toString().trim(), 'null');
  const entrypoint = read(source + '/planned-bootstrap.sh').toString('utf8');
  assert.equal(sha256(entrypoint), 'ef0c7f4979a084087e825a4325974ff7d53a57af166aebdd288999cf0880cd3b');
  id = docker('start-fresh-fixture',['run','-d','--pull=never','--network=none','--name',fixture,
    '--cpus=1','--memory=1g','--memory-swap=1g','--pids-limit=128','--read-only','--no-healthcheck',
    '--log-driver=local','--log-opt','max-size=4m','--log-opt','max-file=1','--log-opt','compress=false',
    '--tmpfs','/pbr:rw,nosuid,nodev,size=1536m,mode=1777','--user','postgres','--entrypoint','/bin/sh',
    image,'-ec',entrypoint]).toString().trim();
  assert.match(id, /^[a-f0-9]{64}$/);
  assert.ok(!retainedIds.has(id));
  receipt.container = id;
  const isolation = JSON.parse(docker('fixture-isolation',['inspect','--format','{"id":{{json .Id}},' +
    '"network":{{json .HostConfig.NetworkMode}},"ports":{{json .HostConfig.PortBindings}},' +
    '"mounts":{{json .Mounts}},"networks":{{json .NetworkSettings.Networks}}}',id]).toString());
  assert.deepEqual([isolation.id,isolation.network,isolation.ports,isolation.mounts], [id,'none',{},[]]);
  assert.deepEqual(Object.keys(isolation.networks), ['none']);
  assert.ok(!isolation.networks.none.IPAddress && !isolation.networks.none.GlobalIPv6Address);
  save('fixture-isolation.json', isolation);
  assert.equal(docker('socket-ready',['exec',id,'/bin/sh','-ec',
    'n=0; until test -s /pbr/verified-bindir; do n=$((n+1)); test "$n" -lt 30; sleep 1; done\n' +
    'dir=$(cat /pbr/verified-bindir); until "$dir/pg_isready" -q -h /pbr -U supabase_admin -d postgres; do n=$((n+1)); test "$n" -lt 30; sleep 1; done\n' +
    'printf "%s\\n" "$dir"'], { timeout: 34_000 }).toString().trim(), bindir);
  assert.equal(sql('socket-only', "select inet_server_addr() is null and current_setting('listen_addresses')='' and current_setting('pg_net.database_name')='pbr_external_calls_disabled';",
    { database: 'postgres' }), 't');
}

function fixtureState() {
  const archive = read(originalArchive);
  assert.equal(archive.length, 6_198_784);
  assert.equal(sha256(archive), pinnedArchiveSha);
  const prior = json(m112c + '/preservation-receipt.json');
  assert.equal(prior.verifiedMigrations.length, 10);
  for (const [file, digest] of prior.verifiedMigrations) assert.equal(sha256(read(file)), digest, file);
  const roles = read(packageB + '/approved-destination-restore/role-prerequisites.sql');
  assert.equal(sha256(roles), 'e5a482994366d8781a83a30266024e020674d8d447e9f9e9071c0f21f58449c4');
  sql('synthetic-roles', roles, { database: 'postgres', transaction: true });
  sql('synthetic-database', `create database ${db} with owner postgres template template0 encoding 'UTF8' locale_provider libc locale 'C';`,
    { database: 'postgres' });
  docker('restore-original-read-only-artifact',['exec','-i',id,pgTool(id,'pg_restore'),'-h',socket,'-U',bootstrap,
    '-d',db,'--exit-on-error','--single-transaction','--no-tablespaces'], { input: archive, timeout: 180_000 });
  const check = require(path.join(root, '.tmp/chat-m1-12-mutation-feed-restore-safety/source-readback.cjs'))({
    psql: rawSql, op: docker, pgTool, socket, bootstrap, db,
  });
  receipt.synthetic = check.proveSynthetic(id, 'verify-restored-fixture-has-only-synthetic-users-and-no-credentials');
  assert.deepEqual(check.snapshot(id), json(source + '/source-snapshot.json'));
  assert.deepEqual(check.authority(id), retainedRuns[0].sourceAuthority);
  sql('install-frozen-generation-migration', read(prior.verifiedMigrations.at(-1)[0]));
  const newFile = fs.readdirSync(path.join(root, 'supabase/migrations')).find((file) => file.endsWith('_chat_authorized_recovery_contract.sql'));
  assert.ok(newFile, 'Expected the M1.12D authorized recovery migration');
  const migration = read('supabase/migrations/' + newFile);
  receipt.migration = { file: newFile, sha256: sha256(migration) };
  sql('install-authorized-recovery-migration', migration, { saveOutput: true });

  // This is test-only preloaded ledger state. The entire bootstrapping transaction
  // happens before client calls, without invoking the recovery operator function.
  sql('seed-presealed-synthetic-fixture', `begin;
    do $$ begin
      if current_database() <> '${db}' or inet_server_addr() is not null or
        not exists(select 1 from private.chat_feed_state where singleton and active_segment = 1) or
        (select count(*) from private.chat_mutation_events) <> 57 or
        (select max(event_id) from private.chat_mutation_events) <> 63 then
        raise exception 'unsafe synthetic setup';
      end if;
    end $$;
    insert into private.chat_feed_generations
      (segment,generation_id,target_id,system_identifier,cursor_key,activated_by,operation_id,predecessor_id,
       archive_sha256,archived_event_count,archived_max_event_id)
    select 2,'${segment2}','${target}',system_identifier,extensions.gen_random_bytes(32),session_user,
      gen_random_uuid(),generation_id,'${pinnedArchiveSha}',57,63 from private.chat_feed_generations where segment=1;
    update private.chat_feed_state set active_segment=2 where singleton;
    insert into private.chat_mutation_events (owner_user_id,peer_user_id,message_id)
    select '${owner}','${sender}',id from public.messages where client_message_id='m16-text'
      and receiver_id='${owner}' and sender_id='${sender}';
    insert into private.chat_feed_generations
      (segment,generation_id,target_id,system_identifier,cursor_key,activated_by,operation_id,predecessor_id,
       archive_sha256,archived_event_count,archived_max_event_id)
    select 3,'${generation}','${target}',system_identifier,extensions.gen_random_bytes(32),session_user,
      gen_random_uuid(),generation_id,'${pinnedArchiveSha}',58,64 from private.chat_feed_generations where segment=2;
    update private.chat_feed_state set active_segment=3 where singleton;
    insert into auth.sessions (id,user_id,created_at,updated_at,not_after) values
      ('${session}','${owner}',now(),now(),now()+interval '1 hour'),
      ('${otherSession}','${owner}',now(),now(),now()+interval '1 hour'),
      ('${outsiderSession}','${outsider}',now(),now(),now()+interval '1 hour'),
      ('${expiredSession}','${owner}',now(),now(),now()-interval '1 hour');
    commit;`);
  receipt.preloadedSyntheticLedger = true;
}

function authorizeFixture() {
  step('no-evidence-denied', { expected: /42501:/ });
  const expected = Number(sql('owner-archived-inventory',
    `select count(*) from private.chat_mutation_events where owner_user_id='${owner}' and segment<3;`));
  assert.equal(expected, 13);
  sql('seed-independent-synthetic-owner-evidence', `insert into private.chat_recovery_authority
    (generation_id,target_id,owner_user_id,evidence_id,archived_event_count,expires_at)
    values ('${generation}','${target}','${owner}','${evidenceId}',${expected},now()+interval '30 minutes');`);
  receipt.cases.push('Valid activated-shaped fixture still holds without owner evidence');
}

function privateLivePage(cursor) {
  return claims(owner, session, 'chat_recovery_reader') + `select private.chat_recovery_mutation_page(
    '${generation}',${safeSql(cursor)});`;
}

function expectPermissions() {
  assert.equal(sql('privilege-surface', `select
    has_function_privilege('authenticated','public.rpc_chat_recovery_step(uuid,uuid,uuid,uuid)','execute')
    and not has_function_privilege('anon','public.rpc_chat_recovery_step(uuid,uuid,uuid,uuid)','execute')
    and not has_function_privilege('authenticated','private.chat_recovery_start(uuid)','execute')
    and not has_function_privilege('authenticated','private.chat_recovery_mutation_page(uuid,text,text,integer)','execute')
    and not has_table_privilege('authenticated','private.chat_recovery_authority','SELECT,INSERT,UPDATE,DELETE');`), 't');
  step('anonymous-denied', { role: 'anon', expected: /42501:/ });
  step('missing-session', { sid: null, expected: /42501:/ });
  step('forged-owner-session', { sid: outsiderSession, expected: /42501:/ });
  step('expired-session', { sid: expiredSession, expected: /42501:/ });
  step('outsider-has-no-evidence', { user: outsider, sid: outsiderSession, expected: /42501:/ });
  step('stale-generation', { gen: segment2, expected: /22023:/ });
  step('wrong-target', { targetId: segment2, expected: /22023:/ });
  receipt.cases.push('Verified owner and live Auth session required, internal feed/table grants remain private');
}

function traverse(first, { prefix = '', ...actor } = {}) {
  const pages = [];
  let current = first;
  while (current.stage !== 'complete') {
    assert.ok(pages.length < 120, 'Recovery traversal did not terminate');
    pages.push(current);
    const next = step(prefix + 'ack-page-' + current.pageIndex, { ...actor, recovery: current.recoveryId, ack: current.pageAck });
    assert.equal(next.pageIndex, current.pageIndex + 1);
    assert.deepEqual(step(prefix + 'retry-old-ack-page-' + current.pageIndex,
      { ...actor, recovery: current.recoveryId, ack: current.pageAck }), next);
    current = next;
  }
  return { pages, complete: current };
}

const privateSeen = (clientId) => claims(owner, session) + `select public.rpc_chat_record_private_seen('${sender}',
  array(select id from public.messages where client_message_id=${safeSql(clientId)} and receiver_id='${owner}' and sender_id='${sender}'));`;
const ownerHide = (clientId) => claims(owner, session) + `insert into public.message_hides(message_id,user_id,peer_id)
    select id,'${owner}','${sender}' from public.messages
    where client_message_id=${safeSql(clientId)} and receiver_id='${owner}' and sender_id='${sender}'
    returning message_id;`;

async function withOpenWriter(input, run) {
  const child = spawn('docker', ['--context','desktop-linux',...psqlArgs(id)], { windowsHide: true });
  let stdout = '';
  let stderr = '';
  let timer;
  const marker = 'M112D_WRITER_READY';
  const exited = new Promise((resolve) => {
    child.once('close', resolve);
    child.once('error', (error) => { stderr += error.message; resolve(null); });
  });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  child.stdin.on('error', (error) => { stderr += error.message; });
  const ready = new Promise((resolve, reject) => {
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
      if (stdout.includes(marker)) resolve(stdout.trim().split(/\r?\n/).at(0));
    });
    void exited.then(() => reject(new Error('Writer closed before the barrier: ' + stderr)));
  });
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => { child.kill(); reject(new Error('Synthetic writer timed out')); }, 30_000);
  });
  child.stdin.write(`begin;\n${input}\n\\echo ${marker}\n`);
  try {
    await run(await Promise.race([ready, deadline]));
  } finally {
    child.stdin.end('commit;\n');
    try { assert.equal(await Promise.race([exited, deadline]), 0, stderr); }
    finally { clearTimeout(timer); save('overlapping-writer.log', stdout + stderr); }
  }
}

async function checkProtocol() {
  const first = step('start-owner');
  assert.equal(first.stage, 'manifest');
  assert.equal(first.pageIndex, 0);
  assert.deepEqual(step('repeat-first-page', { recovery: first.recoveryId }), first);
  step('wrong-proof-denied', { recovery: first.recoveryId, ack: missingAck, expected: /22023:/ });
  step('different-session-denied', { recovery: first.recoveryId, sid: otherSession, expected: /42501:|22023:/ });
  step('outsider-token-denied', { recovery: first.recoveryId, user: outsider, sid: outsiderSession, expected: /42501:|22023:/ });
  // A committed change rewrites the pending projection and must also appear
  // in the bounded live interval, never under the original page acknowledgement.
  assert.equal(sql('private-seen-after-H0', privateSeen('m16-text')), '1');
  step('changed-pending-page-denies-old-ack', { recovery: first.recoveryId, ack: first.pageAck, expected: /40001:/ });
  const refreshed = step('refetch-changed-manifest-page', { recovery: first.recoveryId });
  assert.equal(refreshed.pageIndex, first.pageIndex);
  assert.notEqual(refreshed.pageAck, first.pageAck);
  const { pages, complete } = traverse(refreshed);
  assert.deepEqual([...new Set(pages.map((page) => page.stage))], ['manifest','archive','catchup']);
  const archive = pages.filter((page) => page.stage === 'archive').flatMap((page) => page.events);
  const projected = pages.flatMap((page) => page.entries);
  const live = pages.filter((page) => page.stage === 'catchup').flatMap((page) => page.events);
  const legacy = json(finalM112b + '/receipt.json').legacy.archived;
  const identity = ({ txid, eventId, messageId }) => ({ txid, eventId, messageId });
  assert.deepEqual(archive.filter((event) => event.segment === '1').map(identity), legacy.map(identity));
  assert.deepEqual([...new Set(archive.map((event) => event.segment))], ['1','2']);
  assert.equal(archive.length, 13);
  const tombstoneId = json(finalM112b + '/receipt.json').recovery.canonical.tombstoneId;
  assert.ok(archive.some((event) => event.messageId === tombstoneId && event.kind === 'remove' && event.peerId === null));
  assert.ok(projected.some((entry) => entry.messageId === tombstoneId && entry.kind === 'remove' && !entry.message));
  const edited = projected.filter((entry) => entry.messageId === legacy[0].messageId && entry.kind === 'upsert').at(-1).message;
  assert.equal(edited.body, 'Edited while offline');
  assert.ok(edited.deliveredAt && edited.readAt);
  assert.equal(edited.privateSeen, true);
  assert.ok(edited.reactions.some((reaction) => reaction.emoji === '👍'));
  assert.ok(live.some((event) => event.messageId === legacy[0].messageId));
  assert.ok(!JSON.stringify(pages).match(/signedUrl|storagePath|storage_path|encrypted_key|object_path/i));
  assert.ok(!JSON.stringify(projected).includes(unprovenPath));
  assert.equal(sql('unproven-object-stays-revoked', claims(owner, session) +
    `select public.can_access_chat_storage_object('chat-media',${safeSql(unprovenPath)});`), 'f');
  assert.deepEqual(step('restart-after-complete', { recovery: first.recoveryId }), complete);
  step('proof-is-not-a-page-ack', { recovery: first.recoveryId, ack: complete.proof, expected: /22023:/ });
  receipt.firstRecovery = {
    archiveEvents: archive.length, sealedSegments: [...new Set(archive.map((event) => event.segment))],
    pages: pages.length, liveEventsBeforeBoundary: live.length,
  };
  save('owner-recovery-pages.json', [...pages, complete]);
  receipt.cases.push('Manifest, all 12 source events, second seal and concurrent live catch-up acknowledged in order');
  receipt.cases.push('Edits, redacted tombstones, reaction, authoritative receipts and private seen converge');
  receipt.cases.push('Separate connections resume pages; repeated ACKs do not skip pages or duplicate completion');
  receipt.cases.push('Legacy path-shaped text cannot expose an unproven attachment locator or authorize storage access');

  sql('give-outsider-independent-synthetic-evidence', `insert into private.chat_recovery_authority
    (generation_id,target_id,owner_user_id,evidence_id,archived_event_count,expires_at)
    select '${generation}','${target}','${outsider}','${outsiderEvidenceId}',count(*),now()+interval '30 minutes'
    from private.chat_mutation_events where owner_user_id='${outsider}' and segment<3;`);
  const outsiderActor = { user: outsider, sid: outsiderSession };
  step('independently-authorized-outsider-token-denied', { ...outsiderActor, recovery: first.recoveryId, expected: /22023:/ });
  const outsiderFirst = step('begin-outsider-scope', outsiderActor);
  const outsiderPages = traverse(outsiderFirst, { ...outsiderActor, prefix: 'outsider-' }).pages;
  const outsiderIds = new Set(outsiderPages.flatMap((page) =>
    [...page.entries, ...page.events].map((item) => item.messageId)));
  assert.ok(legacy.every(({ messageId }) => !outsiderIds.has(messageId)));
  receipt.cases.push('Independently admitted nonparticipant cannot traverse or receive data from the protected conversation');

  // The returned resume cursor may be used by the existing internal reader to
  // verify the boundary. This test does not add or claim mobile live admission.
  const prior = JSON.parse(sql('no-preboundary-events-repeated', privateLivePage(complete.resumeCursor)));
  assert.deepEqual(prior.events, []);
  let older = '';
  let newer = '';
  await withOpenWriter(ownerHide('m16-text'), async (olderId) => {
    older = olderId;
    assert.match(older, uuid);
    assert.equal(sql('later-xid-committed-first', privateSeen('m16-unproven-history')), '1');
    newer = sql('newer-message-id', claims(owner, session) +
      "select id from public.messages where client_message_id='m16-unproven-history';");
    assert.match(newer, uuid);
    assert.deepEqual(JSON.parse(sql('long-xid-fences-newer-event', privateLivePage(complete.resumeCursor))).events, []);
  });
  const following = JSON.parse(sql('catch-up-from-completion-boundary', privateLivePage(complete.resumeCursor))).events;
  assert.deepEqual(following.map((event) => event.messageId), [older,newer]);
  assert.deepEqual(following.map((event) => event.kind), ['remove','invalidate']);
  assert.ok(BigInt(following[0].txid) < BigInt(following[1].txid));
  receipt.cases.push('Private live reader resumes issued boundary without a gap or overtaking an unresolved XID');

  sql('owner-scope-now-hides-peer', `insert into public.peer_visibility_prefs (user_id, peer_user_id, hidden)
    values ('${owner}','${sender}',true)
    on conflict (user_id,peer_user_id) do update set hidden=true;`);
  step('previous-proof-denied-after-peer-hidden',
    { recovery: first.recoveryId, expected: /42501: CHAT_RECOVERY_VISIBILITY_CHANGED/ });
  sql('restore-fixture-owner-visibility', `update public.peer_visibility_prefs set hidden=false where
    user_id='${owner}' and peer_user_id='${sender}';`);
  receipt.cases.push('Previously issued completion cannot be read after owner visibility changes');

  sql('remove-one-sealed-archive-event-in-disposable-fixture',
    `delete from private.chat_mutation_events where owner_user_id='${owner}' and segment=1 and event_id=42;`);
  step('missing-archive-event-fails-closed', { sid: otherSession, expected: /42501:|40001:/ });
  step('prior-completion-fails-after-archive-loss', { recovery: first.recoveryId, expected: /42501:|40001:/ });
  sql('revoke-synthetic-auth-session', `delete from auth.sessions where id='${session}';`);
  step('revoked-session-completion-fails', { recovery: first.recoveryId, expected: /42501:/ });
  receipt.cases.push('A missing sealed event and a revoked Auth session cannot accept completion');
}

async function main() {
  fs.mkdirSync(output, { recursive: true });
  try {
    startFixture();
    fixtureState();
    authorizeFixture();
    expectPermissions();
    await checkProtocol();
    receipt.result = 'PASS';
  } catch (error) {
    receipt.failure = error.stack;
    receipt.result = 'FAIL';
    process.exitCode = 1;
  } finally {
    if (id && /^[a-f0-9]{64}$/.test(id) && !retainedIds.has(id)) {
      try { docker('postgres-log',['container','logs','--tail','100',id], { saveOutput: true, timeout: 12_000 }); }
      catch (error) { receipt.logFailure = error.message; }
      try {
        docker('stop-new-fixture',['container','stop','--timeout','3',id], { timeout: 12_000 });
        receipt.fixtureStopped = true;
      } catch (error) { receipt.stopFailure = error.message; process.exitCode = 1; }
    }
    receipt.archiveIntact = sha256(read(originalArchive)) === pinnedArchiveSha;
    if (!receipt.archiveIntact) process.exitCode = 1;
    receipt.endedUTC = new Date().toISOString();
    save('receipt.json', receipt);
    console.log(JSON.stringify({ result: receipt.result, failure: receipt.failure, cases: receipt.cases,
      receipt: path.join(output, 'receipt.json'), archiveIntact: receipt.archiveIntact,
      fixtureStopped: receipt.fixtureStopped }, null, 2));
  }
}

void main();
