/* global __dirname */
const { randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createDockerRunner, SQL_TIMEOUT_MS } = require('./lib/connect-test-runtime.cjs');

// Synthetic-only PostgreSQL 17 rehearsal. It does not connect to a hosted database.
// The container lacks Supabase's supautils policy-grant hook, so its policy
// denials are not evidence that a hosted CREATE POLICY would be denied.
const transport = readFileSync(path.join(__dirname, '../supabase/migrations/20261121102000_chat_dr2_transport_enforcement.sql'), 'utf8');
// Keep the unsafe design as an explicit negative control after the candidate
// switches to an isolated role. The candidate is tested in a separate fixture.
const receiptMove = require('./lib/bmre-dr2-unsafe-receipt-move.cjs');
assert.match(transport, /create role bmre_dr2_receipt_move_v1/);
for (const statement of [
  'grant chat_receipt_writer to postgres;',
  'grant create on schema private to chat_receipt_writer;',
  'alter function public.rpc_ack_chat_receipts(uuid,uuid[],boolean) set schema private;',
  'revoke create on schema private from chat_receipt_writer;',
  'revoke chat_receipt_writer from postgres;',
]) assert.equal(receiptMove.split(statement).length, 2, `historical negative control drifted: ${statement}`);

const { sync: docker, concurrent } = createDockerRunner();
const name = `bmre-managed-roles-${randomBytes(8).toString('hex')}`;
const image = 'sha256:4a4ed8cb814876a1726eb389ddfe2b1c3459e998e0468f0ac6b58aef45e8ebd9';
const startup = `unset PGHOST PGHOSTADDR PGPORT PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD PGPASSFILE
export PATH="/nix/var/nix/profiles/default/bin:$PATH"
initdb -D /pbr/data -U supabase_admin --auth-local=trust --auth-host=reject --no-sync --locale=C -E UTF8 >/dev/null
exec postgres -D /pbr/data -c listen_addresses= -c unix_socket_directories=/pbr -c shared_buffers=32MB`;
let id;
const command = (args, options) => docker(['--context', 'desktop-linux', ...args], options);
const psqlArgs = () => ['exec', '-i', id, 'psql', '-h', '/pbr', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'];
const psql = sql => command(psqlArgs(), { input: sql, timeout: SQL_TIMEOUT_MS });
const setup = `
create role postgres login createrole inherit bypassrls;
create role supabase_storage_admin nologin;
create role supabase_realtime_admin nologin;
create role chat_receipt_writer nologin;
create role fixture_delegate nologin;
grant chat_receipt_writer to postgres with admin true, inherit false, set false;
create schema storage authorization supabase_storage_admin;
create schema realtime authorization supabase_realtime_admin;
create schema private authorization postgres;
grant usage on schema storage, realtime to postgres;
grant usage on schema private to public;
grant create on schema public to postgres,chat_receipt_writer;
create table storage.objects (id integer);
alter table storage.objects owner to supabase_storage_admin;
create table realtime.messages (id integer);
alter table realtime.messages owner to supabase_realtime_admin;
grant trigger on storage.objects to postgres;
alter table storage.objects enable row level security;
alter table realtime.messages enable row level security;
create function private.test_fence() returns trigger language plpgsql as $$ begin return new; end $$;
create function public.rpc_ack_chat_receipts(uuid,uuid[],boolean) returns integer language sql as $$ select 1 $$;
alter function public.rpc_ack_chat_receipts(uuid,uuid[],boolean) owner to chat_receipt_writer;
`;
const ownership = `set role postgres;
do $$ declare reason text; begin
  begin execute 'create policy repro_storage on storage.objects using (true)'; raise exception 'storage policy unexpectedly allowed';
  exception when insufficient_privilege then get stacked diagnostics reason = message_text;
    if reason not like '%must be owner of table%' then raise exception 'unexpected storage denial: %',reason; end if; end;
  begin execute 'create policy repro_realtime on realtime.messages using (true)'; raise exception 'realtime policy unexpectedly allowed';
  exception when insufficient_privilege then get stacked diagnostics reason = message_text;
    if reason not like '%must be owner of table%' then raise exception 'unexpected realtime denial: %',reason; end if; end;
end $$;
create trigger repro_fence before insert on storage.objects for each row execute function private.test_fence();
reset role;
set role supabase_storage_admin;
create policy repro_storage_owner on storage.objects using (true);
reset role;
set role supabase_realtime_admin;
create policy repro_realtime_owner on realtime.messages using (true);
reset role;
select 'OWNERSHIP_CHECK_PASS';`;
const members = `select coalesce(json_agg(json_build_object('grantor',g.rolname,'admin',a.admin_option,'inherit',a.inherit_option,'set',a.set_option) order by g.rolname),'[]') from pg_auth_members a join pg_roles r on r.oid=a.roleid join pg_roles m on m.oid=a.member join pg_roles g on g.oid=a.grantor where r.rolname='chat_receipt_writer' and m.rolname='postgres';`;
const trial = (role, explicitGrantor = false, guarded = false) => `begin;
set role ${role};
${guarded ? receiptMove : `
grant chat_receipt_writer to postgres${explicitGrantor ? ' granted by postgres' : ''};
grant create on schema private to chat_receipt_writer;
alter function public.rpc_ack_chat_receipts(uuid,uuid[],boolean) set schema private;
revoke create on schema private from chat_receipt_writer;
revoke chat_receipt_writer from postgres${explicitGrantor ? ' granted by postgres' : ''};
`}
reset role;
${members}
rollback;`;

async function main() {
try {
  id = command(['run', '-d', '--pull=never', '--network=none', '--name', name, '--cpus=1', '--memory=512m', '--pids-limit=100', '--read-only', '--no-healthcheck', '--tmpfs', '/pbr:rw,nosuid,nodev,size=512m,mode=1777', '--user', 'postgres', '--entrypoint', '/bin/sh', image, '-ec', startup], { timeout: 45000 }).trim();
  assert.match(id, /^[a-f0-9]{64}$/);
  const info = JSON.parse(command(['inspect', '--format', '{{json .HostConfig.NetworkMode}}', id]));
  assert.equal(info, 'none');
  command(['exec', id, '/bin/sh', '-ec', 'export PATH="/nix/var/nix/profiles/default/bin:$PATH"; for i in $(seq 1 90); do pg_isready -h /pbr -U supabase_admin -d postgres >/dev/null 2>&1 && exit 0; sleep 1; done; exit 1'], { timeout: 100000 });
  psql(setup);
  const denial = psql(ownership);
  assert.match(denial, /OWNERSHIP_CHECK_PASS/);
  const baseline = JSON.parse(psql(members).trim());
  assert.deepEqual(baseline, [{ grantor: 'supabase_admin', admin: true, inherit: false, set: false }]);
  const outcomes = {};
  for (const role of ['postgres', 'supabase_admin']) {
    outcomes[role] = { membershipsAfter: JSON.parse(psql(trial(role)).trim()) };
  }
  assert.deepEqual(outcomes.postgres.membershipsAfter, baseline);
  assert.deepEqual(outcomes.supabase_admin.membershipsAfter, []);
  const repair = {};
  for (const role of ['postgres', 'supabase_admin']) {
    try { repair[role] = { result: 'completed', membershipsAfter: JSON.parse(psql(trial(role, true)).trim()) }; }
    catch (error) { repair[role] = { result: 'failed', reason: error.message }; }
  }
  for (const role of ['postgres', 'supabase_admin']) {
    assert.equal(repair[role].result, 'completed', `${role} explicit-grantor trial failed`);
    assert.deepEqual(repair[role].membershipsAfter, baseline);
  }
  assert.deepEqual(JSON.parse(psql(trial('postgres', false, true)).trim()), baseline,
    'Guarded migration must preserve the existing membership');
  assert.throws(() => psql(trial('supabase_admin', false, true)), /CHAT_DR2_RECEIPT_MEMBERSHIP_ALREADY_EXISTS/,
    'Guard must reject a pre-existing membership from its current grantor');
  assert.deepEqual(JSON.parse(psql(`begin;
    revoke chat_receipt_writer from postgres;
    ${receiptMove}
    ${members}
    rollback;`).trim()), [], 'Guarded superuser path must preserve an empty membership');
  assert.throws(() => psql(`begin;
    grant create on schema private to chat_receipt_writer;
    set role postgres;
    ${receiptMove}
    rollback;`), /CHAT_DR2_RECEIPT_PRIVATE_CREATE_ALREADY_EXISTS/,
  'Guard must reject existing effective schema CREATE');
  assert.throws(() => psql(`begin;
    set role postgres;
    grant chat_receipt_writer to postgres;
    ${receiptMove}
    rollback;`), /CHAT_DR2_RECEIPT_MEMBERSHIP_ALREADY_EXISTS/,
  'Guard must reject an existing self-granted membership');
  assert.throws(() => psql(`begin;
    drop schema private cascade;
    create schema private authorization postgres;
    set role postgres;
    ${receiptMove}
    rollback;`), /CHAT_DR2_RECEIPT_GRANTS_CHANGED/,
  'A default/null schema ACL must fail closed if the grant and revoke changes its stored form');
  assert.equal(psql("select to_regprocedure('public.rpc_ack_chat_receipts(uuid,uuid[],boolean)') is not null;").trim(), 't',
    'Rejected and rolled-back trials must leave the function in its original schema');

  // Negative control: a membership committed after the initial snapshot can
  // be removed by the guarded block without its final comparison noticing.
  const roleMarker = '  grant chat_receipt_writer to postgres;';
  assert.equal(receiptMove.split(roleMarker).length, 2);
  const rolePausedMove = receiptMove.replace(roleMarker, `  perform pg_sleep(15);\n${roleMarker}`);
  const roleGuard = concurrent(['--context', 'desktop-linux', ...psqlArgs()],
    `set application_name='bmre_role_prelock'; begin; set role postgres; ${rolePausedMove} commit;`, 50000);
  let roleOutcome;
  try {
    let sleeping = false;
    for (let n = 0; n < 30 && !sleeping; n += 1) {
      sleeping = psql("select exists(select 1 from pg_stat_activity where application_name='bmre_role_prelock' and wait_event='PgSleep');").trim() === 't';
      if (!sleeping) await delay(150);
    }
    assert.ok(sleeping, 'role guard did not reach its pre-lock barrier');
    psql("set lock_timeout='3s'; set role postgres; grant chat_receipt_writer to postgres; reset role;");
    assert.equal(JSON.parse(psql(members).trim()).length, 2, 'independent role grant must commit first');
    roleOutcome = await roleGuard.then(() => 'committed', error => `rejected: ${error.message}`);
  } catch (error) {
    await Promise.allSettled([roleGuard]);
    throw error;
  }
  assert.equal(roleOutcome, 'committed');
  assert.deepEqual(JSON.parse(psql(members).trim()), baseline,
    'Negative control: the independently committed membership is removed');
  psql('alter function private.rpc_ack_chat_receipts(uuid,uuid[],boolean) set schema public;');

  // Instrumented seam: pause after the schema snapshot and role GRANT but
  // before the schema GRANT, while another session commits that same grant.
  const marker = '  grant create on schema private to chat_receipt_writer;';
  assert.equal(receiptMove.split(marker).length, 2);
  const pausedMove = receiptMove.replace(marker, `  perform pg_sleep(15);\n${marker}`);
  const racingGuard = concurrent(['--context', 'desktop-linux', ...psqlArgs()],
    `set application_name='bmre_prelock_guard'; begin; set role postgres; ${pausedMove} commit;`, 50000);
  let guardOutcome;
  try {
    let sleeping = false;
    for (let n = 0; n < 30 && !sleeping; n += 1) {
      sleeping = psql("select exists(select 1 from pg_stat_activity where application_name='bmre_prelock_guard' and wait_event='PgSleep');").trim() === 't';
      if (!sleeping) await delay(150);
    }
    assert.ok(sleeping, 'instrumented guard did not reach the pre-lock barrier');
    psql("set lock_timeout='3s'; set role postgres; grant create on schema private to chat_receipt_writer; reset role;");
    assert.equal(psql("select has_schema_privilege('chat_receipt_writer','private','CREATE');").trim(), 't', 'independent schema CREATE grant must commit before the guard proceeds');
    guardOutcome = await racingGuard.then(() => 'committed', error => `rejected: ${error.message}`);
  } catch (error) {
    await Promise.allSettled([racingGuard]);
    throw error;
  }
  const peerSurvived = psql("select has_schema_privilege('chat_receipt_writer','private','CREATE');").trim() === 't';
  console.log(JSON.stringify({ preLockRaceGuardOutcome: guardOutcome, independentlyCommittedSchemaGrantSurvived: peerSurvived }));
  assert.equal(guardOutcome, 'committed');
  assert.equal(peerSurvived, false, 'Negative control: unqualified guard removes the concurrently committed grant');
  psql('alter function private.rpc_ack_chat_receipts(uuid,uuid[],boolean) set schema public;');

  const startStatement = `set application_name='bmre_guard_first'; begin; set role postgres;
    ${receiptMove}
    select pg_sleep(15); commit;`;
  const first = concurrent(['--context', 'desktop-linux', ...psqlArgs()], startStatement, 50000);
  let competing;
  try {
    let sleeping = false;
    for (let n = 0; n < 30 && !sleeping; n += 1) {
      sleeping = psql("select exists(select 1 from pg_stat_activity where application_name='bmre_guard_first' and wait_event='PgSleep');").trim() === 't';
      if (!sleeping) await delay(150);
    }
    assert.ok(sleeping, 'guarded transaction did not reach its test barrier');
    competing = concurrent(['--context', 'desktop-linux', ...psqlArgs()],
      "set application_name='bmre_guard_competing'; set lock_timeout='25s'; grant chat_receipt_writer to fixture_delegate; select 'COMPETING_COMMITTED';", 40000);
    let waiting = false;
    for (let n = 0; n < 30 && !waiting; n += 1) {
      waiting = psql("select exists(select 1 from pg_stat_activity where application_name='bmre_guard_competing' and wait_event_type='Lock');").trim() === 't';
      if (!waiting) await delay(150);
    }
    assert.ok(waiting, 'competing role grant did not wait for the guarded transaction');
    const [, result] = await Promise.all([first, competing]);
    assert.match(result, /COMPETING_COMMITTED/);
    assert.equal(psql("select exists(select 1 from pg_auth_members where roleid='chat_receipt_writer'::regrole and member='fixture_delegate'::regrole);").trim(), 't',
      'competing grant must survive after the guarded commit');
  } catch (error) {
    await Promise.allSettled([first, ...(competing ? [competing] : [])]);
    throw error;
  }
  const restored = JSON.parse(psql(members).trim());
  assert.deepEqual(restored, baseline);
  assert.equal(psql("select has_schema_privilege('chat_receipt_writer','private','CREATE');").trim(), 'f');
  assert.equal(psql("select to_regprocedure('private.rpc_ack_chat_receipts(uuid,uuid[],boolean)') is not null;").trim(), 't',
    'Committed guarded move must retain the function in the private schema');
  // Research only: determine whether a no-op schema revoke, before the guard's
  // snapshot, serializes this specific overlapping grant on plain PostgreSQL.
  psql('alter function private.rpc_ack_chat_receipts(uuid,uuid[],boolean) set schema public;');
  const aclBefore = psql("select nspacl::text from pg_namespace where nspname='private';").trim();
  const aclAfterNoop = psql("begin; set role postgres; revoke create on schema private from fixture_delegate; reset role; select nspacl::text from pg_namespace where nspname='private'; rollback;").trim();
  assert.equal(aclAfterNoop, aclBefore, 'no-op research statement must leave this fixture ACL unchanged');
  const prelocked = pausedMove.replace('begin\n', 'begin\n  revoke create on schema private from fixture_delegate;\n');
  assert.notEqual(prelocked, pausedMove);
  const schemaFirst = concurrent(['--context', 'desktop-linux', ...psqlArgs()],
    `set application_name='bmre_schema_prelocked'; begin; set role postgres; ${prelocked} commit;`, 50000);
  let schemaCompeting;
  let prelockWaited = false;
  let prelockGrantSurvived;
  let prelockGuardOutcome;
  let prelockCompetingOutcome;
  try {
    let sleeping = false;
    for (let n = 0; n < 30 && !sleeping; n += 1) {
      sleeping = psql("select exists(select 1 from pg_stat_activity where application_name='bmre_schema_prelocked' and wait_event='PgSleep');").trim() === 't';
      if (!sleeping) await delay(150);
    }
    assert.ok(sleeping, 'prelock research did not reach its barrier');
    schemaCompeting = concurrent(['--context', 'desktop-linux', ...psqlArgs()],
      "set application_name='bmre_schema_competing'; set lock_timeout='25s'; set role postgres; grant create on schema private to chat_receipt_writer; reset role; select 'SCHEMA_COMPETING_COMMITTED';", 40000);
    for (let n = 0; n < 30 && !prelockWaited; n += 1) {
      prelockWaited = psql("select exists(select 1 from pg_stat_activity where application_name='bmre_schema_competing' and wait_event_type='Lock');").trim() === 't';
      if (!prelockWaited) await delay(150);
    }
    const [guardResult, competingResult] = await Promise.allSettled([schemaFirst, schemaCompeting]);
    prelockGuardOutcome = guardResult.status === 'fulfilled' ? 'committed' : `rejected: ${guardResult.reason.message}`;
    prelockCompetingOutcome = competingResult.status === 'fulfilled' ? 'committed' : `rejected: ${competingResult.reason.message}`;
    if (competingResult.status === 'fulfilled') assert.match(competingResult.value, /SCHEMA_COMPETING_COMMITTED/);
    prelockGrantSurvived = psql("select has_schema_privilege('chat_receipt_writer','private','CREATE');").trim() === 't';
  } catch (error) {
    await Promise.allSettled([schemaFirst, ...(schemaCompeting ? [schemaCompeting] : [])]);
    throw error;
  }
  console.log(JSON.stringify({ isolatedNetwork: info, historicalNegativeControl: true, policyOwnerDenialsAndPositiveControls: 'PASS', storageTriggerWithEffectiveGrant: 'PASS', baselineMembership: baseline, originalTrials: outcomes, explicitGrantorExploration: repair, guardedMoveAndFailClosedCases: 'PASS', rolePreLockRaceReproduced: true, schemaPreLockRaceReproduced: true, concurrentRoleGrantWaitedAndSurvived: true, transactionRollbackRestoredBaseline: true, researchOnlySchemaNoopRevoke: { sameStoredAclInFixture: true, competingGrantWaited: prelockWaited, guardOutcome: prelockGuardOutcome, competingOutcome: prelockCompetingOutcome, competingGrantSurvived: prelockGrantSurvived }, historicalDesignQualified: false }, null, 2));
} finally {
  if (id && /^[a-f0-9]{64}$/.test(id)) {
    command(['rm', '-f', id], { timeout: 30000 });
    console.log('fixtureStopped: true');
  }
}
}
main().catch(error => { console.error(error); process.exitCode = 1; });
