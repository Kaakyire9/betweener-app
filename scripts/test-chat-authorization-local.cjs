/* global __dirname */
// Local schema-only verification. The existing project's rows are never copied.
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createDockerRunner, SQL_TIMEOUT_MS } = require('./lib/connect-test-runtime.cjs');

const { sync: docker, concurrent } = createDockerRunner();
const source = 'supabase_db_betweener-app';
const fixture = `betweener-chat-m12-${process.pid}-${randomBytes(8).toString('hex')}`;
const database = 'chat_m12_fixture';
const root = path.resolve(__dirname, '..');
const read = (name) => readFileSync(path.join(root, name), 'utf8');
const socket = '/var/run/postgresql';
const fixtureSocket = '/tmp/chat-m12';
const psqlArgs = (user, target) => ['exec', '-i', fixture, 'psql', '-h', fixtureSocket,
  '-U', user, '-d', target, '-X', '-v', 'ON_ERROR_STOP=1', '-A', '-t'];
const psql = (input, user = 'postgres', target = database) => docker(psqlArgs(user, target),
  { input, timeout: SQL_TIMEOUT_MS });

// Catalog data only. Preserve role inheritance and RLS attributes without login secrets.
const roleCatalog = `
select format('create role %I %s %s %s;', rolname,
  case when rolcanlogin then 'login' else 'nologin' end,
  case when rolinherit then 'inherit' else 'noinherit' end,
  case when rolbypassrls then 'bypassrls' else 'nobypassrls' end)
from pg_roles where rolname !~ '^pg_' and rolname <> 'supabase_admin' order by rolname;
select format('grant %I to %I;', pg_get_userbyid(roleid), pg_get_userbyid(member))
from pg_auth_members order by roleid, member;
`;

const migrations = [
  '20261028064220_relationship_acceptance_authority',
  '20261119120000_chat_conversation_authority',
  '20261119121000_chat_attachment_authority',
  '20261119122000_chat_relationship_authority',
  '20261119123000_chat_message_write_authority',
];
const tests = [
  'chat_conversation_authority_m12',
  'chat_attachment_authority_m12',
  'chat_relationship_authority_m12',
  'chat_message_write_authority_m12',
];
const verifyTerminalDecisionRetention = process.argv.includes('--terminal-decision-retention');
const verifyTerminalOutcome = verifyTerminalDecisionRetention || process.argv.includes('--terminal-outcome');
const verifyIntegrated = verifyTerminalOutcome || process.argv.includes('--integrated-certification');
const verifyOfflineSync = verifyIntegrated || process.argv.includes('--offline-sync');
const verifyMedia = verifyOfflineSync || process.argv.includes('--media');
const verifyRetention = process.argv.includes('--account-retention');
const verifyDepartureCaptureDraft = process.argv.includes('--view-once-departure-capture-draft');
if (verifyDepartureCaptureDraft && !verifyRetention) throw new Error('The draft capture check requires --account-retention.');
if (verifyRetention) migrations.push('20261105054114_account_deletion_guarded_profile_mask');
if (verifyMedia || process.argv.includes('--receipts')) {
  migrations.push('20261119124000_chat_canonical_receipts');
  tests.push('chat_canonical_receipts_m13');
}
if (verifyMedia) {
  migrations.push('20261119125000_chat_media_publication_recovery');
  tests.push('chat_media_publication_m14');
}
if (verifyOfflineSync) {
  migrations.push('20261119126000_chat_mutation_feed');
  tests.push('chat_mutation_feed_m15');
}
if (verifyIntegrated) tests.push('chat_integrated_foundation_m16');
if (verifyTerminalOutcome) {
  migrations.push('20261119130000_chat_media_terminal_outcome_authority');
  tests.push('chat_terminal_outcome_authority_m16d');
}
if (verifyTerminalDecisionRetention) {
  migrations.push('20261119131000_chat_terminal_decision_retention');
  tests.push('chat_terminal_decision_retention_m110a');
}

