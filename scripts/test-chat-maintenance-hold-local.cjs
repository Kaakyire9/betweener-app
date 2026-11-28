/* global __dirname */
// Uses the retained catalog and synthetic seeds in a fresh networkless cluster.
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createDockerRunner, SQL_TIMEOUT_MS } = require('./lib/connect-test-runtime.cjs');

const root = path.resolve(__dirname, '..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');
const digest = (file) => createHash('sha256').update(readFileSync(path.join(root, file))).digest('hex');
const checked = (file, expected) => {
  assert.equal(digest(file), expected, `Fixture digest: ${file}`);
  return read(file);
};
const context = ['--context', 'desktop-linux'];
const runner = createDockerRunner();
const docker = (args, options) => runner.sync([...context, ...args], options);
const image = 'sha256:4a4ed8cb814876a1726eb389ddfe2b1c3459e998e0468f0ac6b58aef45e8ebd9';
const fixture = `betweener-chat-hold-${process.pid}-${randomBytes(5).toString('hex')}`;
const database = 'chat_maintenance_fixture';
const retained = '.tmp/chat-package-b-local-recovery-rehearsal/';
const psqlArgs = (actor = 'supabase_admin', db = database) => [
  'exec', '-i', fixture, 'psql', '-h', '/pbr', '-U', actor, '-d', db, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1',
];
const psql = (input, actor, db) => docker(psqlArgs(actor, db), { input, timeout: SQL_TIMEOUT_MS }).trim();
const concurrent = (input, actor) => runner.concurrent([...context, ...psqlArgs(actor)], input, 30_000);
const project = 'xsgzxadwuxuziubglvps';
const sender = 'e0110000-0000-4000-8000-000000000027';
const recipient = 'e0110000-0000-4000-8000-000000000028';
const unrelated = 'e0110000-0000-4000-8000-000000000001';
const change = 'e0200000-0000-4000-8000-000000000001';
const reopenChange = 'e0200000-0000-4000-8000-000000000002';

function authenticated(identity, sql) {
  return `set role authenticated;
set request.jwt.claim.role = 'authenticated';
set request.jwt.claim.sub = '${identity}';
${sql}`;
}

function insertMessage(operation) {
  return `insert into public.messages(sender_id,receiver_id,text,client_message_id)
values ('${sender}','${recipient}','Synthetic Chat maintenance fixture','${operation}');`;
}

function moderatedSend(operation) {
  return `set role service_role;
set request.jwt.claim.role = 'service_role';
select public.rpc_service_send_moderated_private_message('${sender}','${recipient}',
  '${operation}', 'Synthetic guarded Chat send')->>'ok';`;
}

function verifyRejected(sql, pattern = /PT503:.*CHAT_MAINTENANCE_HELD/) {
  assert.throws(() => psql(`\\set VERBOSITY verbose\n${sql}`), (error) => pattern.test(error.stderr ?? ''));
}

function assertState(revision, held) {
  assert.deepEqual(JSON.parse(psql(authenticated(sender, 'select public.rpc_chat_maintenance_state();'))),
    { held, revision: String(revision) });
}

function transition(revision, held) {
  return `select private.chat_maintenance_transition(${revision},${held},'${held ? change : reopenChange}');`;
}

// The original SQL files remain byte-verified. For the two verified envelopes,
// replace the outer transaction delimiters and run the exact original body.
function atomicallyWith(sql, before = '', after = '') {
  const parts = /^((?:--[^\r\n]*\r?\n|\r?\n)*)begin;\r?\n([\s\S]*?)\r?\ncommit;\s*$/i.exec(sql);
  assert.ok(parts, 'Expected exact outer transaction envelope');
  assert.doesNotMatch(parts[2], /^\s*(?:begin|commit|rollback);\s*$/im);
  return `${parts[1]}begin;\n${before}\n${parts[2]}\n${after}\ncommit;`;
}

