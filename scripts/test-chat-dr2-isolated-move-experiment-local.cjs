/* global __dirname */
const { randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createDockerRunner, SQL_TIMEOUT_MS } = require('./lib/connect-test-runtime.cjs');

// Plain PostgreSQL test of the actual migration block; no hosted access.
const { sync: docker, concurrent } = createDockerRunner();
const command = (args, options) => docker(['--context', 'desktop-linux', ...args], options);
const name = `bmre-isolated-role-${randomBytes(8).toString('hex')}`;
const image = 'sha256:4a4ed8cb814876a1726eb389ddfe2b1c3459e998e0468f0ac6b58aef45e8ebd9';
const managedHook = process.env.BMRE_TEST_SUPAUTILS === '1';
const managedOptions = managedHook ? ` -c session_preload_libraries=supautils
 -c 'supautils.privileged_role=supabase_privileged_role'
 -c 'supautils.reserved_roles=supabase_admin, supabase_auth_admin, supabase_storage_admin, supabase_read_only_user, supabase_realtime_admin, supabase_replication_admin, supabase_etl_admin, dashboard_user, pgbouncer, service_role*, authenticator*, authenticated*, anon*, supabase_privileged_role'
 -c 'supautils.reserved_memberships=pg_read_server_files, pg_write_server_files, pg_execute_server_program, supabase_admin, supabase_auth_admin, supabase_storage_admin, supabase_read_only_user, supabase_realtime_admin, supabase_replication_admin, supabase_etl_admin, dashboard_user, pgbouncer, authenticator, pg_write_all_data'`.replace(/\n/g, '') : '';