const retainedChatApis = [
  'can_users_chat', 'rpc_create_intent_request', 'rpc_decide_intent_request',
  'rpc_service_send_moderated_private_message', 'rpc_service_edit_moderated_private_message',
  'rpc_get_chat_conversation_summaries', 'rpc_mark_chat_thread_read', 'rpc_mark_message_read',
  'rpc_mark_messages_read', 'rpc_delete_chat_message_for_everyone', 'edit_message',
  'rpc_finalize_chat_attachment_v3', 'rpc_finalize_chat_attachment_batch_v3',
  'rpc_finalize_chat_media_album_v4', 'rpc_cancel_chat_attachment_batch',
  'rpc_claim_view_once_attachment', 'rpc_schedule_orphaned_chat_attachments',
  'rpc_claim_chat_attachment_cleanup', 'can_access_chat_storage_object',
];
if (verifyTerminalDecisionRetention) {
  retainedChatApis.push('rpc_service_claim_moderation_evidence_retention',
    'rpc_admin_resolve_content_moderation_event', 'rpc_admin_reverse_content_moderation_event');
}

const inspectRetainedApiSignatures = () => JSON.parse(psql(`
select coalesce(json_agg(signature order by signature), '[]'::json)
from (
  select format('%s(%s) -> %s', p.proname, pg_get_function_identity_arguments(p.oid),
    pg_get_function_result(p.oid)) as signature
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in (${retainedChatApis.map((name) => `'${name}'`).join(',')})
) signatures;
`));

async function verifyMutationSnapshotHorizon() {
  const sender = 'e0110000-0000-4000-8000-000000000003';
  const recipient = 'e0110000-0000-4000-8000-000000000004';
  const actor = `set role authenticated;
select set_config('request.jwt.claim.role','authenticated',false);
select set_config('request.jwt.claim.sub','${sender}',false);`;
  const lastLine = (output) => output.trim().split(/\r?\n/).at(-1);
  const initialPage = JSON.parse(lastLine(psql(`${actor}\nselect public.rpc_chat_mutation_page('0','0',200);`)));
  const after = initialPage.events.at(-1) ?? { txid: '0', eventId: '0' };
  assert.ok(/^[0-9]+$/.test(after.txid) && /^[0-9]+$/.test(after.eventId));
  const page = () => JSON.parse(lastLine(psql(`${actor}
select public.rpc_chat_mutation_page('${after.txid}','${after.eventId}',200);`)));

  psql('create table private.chat_m15_test_barrier (released boolean not null);\n' +
    'insert into private.chat_m15_test_barrier values (false);');
  const olderTx = concurrent(psqlArgs('postgres', database), `
set application_name = 'chat_m15_fixture_older';
begin;
select pg_current_xact_id();
do $$
declare v_deadline timestamptz := clock_timestamp() + interval '40 seconds';
begin
  loop
    exit when (select released from private.chat_m15_test_barrier);
    if clock_timestamp() >= v_deadline then raise exception 'fixture barrier timed out'; end if;
    perform pg_sleep(0.05);
  end loop;
end;
$$;
${actor}
insert into public.messages(sender_id,receiver_id,text,client_message_id) values
  ('${sender}','${recipient}','Older transaction committed last','m15-overlap-older');
commit;`, 50_000).then(() => null, (error) => error);

  let laterId;
  try {
    let olderWaiting = false;
    for (let attempt = 0; attempt < 35 && !olderWaiting; attempt += 1) {
      olderWaiting = psql(`select exists(select 1 from pg_stat_activity
where application_name = 'chat_m15_fixture_older' and wait_event = 'PgSleep');`).trim() === 't';
      if (!olderWaiting) await delay(100);
    }
    assert.ok(olderWaiting, 'the older transaction must hold an assigned xid before the later commit');
    laterId = psql(`${actor}
insert into public.messages(sender_id,receiver_id,text,client_message_id) values
  ('${sender}','${recipient}','Newer transaction committed first','m15-overlap-later')
returning id;`).trim().split(/\r?\n/).filter((line) => /^[0-9a-f-]{36}$/.test(line)).at(-1);
    assert.ok(laterId, 'the later committed message exists');
    assert.deepEqual(page(), { events: [], hasMore: false }, 'an earlier unresolved xid fences the later commit');
  } finally {
    psql('update private.chat_m15_test_barrier set released = true;');
    const error = await olderTx;
    if (error) throw error;
  }
  const earlierId = lastLine(psql(`${actor}
select id from public.messages where client_message_id = 'm15-overlap-older';`));
  assert.deepEqual(page().events.map((event) => event.messageId), [earlierId, laterId],
    'closing the horizon delivers both identities in cursor order despite reversed commit order');
  console.log('PASS M1.5 database overlapping commit horizon (2 assertions)');
}