async function waitFor(sql, description) {
  for (let attempt = 0; attempt < 45; attempt += 1) {
    if (psql(sql) === 't') return;
    await delay(100);
  }
  throw new Error(`Did not observe ${description}`);
}

async function enterAfterWriterDrains() {
  psql('create table private.maintenance_fixture_barrier (released boolean not null);'
    + 'insert into private.maintenance_fixture_barrier values (false);');
  const writer = concurrent(`set application_name='chat_hold_fixture_writer';
begin;
${insertMessage('hold-pre-entry-writer')}
do $$ declare deadline timestamptz := clock_timestamp()+interval '20 seconds'; begin
  loop
    exit when (select released from private.maintenance_fixture_barrier);
    if clock_timestamp() >= deadline then raise exception 'fixture barrier deadline'; end if;
    perform pg_sleep(0.05);
  end loop;
end $$;
commit;`).then(() => null, (error) => error);
  let entering;
  try {
    await waitFor("select exists (select 1 from pg_stat_activity where application_name='chat_hold_fixture_writer' and wait_event='PgSleep');", 'admitted writer');
    entering = concurrent(`set application_name='chat_hold_fixture_entry';\n${transition(0, true)}`)
      .then(() => null, (error) => error);
    await waitFor("select exists (select 1 from pg_stat_activity where application_name='chat_hold_fixture_entry' and wait_event_type='Lock');", 'entry waiting for the admitted transaction');
    assertState(0, false);
  } finally {
    psql('update private.maintenance_fixture_barrier set released=true;');
    const writerError = await writer;
    const entryError = await entering;
    if (writerError || entryError) throw writerError || entryError;
  }
  assertState(1, true);
  console.log('PASS entry drains an admitted transaction before sealing subsequent Chat writes');
}