const startup = `unset PGHOST PGHOSTADDR PGPORT PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD PGPASSFILE
export PATH="/nix/var/nix/profiles/default/bin:$PATH"
initdb -D /pbr/data -U supabase_admin --auth-local=trust --auth-host=reject --no-sync --locale=C -E UTF8 >/dev/null
exec postgres -D /pbr/data -c listen_addresses= -c unix_socket_directories=/pbr -c shared_buffers=32MB${managedOptions}`;
let id;
const psqlArgs = () => ['exec', '-i', id, 'psql', '-h', '/pbr', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'];
const psql = sql => command(psqlArgs(), { input: sql, timeout: SQL_TIMEOUT_MS });
const setup = `
create role postgres login createrole inherit bypassrls;
create role chat_receipt_writer nologin;
create role fixture_inherited nologin;
grant fixture_inherited to chat_receipt_writer with inherit true, set true;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
grant chat_receipt_writer to postgres with admin true, inherit false, set false;
create schema private authorization postgres;
grant usage on schema private to public;
create function public.rpc_ack_chat_receipts(uuid,uuid[],boolean) returns integer language sql as $$ select 42 $$;
alter function public.rpc_ack_chat_receipts(uuid,uuid[],boolean) owner to chat_receipt_writer;
grant execute on function public.rpc_ack_chat_receipts(uuid,uuid[],boolean) to anon, authenticated, service_role;
`;
const role = 'bmre_dr2_receipt_move_v1';
const transport = readFileSync(path.join(__dirname, '../supabase/migrations/20261121102000_chat_dr2_transport_enforcement.sql'), 'utf8');
const matches = [...transport.matchAll(/do \$receipt_move\$[\s\S]*?\$receipt_move\$;/g)];
assert.equal(matches.length, 1, 'expected one actual receipt move block');
const receiptMove = matches[0][0];
function statements(pauseAt) {
  const markers = {
    before_membership: `  execute 'grant chat_receipt_writer to ${role} with inherit true, set true';`,
    after_membership: `  execute 'grant create on schema private to ${role}';`,
    before_schema: `  execute 'grant create on schema private to ${role}';`,
    after_schema: `  execute 'set local role ${role}';`,
  };
  let block = receiptMove;
  if (markers[pauseAt]) {
    const marker = markers[pauseAt];
    assert.equal(block.split(marker).length, 2, 'expected one instrumented barrier');
    block = block.replace(marker, `  perform pg_sleep(10);\n${marker}`);
  }
  return `begin; set role postgres; ${block} commit;`;
}
const memberCount = () => Number(psql("select count(*) from pg_auth_members a join pg_roles r on r.oid=a.roleid join pg_roles m on m.oid=a.member where r.rolname='chat_receipt_writer' and m.rolname='postgres';").trim());
const resetFixture = () => psql(`alter function private.rpc_ack_chat_receipts(uuid,uuid[],boolean) set schema public;
revoke create on schema private from chat_receipt_writer;
set role postgres; revoke chat_receipt_writer from postgres; reset role;`);
async function waitSleeping(app) {
  for (let n = 0; n < 40; n += 1) {
    if (psql(`select exists(select 1 from pg_stat_activity where application_name='${app}' and wait_event='PgSleep');`).trim() === 't') return;
    await delay(150);
  }
  throw new Error('experimental transaction failed to reach barrier');
}
async function main() {
  try {
    id = command(['run','-d','--pull=never','--network=none','--name',name,'--cpus=1','--memory=512m','--pids-limit=100','--read-only','--no-healthcheck','--tmpfs','/pbr:rw,nosuid,nodev,size=512m,mode=1777','--user','postgres','--entrypoint','/bin/sh',image,'-ec',startup], { timeout: 45000 }).trim();
    assert.match(id, /^[a-f0-9]{64}$/);
    assert.equal(JSON.parse(command(['inspect','--format','{{json .HostConfig.NetworkMode}}',id])), 'none');
    command(['exec',id,'/bin/sh','-ec','export PATH="/nix/var/nix/profiles/default/bin:$PATH"; for i in $(seq 1 90); do pg_isready -h /pbr -U supabase_admin -d postgres >/dev/null 2>&1 && exit 0; sleep 1; done; exit 1'], { timeout: 100000 });
    psql(setup);
    if (managedHook) {
      assert.equal(psql("select current_setting('session_preload_libraries');").trim(), 'supautils');
      assert.match(psql("select current_setting('supautils.reserved_roles');"), /supabase_privileged_role/);
    }
    const functionBaseline = psql("select json_build_array(oid,proowner,proacl::text,prosrc) from pg_proc where oid='public.rpc_ack_chat_receipts(uuid,uuid[],boolean)'::regprocedure;").trim();
    const schemaBaseline = psql("select nspacl::text from pg_namespace where nspname='private';").trim();
    const inheritedBefore = psql("select json_agg(json_build_array(roleid,member,grantor,admin_option,inherit_option,set_option) order by roleid,member,grantor) from pg_auth_members where member='chat_receipt_writer'::regrole;").trim();
    const directPostgresArgs = psqlArgs();
    directPostgresArgs[directPostgresArgs.indexOf('supabase_admin')] = 'postgres';
    const directPostgres = sql => command(directPostgresArgs, { input: sql, timeout: SQL_TIMEOUT_MS });
    assert.equal(directPostgres(`begin; ${receiptMove} select current_user || ':' || current_setting('role'); rollback;`).trim(), 'postgres:none',
      'direct migration login must keep its original role setting');
    assert.equal(psql(`begin; ${receiptMove} select current_user || ':' || current_setting('role'); rollback;`).trim(), 'supabase_admin:none',
      'superuser migration must keep its original role setting');
    assert.equal(psql(`begin; set role postgres; ${receiptMove} select current_user || ':' || current_setting('role'); rollback;`).trim(), 'postgres:postgres',
      'an explicitly selected migration role must be restored');
    psql(`create role ${role} nologin;`);
    assert.throws(() => psql(statements('none')), /CHAT_DR2_RECEIPT_MOVE_ROLE_EXISTS/,
      'collision must fail before touching or dropping the existing role');
    assert.equal(psql(`select exists(select from pg_roles where rolname='${role}');`).trim(), 't');
    assert.equal(psql("select to_regprocedure('public.rpc_ack_chat_receipts(uuid,uuid[],boolean)') is not null;").trim(), 't');
    psql(`drop role ${role};`);
    psql(statements('none').replace('commit;', 'rollback;'));
    assert.equal(psql(`select exists(select from pg_roles where rolname='${role}');`).trim(), 'f', 'rollback must remove the temporary role');
    assert.equal(psql("select json_build_array(oid,proowner,proacl::text,prosrc) from pg_proc where oid='public.rpc_ack_chat_receipts(uuid,uuid[],boolean)'::regprocedure;").trim(), functionBaseline, 'rollback must preserve the original function');
    assert.equal(psql("select nspacl::text from pg_namespace where nspname='private';").trim(), schemaBaseline, 'rollback must restore the schema ACL');
    const failWithActiveDependencies = statements('none').replace(`  execute 'set local role ${role}';`, `  perform 1/0; execute 'set local role ${role}';`);
    assert.throws(() => psql(failWithActiveDependencies), /division by zero/, 'injected failure must abort the transaction');
    assert.equal(psql(`select exists(select from pg_roles where rolname='${role}');`).trim(), 'f', 'aborted transaction must remove the role and active grant dependencies');
    assert.equal(psql("select json_build_array(oid,proowner,proacl::text,prosrc) from pg_proc where oid='public.rpc_ack_chat_receipts(uuid,uuid[],boolean)'::regprocedure;").trim(), functionBaseline);
    assert.equal(psql("select nspacl::text from pg_namespace where nspname='private';").trim(), schemaBaseline);
    psql(statements('none'));
    assert.equal(psql("select to_regprocedure('private.rpc_ack_chat_receipts(uuid,uuid[],boolean)') is not null;").trim(), 't');
    assert.equal(psql("select pg_get_userbyid(proowner) from pg_proc where oid='private.rpc_ack_chat_receipts(uuid,uuid[],boolean)'::regprocedure;").trim(), 'chat_receipt_writer');
    assert.equal(psql("select private.rpc_ack_chat_receipts(null,null,false);").trim(), '42');
    assert.equal(psql("select json_build_array(oid,proowner,proacl::text,prosrc) from pg_proc where oid='private.rpc_ack_chat_receipts(uuid,uuid[],boolean)'::regprocedure;").trim(), functionBaseline,
      'function identity, owner, stored ACL and body must survive the move');
    assert.equal(psql("select nspacl::text from pg_namespace where nspname='private';").trim(), schemaBaseline,
      'the baseline schema ACL must survive');
    assert.equal(psql("select json_agg(json_build_array(roleid,member,grantor,admin_option,inherit_option,set_option) order by roleid,member,grantor) from pg_auth_members where member='chat_receipt_writer'::regrole;").trim(), inheritedBefore,
      'the writer inherited memberships must survive');
    assert.equal(psql(`select exists(select from pg_roles where rolname='${role}');`).trim(), 'f');
    assert.equal(memberCount(), 1);
    resetFixture();
    const results = {};
    for (const kind of ['membership','schema']) {
      const app = `bmre_ephemeral_${kind}`;
      const run = concurrent(['--context','desktop-linux',...psqlArgs()],
        `set application_name='${app}'; ${statements(kind === 'membership' ? 'before_membership' : 'before_schema')}`, 40000);
      try {
        await waitSleeping(app);
        if (kind === 'membership') {
          assert.throws(() => psql(`grant chat_receipt_writer to ${role};`), /does not exist/,
            'a noncooperating session must not be able to grant to the uncommitted temporary role');
          psql('set role postgres; grant chat_receipt_writer to postgres; reset role;');
          assert.equal(memberCount(), 2);
        } else {
          psql('set role postgres; grant create on schema private to chat_receipt_writer; reset role;');
          assert.equal(psql("select has_schema_privilege('chat_receipt_writer','private','CREATE');").trim(), 't');
        }
        await run;
        results[kind] = kind === 'membership' ? memberCount() === 2 : psql("select has_schema_privilege('chat_receipt_writer','private','CREATE');").trim() === 't';
        assert.equal(results[kind], true, `${kind} committed independently before temporary grant must survive`);
        resetFixture();
      } catch (error) { await Promise.allSettled([run]); throw error; }
    }
    const overlaps = {};
    for (const kind of ['membership','schema']) {
      const app = `bmre_late_${kind}`;
      const guard = concurrent(['--context','desktop-linux',...psqlArgs()],
        `set application_name='${app}'; ${statements(kind === 'membership' ? 'after_membership' : 'after_schema')}`, 40000)
        .then(() => ({ status: 'committed' }), error => ({ status: 'rejected', reason: error.message }));
      await waitSleeping(app);
      const peerSql = kind === 'membership'
        ? 'set role postgres; grant chat_receipt_writer to postgres; reset role;'
        : 'set role postgres; grant create on schema private to chat_receipt_writer; reset role;';
      const peer = concurrent(['--context','desktop-linux',...psqlArgs()], `set lock_timeout='20s'; ${peerSql}`, 30000)
        .then(() => ({ status: 'committed' }), error => ({ status: 'rejected', reason: error.message }));
      const [guardResult, peerResult] = await Promise.all([guard, peer]);
      const peerGrantPresent = kind === 'membership' ? memberCount() === 2 : psql("select has_schema_privilege('chat_receipt_writer','private','CREATE');").trim() === 't';
      assert.ok(guardResult.status === 'committed' || peerResult.status === 'committed', 'at least one transaction must finish');
      if (peerResult.status === 'committed') assert.equal(peerGrantPresent, true, 'a committed concurrent grant must survive');
      let retrySucceeded = null;
      if (peerResult.status === 'rejected') {
        assert.match(peerResult.reason, /tuple concurrently updated/);
        psql(peerSql);
        retrySucceeded = kind === 'membership' ? memberCount() === 2 : psql("select has_schema_privilege('chat_receipt_writer','private','CREATE');").trim() === 't';
        assert.equal(retrySucceeded, true, 'a rejected concurrent grant must succeed on retry after the move');
      }
      overlaps[kind] = { guard: guardResult, peer: peerResult, peerGrantPresent, retrySucceeded };
      if (guardResult.status === 'committed') resetFixture();
      else psql('revoke create on schema private from chat_receipt_writer; set role postgres; revoke chat_receipt_writer from postgres; reset role;');
    }
    console.log(JSON.stringify({ isolatedNetwork: 'none', actualMigrationBlock: true, collisionFailsWithoutMutation: true, uncommittedRoleInvisibleToConcurrentGrant: true, rollbackRestoresOriginalAndRemovesTemporaryRole: true, failureWithActiveDependenciesRollsBack: true, temporaryRoleRemoved: true, originalFunctionIdentityOwnerStoredAclAndBodyRetained: true, schemaAclRetained: true, inheritedMembershipRetained: true, noncooperatingCommittedRoleAndSchemaGrantsSurvived: results, afterGrantOverlaps: overlaps, stagingQualified: false, localManagedHookEnabled: managedHook, fullHostedConfigurationAttested: false }));
  } finally {
    if (id && /^[a-f0-9]{64}$/.test(id)) { command(['rm','-f',id], { timeout: 30000 }); console.log('fixtureStopped: true'); }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