async function verifyConcurrentTerminalOutcome() {
  const sender = 'e0110000-0000-4000-8000-000000000027';
  const recipient = 'e0110000-0000-4000-8000-000000000028';
  const operation = 'm16d-concurrent-block';
  const attachment = 'd6020000-0000-4000-8000-000000000003';
  const storagePath = `${sender}/${recipient}/${operation}/${attachment}-fixture.jpg`;
  assert.equal(psql(`select public.can_users_chat('${sender}','${recipient}');`).trim(), 't');
  psql(`
insert into storage.buckets(id,name,public) values ('chat-media','chat-media',false) on conflict (id) do nothing;
insert into storage.objects(bucket_id,name,owner_id,metadata)
values ('chat-media','${storagePath}','${sender}','{"size":128,"mimetype":"image/jpeg"}');
create table private.chat_m16d_test_barrier (released boolean not null);
insert into private.chat_m16d_test_barrier values (false);`);

  const withServiceClaim = "select set_config('request.jwt.claim.role','service_role',true);";
  const readRecoveryState = () => psql(`begin; ${withServiceClaim}
    select public.rpc_service_get_chat_image_recovery_state('${sender}', '${recipient}', array['${operation}:${attachment}']);
    rollback;`).split(/\r?\n/).find((line) => ['TERMINALLY_REJECTED', 'UNKNOWN', 'PENDING'].includes(line));
  const publish = `select id from public.rpc_finalize_chat_attachment_v3('${sender}','${recipient}','${operation}','${attachment}',
  'image','chat-media','${storagePath}','fixture.jpg','image/jpeg',128,24,24,null,'',null,null,
  '{"byte_size_verified":true,"signature_verified":true}',false,null,null,null,null,null,null,null,
  '{"protocol":"attachment-finalization-v2","mode":"single"}');`;
  const waitUntilBlocked = async (name, condition) => {
    for (let attempt = 0; attempt < 35; attempt += 1) {
      if (psql(`select exists(select 1 from pg_stat_activity where application_name = '${name}' and ${condition});`).trim() === 't') return;
      await delay(100);
    }
    assert.fail(`Fixture activity ${name} did not reach its expected lock boundary`);
  };
  const denial = concurrent(psqlArgs('postgres', database), `
set application_name = 'chat_m16d_fixture_denial';
begin isolation level read committed;
${withServiceClaim}
select public.rpc_service_record_content_moderation_event('${sender}','${recipient}', 'chat_image', null,
  '${operation}:${attachment}', null, null, 'BLOCK', '{}', 0, null, '{}', 'fixture', 'fixture', null, null);
do $$
declare deadline timestamptz := clock_timestamp() + interval '40 seconds';
begin
  while not (select released from private.chat_m16d_test_barrier) loop
    if clock_timestamp() >= deadline then raise exception 'fixture terminal barrier timed out'; end if;
    perform pg_sleep(0.05);
  end loop;
end;
$$;
commit;`, 50_000).then(() => null, (error) => error);

  let publication;
  let releaseBoundary;
  try {
    await waitUntilBlocked('chat_m16d_fixture_denial', "wait_event = 'PgSleep'");
    if (verifyTerminalDecisionRetention) assert.equal(readRecoveryState(), 'UNKNOWN');
    publication = concurrent(psqlArgs('postgres', database), `
set application_name = 'chat_m16d_fixture_publication';
begin isolation level read committed;
${withServiceClaim}
${publish}
commit;`, 50_000).then(() => null, (error) => error);
    await waitUntilBlocked('chat_m16d_fixture_publication', "wait_event_type = 'Lock'");
  } finally {
    if (verifyTerminalDecisionRetention) releaseBoundary = psql('select clock_timestamp();').trim();
    psql('update private.chat_m16d_test_barrier set released = true;');
    assert.equal(await denial, null, 'the earlier moderation denial must commit');
  }
  const refused = await publication;
  assert.match(refused?.message ?? '', /chat_media_terminal_denial/);
  assert.equal(psql(`select count(*) from public.messages where sender_id = '${sender}' and client_message_id = '${operation}';`).trim(), '0');
  console.log('PASS M1.6D shared-lock handoff rejects a waiting publication after definitive denial (2 assertions)');
  if (verifyTerminalDecisionRetention) {
    assert.equal(readRecoveryState(), 'TERMINALLY_REJECTED');
    assert.equal(psql(`select decided_at >= '${releaseBoundary}'::timestamptz
      from private.chat_image_terminal_decisions proof join public.content_moderation_events event on event.id = proof.event_id
      where event.actor_user_id = '${sender}' and event.client_content_id = '${operation}:${attachment}';`, 'supabase_admin').trim(), 't');
    console.log('PASS M1.10A decision lookup sees only committed state and clock starts after the lock barrier (3 assertions)');
    psql(`begin;
      select set_config('request.jwt.claim.sub','da110000-0000-4000-8000-000000000003',true);
      select public.rpc_admin_reverse_content_moderation_event(id,'Synthetic appeal after publication refusal')
      from public.content_moderation_events where actor_user_id = '${sender}' and client_content_id = '${operation}:${attachment}';
      commit;`);
    assert.equal(readRecoveryState(), 'TERMINALLY_REJECTED');
    assert.throws(() => psql(`begin; ${withServiceClaim} ${publish} commit;`), /chat_media_terminal_denial/);
    console.log('PASS M1.10A scoped appeal can reverse moderation without reauthorizing publication (2 assertions)');
  }
}