function tap(file) {
  const result = psql(read(`supabase/tests/${file}.sql`), 'postgres');
  const rows = result.split(/\r?\n/);
  const planned = Number(rows.find((row) => /^1\.\.\d+$/.test(row))?.slice(3));
  const passed = rows.filter((row) => /^ok \d+\b/.test(row) && !/# skip\b/i.test(row)).length;
  assert.ok(planned > 0 && passed === planned && !rows.some((row) => /^(?:not ok\b|# Looks like)/.test(row)),
    `${file}: ${rows.filter((row) => /^(?:not ok\b|#)/.test(row)).join('\n')}`);
  console.log(`PASS ${file} (${passed}/${planned})`);
}

async function run() {
  assert.ok(!process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT, 'Unexpected Docker engine override');
  assert.equal(docker(['context', 'inspect', 'desktop-linux', '--format', '{{.Endpoints.docker.Host}}']).trim(),
    'npipe:////./pipe/dockerDesktopLinuxEngine');
  assert.equal(docker(['image', 'inspect', image, '--format', '{{.Id}}']).trim(), image);
  const catalog = checked(`${retained}catalog.sql`, 'd7e10a29ffe9eac258fe38d781a7b398bc3f99dca5fa30e1c60e93c1b2c74517');
  const roles = checked(`${retained}roles.sql`, '92f4932bdfac04e46e02a11538450b20c478127f03523a6e888ddf020656bad1');
  const startup = checked(`${retained}verified-harness-retry/planned-bootstrap.sh`, 'ef0c7f4979a084087e825a4325974ff7d53a57af166aebdd288999cf0880cd3b');
  const frozen = JSON.parse(checked('.tmp/chat-120-staging-approval-preparation/execution-manifest.json',
    '1a4ed763e193201edf7bf3ec0e50cd30e1cea9c5514f43d7d560ace33b7ea026')).orderedCandidateMigrations;
  assert.equal(frozen.length, 20);
  const files = frozen.map(({ path: file, sha256 }) => ({ file, sql: checked(file, sha256) }));
  let fixtureId;
  try {
    fixtureId = docker(['run', '-d', '--pull=never', '--network', 'none', '--name', fixture,
      '--user', 'postgres', '--tmpfs', '/pbr:rw,nosuid,nodev,size=1536m,mode=1777', '--read-only',
      '--cpus', '1', '--memory', '1g', '--memory-swap', '1g', '--pids-limit', '128', '--no-healthcheck',
      '--log-driver', 'local', '--log-opt', 'max-size=4m', '--log-opt', 'max-file=1', '--log-opt', 'compress=false',
      '--entrypoint', '/bin/sh', image, '-ec', startup]).trim();
    assert.match(fixtureId, /^[a-f0-9]{64}$/);
    const isolation = docker(['inspect', '--format', '{{.HostConfig.NetworkMode}} {{json .Mounts}} {{json .HostConfig.PortBindings}}', fixtureId]).trim();
    assert.match(isolation, /^none \[\] (?:null|\{\})$/);
    console.log(`Disposable fixture ${fixtureId}, ${isolation}`);
    for (let attempt = 0; ; attempt += 1) {
      try {
        assert.equal(psql('select 1;', 'supabase_admin', 'postgres'), '1');
        break;
      } catch (error) {
        if (attempt === 45 || docker(['inspect', '--format', '{{.State.Status}}', fixtureId]).trim() === 'exited') throw error;
        await delay(500);
      }
    }
    assert.equal(psql("select (inet_server_addr() is null and current_setting('listen_addresses')='' and current_setting('pg_net.database_name')='pbr_external_calls_disabled')::text;", 'supabase_admin', 'postgres'), 'true');
    psql(roles, 'supabase_admin', 'postgres');
    docker(['exec', fixtureId, 'createdb', '-h', '/pbr', '-U', 'supabase_admin', '-O', 'postgres', '-T', 'template0', database]);
    psql(catalog);
    psql('create extension if not exists pgtap with schema extensions;');
    const relationships = read('supabase/tests/fixtures/relationship_acceptance_legacy.sql');
    const seedEnd = relationships.indexOf('insert into public.intent_requests');
    assert.ok(seedEnd > 0);
    psql(`${relationships.slice(0, seedEnd)}\nset request.jwt.claim.role = '';`, 'postgres');
    psql(read('supabase/tests/fixtures/chat_certification_legacy_m16.sql'), 'postgres');
    psql(read('supabase/migrations/20261028064220_relationship_acceptance_authority.sql'), 'postgres');
    psql(`insert into private.push_config (id, webhook_url)
values (1,'https://${project}.supabase.co/functions/v1/push-notifications')
on conflict (id) do update set webhook_url=excluded.webhook_url;`);
    for (const file of ['20261006150000_push_environment_provenance_hardening', '20261006170000_update_staging_push_eas_project_identity']) {
      psql(read(`supabase/migrations/${file}.sql`), 'postgres');
    }
    const legacyConnect = read('supabase/migrations/20261031191352_connect_m3_1_intent_and_notifications.sql');
    const capabilityStart = legacyConnect.indexOf('alter table public.push_tokens add column connect_push_contract');
    const capabilityEnd = 'revoke all on function private.connect_reset_push_capability() from public,anon,authenticated,service_role;';
    const capabilityStop = legacyConnect.indexOf(capabilityEnd, capabilityStart);
    assert.ok(capabilityStart >= 0 && capabilityStop > capabilityStart);
    psql(legacyConnect.slice(capabilityStart, capabilityStop + capabilityEnd.length), 'postgres');

    const history = "select count(*) from public.messages where client_message_id='m16-historical-receipts';";
    assert.equal(psql(authenticated(sender, history)), '1');
    assert.equal(psql(moderatedSend('hold-incumbent-before')), 'true');
    console.log('PASS incumbent supports authorized Chat before installation');
    psql(read('supabase/operations/chat-maintenance-bootstrap.sql'));
    assertState(0, false);
    assert.equal(psql(moderatedSend('hold-bootstrap-open')), 'true');
    psql(`update public.chat_conversation_summaries set last_activity_message_id=null,
last_activity_preview='hold-fixture-unreconciled' where owner_user_id='${sender}' and peer_user_id='${recipient}';`);
    assert.equal(psql("select count(*) from public.chat_conversation_summaries where last_activity_preview='hold-fixture-unreconciled';"), '1');
    console.log('PASS bootstrap installs open without changing ordinary authorization');
    await enterAfterWriterDrains();
    const queuedBefore = psql('select count(*) from net.http_request_queue;');
    verifyRejected(authenticated(sender, insertMessage('hold-rejected')));
    verifyRejected(`set role service_role; ${insertMessage('hold-privileged-rejected')}`);
    verifyRejected(moderatedSend('hold-definer-rejected'));
    verifyRejected(authenticated(recipient, "select public.rpc_mark_message_read(id) from public.messages where client_message_id='hold-incumbent-before';"));
    verifyRejected(`insert into storage.objects(bucket_id,name) values ('chat-media','${sender}/hold-synthetic.jpg');`);
    verifyRejected(authenticated(sender, transition(1, false)), /42501:/);
    assert.equal(psql(authenticated(sender, history)).split(/\r?\n/).at(-1), '1');
    assert.equal(psql(authenticated(unrelated, history)).split(/\r?\n/).at(-1), '0');
    assert.equal(psql('select count(*) from net.http_request_queue;'), queuedBefore);
    psql(`begin;
insert into public.system_messages(user_id,peer_user_id,text) values ('${sender}','${recipient}','Synthetic unrelated notice');
insert into realtime.messages(topic,extension,event,private,inserted_at)
values ('user:${sender}:chat','broadcast','CONNECT_JOURNAL',true,'2026-11-19');
rollback;`);
    console.log('PASS held direct, definer and service writes, receipt and Chat Storage metadata; authorized history, shared notices and Journal writes remain available');

    for (const [index, { file, sql }] of files.entries()) {
      if (index === 0) {
        psql(atomicallyWith(sql, `select private.chat_maintenance_arm_summary_rebuild(1,'${change}');`));
        assert.equal(psql("select count(*) from public.chat_conversation_summaries where last_activity_preview='hold-fixture-unreconciled';"), '0');
        verifyRejected(`update public.chat_conversation_summaries set last_activity_preview=null where owner_user_id='${sender}';`);
      } else if (index === 6) {
        psql(atomicallyWith(sql, '', 'select private.chat_maintenance_attach_private_seen(1);'));
      } else {
        psql(sql);
      }
      assertState(1, true);
      verifyRejected(authenticated(sender, insertMessage(`held-migration-${index + 1}`)));
      console.log(`PASS held across ${path.basename(file)}`);
    }
    verifyRejected(authenticated(recipient, `select public.rpc_chat_record_private_seen('${sender}',
array(select id from public.messages where client_message_id='hold-incumbent-before'));`));
    assert.equal(psql('select count(*) from private.chat_dr2_operations;'), '0');
    assert.equal(psql('select count(*) from private.chat_staging_push_pilot_events;'), '0');
    verifyRejected(`begin; ${transition(1, false)} select 1/0;`, /22012:/);
    assertState(1, true);
    verifyRejected(authenticated(sender, insertMessage('hold-emergency-continued')));
    psql(transition(1, false));
    assertState(2, false);
    psql(authenticated(sender, insertMessage('hold-rejected')));
    assert.equal(psql("select count(*) from public.messages where client_message_id='hold-rejected';"), '1');
    console.log('PASS rollback retains the hold; exact revision exit permits the original operation once');
    for (const file of ['chat_canonical_receipts_m13', 'chat_mutation_feed_m15', 'chat_integrated_foundation_m16']) tap(file);
  } finally {
    if (fixtureId && /^[a-f0-9]{64}$/.test(fixtureId)) {
      docker(['stop', '--timeout', '5', fixtureId]);
      console.log(`Stopped only owned fixture ${fixtureId}`);
    }
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