async function run() {
  if (process.env.DOCKER_HOST || process.env.DOCKER_CONTEXT) {
    throw new Error('Clear Docker endpoint overrides for local Chat verification.');
  }
  const endpoint = docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']).trim();
  if (!/^(?:npipe:\/\/\/\/\.\/pipe\/docker(?:DesktopLinuxEngine|_engine)|unix:\/\/\/var\/run\/docker\.sock)$/.test(endpoint)) {
    throw new Error('This runner requires a local Docker socket.');
  }
  if (docker(['inspect', '--format', '{{.State.Health.Status}}', source]).trim() !== 'healthy') {
    throw new Error('The local Betweener Supabase database is unavailable.');
  }
  const image = docker(['inspect', '--format', '{{.Config.Image}}', source]).trim();
  if (!/^public\.ecr\.aws\/supabase\/postgres:[0-9][a-z0-9.]+$/i.test(image)) {
    throw new Error('Unexpected local PostgreSQL image.');
  }

  const catalog = docker(['exec', source, 'pg_dump', '-h', socket, '-U', 'postgres', '-d', 'postgres',
    '--schema-only', '--lock-wait-timeout=5s', '--no-publications', '--no-subscriptions',
    '--exclude-extension=pg_cron', '--exclude-schema=cron', '--exclude-extension=pg_graphql',
    '--exclude-schema=graphql', '--exclude-schema=graphql_public'], { timeout: SQL_TIMEOUT_MS });
  const roles = docker(['exec', source, 'psql', '-h', socket, '-U', 'postgres', '-d', 'postgres',
    '-X', '-v', 'ON_ERROR_STOP=1', '-A', '-t', '-c', roleCatalog]);
  const binaries = docker(['exec', source, 'pg_config', '--bindir']).trim();
  if (!/^\/(?:[a-z0-9_-][a-z0-9._-]*\/)*bin$/i.test(binaries)) {
    throw new Error('Unexpected local PostgreSQL binary directory.');
  }

  let attempted = false;
  try {
    attempted = true;
    docker(['run', '-d', '--pull=never', '--network', 'none', '--name', fixture,
      '--user', 'postgres', '--tmpfs', `${fixtureSocket}:mode=1777`, '--entrypoint', '/bin/sh',
      image, '-ec', `${binaries}/initdb -D ${fixtureSocket}/data -U supabase_admin -A trust --no-sync --locale=C -E UTF8 && ` +
      `exec ${binaries}/postgres -D ${fixtureSocket}/data -c listen_addresses= ` +
      `-c unix_socket_directories=${fixtureSocket} -c shared_preload_libraries=pg_net,pg_stat_statements`]);
    let startupError;
    for (let attempt = 0; ; attempt += 1) {
      try {
        if (psql('select 1;', 'supabase_admin', 'postgres').trim() === '1') break;
      } catch (error) {
        startupError = error.message;
      }
      const status = docker(['inspect', '--format', '{{.State.Status}}', fixture]).trim();
      if (status === 'exited' || attempt >= 45) {
        throw new Error(`Disposable PostgreSQL did not initialize (${status}).\n${startupError}`);
      }
      await delay(500);
    }
    psql(roles, 'supabase_admin', 'postgres');
    docker(['exec', fixture, 'createdb', '-h', fixtureSocket, '-U', 'supabase_admin', '-O', 'postgres',
      '-T', 'template0', database]);
    psql(catalog, 'supabase_admin');
    psql('create extension if not exists pgtap with schema extensions;', 'supabase_admin');
    console.log('Restored local catalog in network-disabled fixture.');
    if (verifyIntegrated) {
      const schema = catalog.replace(/^\\(?:restrict|unrestrict) \S+\r?$/gm, '');
      console.log(`Pre-milestone local catalog SHA256 ${createHash('sha256').update(schema).digest('hex')}`);
      console.log(`Fixture engine ${psql('show server_version;').trim()} using ${image}`);
    }
    if (psql("select to_regclass('private.relationship_acceptance_proofs') is null;").trim() !== 't') {
      throw new Error('Use the unpatched local baseline so historical compatibility is verified before installing authority.');
    }
    // Seed ordinary synthetic participants and accepted/pending legacy rows.
    const legacySeed = read('supabase/tests/fixtures/relationship_acceptance_legacy.sql');
    const end = legacySeed.indexOf('insert into public.intent_requests');
    if (end < 0) throw new Error('Legacy seed boundary is missing.');
    psql(`${legacySeed.slice(0, end)}\nselect set_config('request.jwt.claim.role','',false);`);
    if (verifyIntegrated) psql(read('supabase/tests/fixtures/chat_certification_legacy_m16.sql'));
    console.log('Seeded synthetic users and historical relationship rows.');

    const apiBefore = verifyIntegrated ? inspectRetainedApiSignatures() : [];
    if (verifyIntegrated) {
      for (const name of retainedChatApis) {
        assert.ok(apiBefore.some((signature) => signature.startsWith(`${name}(`)), `Missing pre-milestone contract: ${name}`);
      }
    }
    for (const name of migrations) {
      if (name === '20261119131000_chat_terminal_decision_retention') {
        psql(read('supabase/tests/fixtures/chat_terminal_decision_legacy_m110a.sql'), 'supabase_admin');
      }
      // Storage policies and cross-schema function ownership require the fixture administrator.
      // The existing relationship migration has postgres-owned definer callers.
      const owner = name === '20261028064220_relationship_acceptance_authority' ? 'postgres' : 'supabase_admin';
      psql(read(`supabase/migrations/${name}.sql`), owner);
      console.log(`Applied in disposable database ${name}`);
    }
    if (verifyDepartureCaptureDraft) {
      psql(`create function private.chat_dr2_assert_ordinary_write() returns void language sql as $$ select $$;
        create function private.chat_feed_active_generation() returns jsonb language sql as $$
          select '{"generation_id":"b0250000-0000-4000-8000-000000000001","target_id":"b0250000-0000-4000-8000-000000000002"}'::jsonb $$;`);
      psql(read('supabase/tests/fixtures/chat_view_once_departure_capture_draft.sql'));
      console.log('Applied draft capture with synthetic generation functions in disposable database.');
    }
    const testFailures = [];
    if (verifyIntegrated) {
      const apiAfter = new Set(inspectRetainedApiSignatures());
      const missing = apiBefore.filter((signature) => !apiAfter.has(signature));
      if (missing.length) testFailures.push(`Removed pre-milestone API signature(s): ${missing.join('; ')}`);
      else console.log(`PASS pre-milestone API signature preservation (${apiBefore.length}/${apiBefore.length})`);
    }
    for (const name of tests) {
      try {
        const owner = name === 'chat_terminal_decision_retention_m110a' ? 'supabase_admin' : 'postgres';
        let fixtureSql = read(`supabase/tests/${name}.sql`);
        if (verifyRetention && name === 'chat_attachment_authority_m12') {
          const marker = "select lives_ok(format('insert into public.blocks(blocker_id, blocked_id) values (%L,%L)', :'recipient', :'sender'),";
          if (!fixtureSql.includes(marker)) throw new Error('Account retention fixture insertion point is missing');
          let retentionFragment = read('supabase/tests/chat_account_retention_fragment.sql');
          if (verifyDepartureCaptureDraft) {
            const captureMarker = /set local role service_role;\r?\nselect public\.rpc_mask_account_deletion_profile/;
            if (!captureMarker.test(retentionFragment)) throw new Error('Draft capture insertion point is missing');
            retentionFragment = retentionFragment.replace(captureMarker,
              (match) => `${read('supabase/tests/fixtures/chat_view_once_departure_capture_checks.sql')}\n${match}`);
          }
          fixtureSql = fixtureSql.replace(marker, `${retentionFragment}\n${marker}`);
        }
        const lines = psql(fixtureSql, owner).split(/\r?\n/);
        const failures = lines.filter((line) => /^(?:not ok\b|# Looks like)/.test(line));
        if (failures.length) {
          throw new Error(lines.filter((line) => /^not ok\b|^\s*#/.test(line)).join('\n'));
        }
        const assertions = lines.filter((line) => /^ok \d+\b/.test(line));
        const skipped = assertions.filter((line) => /# skip\b/i.test(line)).length;
        const summary = assertions.length ? ` (${assertions.length - skipped} passed, ${skipped} skipped)` : '';
        console.log(`PASS ${name}${summary}`);
      } catch (error) {
        testFailures.push(`${name}: ${error.message}`);
      }
    }
    if (testFailures.length) throw new Error(testFailures.join('\n'));
    if (verifyOfflineSync) await verifyMutationSnapshotHorizon();
    if (verifyTerminalOutcome) await verifyConcurrentTerminalOutcome();
  } finally {
    if (attempted && /^betweener-chat-m12-\d+-[a-f0-9]{16}$/.test(fixture)
      && docker(['ps', '-aq', '--filter', `name=^/${fixture}$`]).trim()) {
      docker(['rm', '-fv', fixture]);
      console.log('Removed disposable Chat database and its container.');
    }
  }
}

run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
