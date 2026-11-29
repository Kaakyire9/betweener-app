/* global __dirname */
// Research preflight only. Applies the repository baseline to an empty,
// network-disabled disposable cluster with explicitly synthetic roles.
// Does not connect to or copy any existing database, archive, or user rows.
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { readFileSync, readdirSync, mkdirSync, mkdtempSync } = require('node:fs');
const path = require('node:path');
const { createDockerRunner, SQL_TIMEOUT_MS } = require('./lib/connect-test-runtime.cjs');

// Full historical replay is intentionally bounded, including on slower hosts.
const historyDeadlineMs = 25 * 60 * 1000;
const historyDeadline = Date.now() + historyDeadlineMs;
const image = 'sha256:4a4ed8cb814876a1726eb389ddfe2b1c3459e998e0468f0ac6b58aef45e8ebd9';
const name = `bmre-repo-baseline-${randomBytes(8).toString('hex')}`;
const root = path.resolve(__dirname, '..');
const isHistoryChat = process.argv.includes('--history-chat');
const isDisposableCutover = process.argv.includes('--disposable-cutover');
if (isDisposableCutover && !isHistoryChat) {
  throw new Error('--disposable-cutover requires --history-chat');
}
const receipt = isHistoryChat ? require('./lib/bmre-repo-history-receipt.cjs').createReceipt(root, image) : null;
const read = (name) => receipt ? receipt.read(name) : readFileSync(path.join(root, name), 'utf8');
const sql = read('supabase/migrations/20260713034644_remote_production_baseline.sql');
let receiptDir;
if (receipt) {
  receipt.record.historyDeadlineMs = historyDeadlineMs;
  receipt.record.cutoverRequired = isDisposableCutover;
  mkdirSync(path.join(root, '.tmp'), { recursive: true });
  receiptDir = mkdtempSync(path.join(root, '.tmp', 'bmre-synthetic-history-'));
  for (const name of ['scripts/test-bmre-repo-baseline-feasibility.cjs',
    'scripts/lib/bmre-repo-history-receipt.cjs', 'scripts/lib/bmre-repo-history-inventory.cjs',
    'scripts/lib/bmre-synthetic-dr2-promotion.cjs', 'scripts/lib/connect-test-runtime.cjs']) read(name);
}
let cutover;
let cutoverArtifacts;
if (isDisposableCutover) {
  const cutoverLibrary = read('scripts/lib/bmre-staging-cutover-units.cjs');
  const artifactLibrary = read('scripts/lib/bmre-disposable-cutover-artifacts.cjs');
  assert.ok(cutoverLibrary.length > 0 && artifactLibrary.length > 0);
  cutover = require('./lib/bmre-staging-cutover-units.cjs').loadCutoverUnits({ rootDir: root });
  for (const relative of [cutover.manifestPath, cutover.bootstrap.path,
    ...cutover.migrations.map((item) => item.path)]) read(relative);
  cutoverArtifacts = require('./lib/bmre-disposable-cutover-artifacts.cjs')
    .loadDisposableCutoverArtifacts({ rootDir: root, read });
}
const { sync: docker } = createDockerRunner();
const command = (args, options) => docker(['--context', 'desktop-linux', ...args], options);
const startup = `unset PGHOST PGHOSTADDR PGPORT PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD PGPASSFILE
export PATH="/nix/var/nix/profiles/default/bin:$PATH"
initdb -D /baseline/data -U supabase_admin --auth-local=trust --auth-host=reject --no-sync --locale=C -E UTF8 >/dev/null
exec postgres -D /baseline/data -c listen_addresses= -c unix_socket_directories=/baseline -c shared_buffers=32MB -c shared_preload_libraries=pg_cron,pg_net,pg_stat_statements -c cron.database_name=chat_m12_fixture -c cron.launch_active_jobs=off`;
const roles = `
create role postgres superuser login;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create role authenticator nologin;
create role supabase_auth_admin nologin;
create role supabase_storage_admin nologin;
create role supabase_realtime_admin nologin;
create role dashboard_user nologin;
create role supabase_functions_admin nologin;
create schema auth authorization supabase_auth_admin;
create schema storage authorization supabase_storage_admin;
create schema realtime authorization supabase_realtime_admin;
create schema extensions;
create schema vault;
-- Provider-created publication represented only for schema replay. It does not
-- reproduce the managed Realtime service or its authorization behavior.
create publication supabase_realtime;
-- Realtime policy DDL needs these names. The always-null topic prevents this
-- stand-in from claiming to authorize a real Realtime broadcast.
create table realtime.messages (extension text, topic text);
alter table realtime.messages enable row level security;
create function realtime.topic() returns text language sql stable as $$ select null::text $$;
-- The checked-in Chat trigger passes two rows of the same table type. Suppress
-- this side effect only inside this network-none fixture; this is not a test
-- of actual Realtime dispatch, authorization, or client delivery.
create function realtime.broadcast_changes(text, text, text, name, name, anyelement, anyelement)
returns void language plpgsql as $$ begin return; end $$;
create table auth.users (
  id uuid primary key, deleted_at timestamptz, is_anonymous boolean, banned_until timestamptz
);
-- Empty stand-in supplies only the columns referenced by checked-in migration
-- DDL. No Auth session is fabricated or asserted valid by this probe.
create table auth.sessions (id uuid primary key, user_id uuid, created_at timestamptz, updated_at timestamptz, not_after timestamptz);
-- Minimal disposable Storage stand-ins for replaying policy DDL. Neither this
-- table nor the parser below implements the managed Storage service.
create table storage.objects (id uuid primary key, bucket_id text, name text, owner_id text, metadata jsonb);
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name, '/'))[1:greatest(array_length(string_to_array(name, '/'), 1) - 1, 0)]
$$;
-- A deliberately minimal stand-in, not an Auth compatibility implementation.
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create function auth.role() returns text language sql stable as $$
  select nullif(current_setting('request.jwt.claim.role', true), '')
$$;
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb)
$$;
`;

if ((process.argv.includes('--history') || process.argv.includes('--history-chat')) && process.argv.includes('--chat-foundation')) {
  throw new Error('Select exactly one research probe');
}

let id;
let step = 'bootstrap';
try {
  if (process.env.DOCKER_HOST || process.env.DOCKER_CONTEXT) throw new Error('Clear Docker endpoint overrides');
  console.log('Research preflight: this incomplete synthetic provider bootstrap is expected to fail until its prerequisites are supplied.');
  console.log(`Repository baseline SHA256 ${createHash('sha256').update(sql).digest('hex')}`);
  id = command(['run', '-d', '--pull=never', '--network=none', '--name', name, '--cpus=1', '--memory=1g', '--pids-limit=100', '--read-only', '--no-healthcheck', '--tmpfs', '/baseline:rw,nosuid,nodev,size=768m,mode=1777', '--user', 'postgres', '--entrypoint', '/bin/sh', image, '-ec', startup], { timeout: 45000 }).trim();
  assert.match(id, /^[a-f0-9]{64}$/);
  assert.equal(JSON.parse(command(['inspect', '--format', '{{json .HostConfig.NetworkMode}}', id])), 'none');
  if (receipt) receipt.record.networkMode = 'none';
  command(['exec', id, '/bin/sh', '-ec', 'export PATH="/nix/var/nix/profiles/default/bin:$PATH"; for i in $(seq 1 90); do pg_isready -h /baseline -U supabase_admin -d postgres >/dev/null 2>&1 && exit 0; sleep 1; done; exit 1'], { timeout: 100000 });
  const bootstrapArgs = ['exec', '-i', id, 'psql', '-h', '/baseline', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'];
  command(bootstrapArgs, { input: 'create database chat_m12_fixture template template0;', timeout: SQL_TIMEOUT_MS });
  const args = ['exec', '-i', id, 'psql', '-h', '/baseline', '-U', 'supabase_admin', '-d', 'chat_m12_fixture', '-X', '-q', '-v', 'ON_ERROR_STOP=1'];
  command(args, { input: roles, timeout: SQL_TIMEOUT_MS });
  try {
    step = 'repository schema';
    command([...args, '--single-transaction'], { input: sql, timeout: SQL_TIMEOUT_MS });
    console.log('Repository baseline applied to the synthetic empty cluster. This alone does not qualify the DR2 chain.');
    if (process.argv.includes('--history') || process.argv.includes('--history-chat')) {
      // Chronological repository replay is a dependency discovery experiment.
      // It is not a claim that this is the staged migration ledger. Execute
      // each file separately, since some require nontransactional DDL.
      const migrationDir = path.join(__dirname, '../supabase/migrations');
      const files = readdirSync(migrationDir).filter((name) =>
        /^[0-9]{14}_[a-z0-9_]+\.sql$/.test(name)
        && name > '20260713034644_remote_production_baseline.sql'
        && name < '20261119120000_chat_conversation_authority.sql').sort();
      for (const name of files) {
        step = name;
        if (Date.now() > historyDeadline) throw new Error('Synthetic history replay exceeded its 25-minute admission deadline');
        if (name === '20261006150000_push_environment_provenance_hardening.sql') {
          // The existing migration accepts only known project hosts. This
          // synthetic path and null secret are confined to the network-none
          // cluster; no provider or push endpoint is contacted.
          command(args, { input: `insert into private.push_config(id, webhook_url, webhook_secret)
            values (1, 'https://xsgzxadwuxuziubglvps.supabase.co/__synthetic_fixture_no_dispatch__', null)
            on conflict (id) do update set webhook_url=excluded.webhook_url, webhook_secret=null;`, timeout: SQL_TIMEOUT_MS });
          console.log('Seeded synthetic staging-shaped push metadata with no secret');
        }
        if (name === '20261007223000_circle_staging_readiness_hardening.sql') {
          // The staging migration requires an admin profile. Reuse the
          // repository's explicitly synthetic identities, never target rows.
          const legacySeed = read('supabase/tests/fixtures/relationship_acceptance_legacy.sql');
          const boundary = legacySeed.indexOf('insert into public.intent_requests');
          if (boundary < 0) throw new Error('Synthetic seed boundary missing');
          command([...args, '--single-transaction'], { input: `${legacySeed.slice(0, boundary)}
            insert into public.internal_admins(user_id, role)
            values ('e0110000-0000-4000-8000-000000000001', 'operations');`, timeout: SQL_TIMEOUT_MS });
          console.log(`Seeded synthetic-only admin and profiles ${createHash('sha256').update(legacySeed).digest('hex')}`);
        }
        if (name === '20261028064220_relationship_acceptance_authority.sql' && process.argv.includes('--history-chat')) {
          const seed = read('supabase/tests/fixtures/chat_certification_legacy_m16.sql');
          command([...args, '--single-transaction'], { input: seed, timeout: SQL_TIMEOUT_MS });
          console.log(`Seeded synthetic historical Chat pair ${createHash('sha256').update(seed).digest('hex')}`);
        }
        const migration = read(`supabase/migrations/${name}`);
        command(args, { input: migration, timeout: SQL_TIMEOUT_MS });
        if (receipt) receipt.record.history.push({ name, sha256: createHash('sha256').update(migration).digest('hex') });
        console.log(`Applied history probe ${name} ${createHash('sha256').update(migration).digest('hex')}`);
      }
      console.log(`Synthetic repository history applied ${files.length} files; target equivalence is not established.`);
      if (process.argv.includes('--history-chat')) {
        step = 'synthetic populated-table metadata inventory';
        const inventory = JSON.parse(command([...args, '-A', '-t'], { input: `
          create temporary table bmre_populated(name text, n bigint);
          do $inventory$ declare item record; n bigint; begin
            for item in select schemaname,tablename from pg_tables
              where schemaname <> 'information_schema' and schemaname !~ '^pg_'
              order by schemaname,tablename loop
              execute format('select count(*) from %I.%I',item.schemaname,item.tablename) into n;
              if n > 0 then insert into bmre_populated values (item.schemaname||'.'||item.tablename,n); end if;
            end loop;
          end $inventory$;
          select json_build_object(
            'tables', coalesce((select json_agg(json_build_object('table',name,'count',n) order by name) from bmre_populated),'[]'::json),
            'socketOnly', inet_server_addr() is null and current_setting('listen_addresses') = '',
            'cronDisabled', current_setting('cron.launch_active_jobs') = 'off',
            'syntheticUsersOnly', not exists(select 1 from auth.users where id::text !~ '^e0110000-0000-4000-8000-'),
            'nullPushSecret', not exists(select 1 from private.push_config where webhook_secret is not null)
          );`, timeout: SQL_TIMEOUT_MS }).trim());
        require('./lib/bmre-repo-history-inventory.cjs').verifyHistoryInventory(inventory);
        receipt.record.inventory = inventory;
        console.log(`Synthetic history exact populated-table inventory passed: ${inventory.tables.length} tables, socket-only, Cron disabled, synthetic users, null push secret`);
        const psql = (input) => command([...args, '-A', '-t'], { input, timeout: SQL_TIMEOUT_MS });
        const sqlLiteral = (value) => `'${String(value).replaceAll("'", "''")}'`;
        const jobNames = "'chat-attachment-retention','moderation-evidence-retention'," +
          "'push-notification-event-dispatch','push-notification-event-retention'";
        const fenceSyntheticJobs = () => {
          const beforeJobs = JSON.parse(psql(
            `select coalesce(json_agg(json_build_object('name',jobname,'active',active) order by jobname),'[]'::json)
             from cron.job where jobname in (${jobNames});`).trim());
          command(args, { input: `select cron.alter_job(job_id := jobid, active := false)
            from cron.job where jobname in (${jobNames}) and active;`, timeout: SQL_TIMEOUT_MS });
          const afterJobs = JSON.parse(psql(
            `select coalesce(json_agg(json_build_object('name',jobname,'active',active) order by jobname),'[]'::json)
             from cron.job where jobname in (${jobNames});`).trim());
          assert.ok(afterJobs.every((job) => job.active === false));
          assert.deepEqual(afterJobs.map((job) => job.name), beforeJobs.map((job) => job.name));
          receipt.record.syntheticCronJobs = { before: beforeJobs, after: afterJobs,
            limitation: 'disposable database rows only; external schedulers and workers not tested' };
          receipt.record.assertions.syntheticCronJobsFenced = true;
        };
        const artifactRows = (phase, artifacts) => artifacts.map((artifact) => `(
          ${sqlLiteral(artifact.route)}, ${sqlLiteral(phase)}, ${sqlLiteral(artifact.sha256)},
          ${artifact.verifyJwt ? 'true' : 'false'}, ${sqlLiteral(JSON.stringify(artifact.descriptor))}::jsonb
        )`).join(',\n');
        const upsertArtifacts = (phase, artifacts, transactionEnd = 'commit') => `
          begin;
          insert into private.bmre_cutover_edge_artifacts(route, phase, artifact_sha256, verify_jwt, descriptor)
          values ${artifactRows(phase, artifacts)}
          on conflict (route) do update set phase=excluded.phase, artifact_sha256=excluded.artifact_sha256,
            verify_jwt=excluded.verify_jwt, descriptor=excluded.descriptor, deployed_at=clock_timestamp();
          ${transactionEnd};`;
        const readArtifactRegistry = () => JSON.parse(psql(`
          select coalesce(json_agg(json_build_object('route',route,'phase',phase,'sha256',artifact_sha256,
            'verifyJwt',verify_jwt) order by route),'[]'::json)
          from private.bmre_cutover_edge_artifacts;`).trim());
        let cutoverStarted = false;
        let cutoverRevision = null;
        const beginDisposableCutover = () => {
          assert.ok(isDisposableCutover && cutover && cutoverArtifacts);
          step = 'disposable cutover bootstrap and ingress hold';
          command(args, { input: `
            update private.push_config set
              webhook_url='https://xsgzxadwuxuziubglvps.supabase.co/functions/v1/push-notifications',
              webhook_secret=null where id=1;
            insert into private.push_application_config(id,app_environment,application_id,expo_project_id)
            values(true,'staging','com.aduboffour.betweener.staging','7f38a835-2da7-419b-a20b-e1a12e021547')
            on conflict(id) do update set app_environment=excluded.app_environment,
              application_id=excluded.application_id, expo_project_id=excluded.expo_project_id,
              updated_at=clock_timestamp();`, timeout: SQL_TIMEOUT_MS });
          command(args, { input: cutover.bootstrap.bytes.toString('utf8'), timeout: SQL_TIMEOUT_MS });
          const initial = JSON.parse(psql('select public.rpc_chat_maintenance_state();').trim());
          assert.deepEqual(initial, { held: false, revision: '0' });
          command(args, { input: `
            create table private.bmre_cutover_edge_artifacts(
              route text primary key check(route ~ '^[a-z0-9][a-z0-9_-]{0,62}$'),
              phase text not null check(phase in ('held-source','candidate-source-graph')),
              artifact_sha256 text not null check(artifact_sha256 ~ '^[0-9a-f]{64}$'),
              verify_jwt boolean not null,
              descriptor jsonb not null,
              deployed_at timestamptz not null default clock_timestamp()
            );
            revoke all on private.bmre_cutover_edge_artifacts from public,anon,authenticated,service_role;`, timeout: SQL_TIMEOUT_MS });
          const held = cutoverArtifacts.held.routes.map((route) => ({
            route, sha256: cutoverArtifacts.held.sha256, verifyJwt: true,
            descriptor: { kind: 'held-source', path: cutoverArtifacts.held.path,
              bytes: cutoverArtifacts.held.bytes },
          }));
          command(args, { input: upsertArtifacts('held-source', held), timeout: SQL_TIMEOUT_MS });
          const heldReadback = readArtifactRegistry();
          assert.equal(heldReadback.length, held.length);
          assert.ok(heldReadback.every((item) => item.phase === 'held-source'
            && item.sha256 === cutoverArtifacts.held.sha256 && item.verifyJwt));

          command(args, { input: `
            begin;
            select set_config('request.jwt.claim.role','service_role',true);
            select public.rpc_service_chat_storage_begin('10000000-0000-4000-8000-000000000001',
              '20000000-0000-4000-8000-000000000001',0,'chat-attachment-retention','remove',
              'chat-media','${'1'.repeat(64)}',300);
            select public.rpc_service_chat_storage_begin('10000000-0000-4000-8000-000000000002',
              '20000000-0000-4000-8000-000000000002',0,'moderation-evidence-retention','remove',
              'moderation-quarantine','${'2'.repeat(64)}',300);
            select public.rpc_service_chat_storage_begin('10000000-0000-4000-8000-000000000003',
              '20000000-0000-4000-8000-000000000003',0,'get_signed_viewonce_url','signed_read',
              'view-once-moderation','${'3'.repeat(64)}',300);
            commit;`, timeout: SQL_TIMEOUT_MS });
          const heldState = JSON.parse(psql(
            "select private.chat_maintenance_transition(0,true,'30000000-0000-4000-8000-000000000001');").trim());
          assert.deepEqual(heldState, { held: true, revision: '1' });
          cutoverRevision = 1;
          fenceSyntheticJobs();
          const activeDrain = JSON.parse(psql('select private.chat_maintenance_storage_drain_state();').trim());
          assert.equal(activeDrain.active, 3);
          assert.equal(activeDrain.ready, false);
          command(args, { input: `
            begin;
            select set_config('request.jwt.claim.role','service_role',true);
            select public.rpc_service_chat_storage_finish('10000000-0000-4000-8000-000000000001',
              '20000000-0000-4000-8000-000000000001','succeeded');
            select public.rpc_service_chat_storage_finish('10000000-0000-4000-8000-000000000002',
              '20000000-0000-4000-8000-000000000002','uncertain');
            select public.rpc_service_chat_storage_finish('10000000-0000-4000-8000-000000000003',
              '20000000-0000-4000-8000-000000000003','grant_issued',clock_timestamp()+interval '1 hour');
            commit;
            select private.chat_maintenance_reconcile_storage_operation(
              '10000000-0000-4000-8000-000000000002','synthetic direct operator reconciliation','${'4'.repeat(64)}');
            do $blocked$ begin
              begin
                perform private.chat_maintenance_transition(1,false,'30000000-0000-4000-8000-000000000002');
                raise exception 'CUTOVER_REOPENED_BEFORE_DRAIN';
              exception when sqlstate '55000' then
                if sqlerrm <> 'CHAT_MAINTENANCE_STORAGE_NOT_DRAINED' then raise; end if;
              end;
            end $blocked$;`, timeout: SQL_TIMEOUT_MS });
          const blockedDrain = JSON.parse(psql('select private.chat_maintenance_storage_drain_state();').trim());
          assert.equal(blockedDrain.active, 0);
          assert.equal(blockedDrain.uncertain, 0);
          assert.equal(blockedDrain.unexpiredGrants, 1);
          assert.equal(blockedDrain.ready, false);
          receipt.record.disposableCutover = {
            mode: 'network-isolated-source-graph-and-database-orchestration',
            manifestSha256: cutover.manifestSha256,
            bootstrapSha256: cutover.bootstrap.sha256,
            heldArtifactReadback: true,
            heldRoutes: heldReadback,
            preMigrationRollback: false,
            attachedMigrationIds: [],
            artifactRollbackReadback: false,
            candidateArtifactReadback: false,
            candidateSetSha256: cutoverArtifacts.candidateSetSha256,
            candidateRoutes: [],
            drain: {
              blockedWithActiveOperations: activeDrain.active === 3 && activeDrain.ready === false,
              activeSettled: blockedDrain.active === 0,
              uncertainReconciled: blockedDrain.uncertain === 0,
              unexpiredGrantBlocked: blockedDrain.unexpiredGrants === 1 && blockedDrain.ready === false,
              legacyDrainAdvancedSynthetic: false,
              ready: false,
            },
            reopened: false,
            limitations: [
              'Edge deployment is modeled by exact local source graphs, not a Supabase Edge runtime or control plane.',
              'The 24-hour legacy capability window and signed-grant expiry are advanced synthetically.',
              'External service-key holders and already-running external requests are not present in this network-none fixture.',
            ],
          };
          cutoverStarted = true;
          console.log('Installed exact supported bootstrap, replaced three ingress routes with held source, entered revision 1 and drained synthetic workers/ledger blockers');
        };
        const finishDisposableCutover = () => {
          assert.ok(cutoverStarted && cutoverRevision === 1);
          step = 'disposable candidate artifact rollback and readiness-gated reopen';
          const candidates = cutoverArtifacts.routes.map((artifact) => ({
            route: artifact.route, sha256: artifact.sourceGraphSha256, verifyJwt: artifact.verifyJwt,
            descriptor: { kind: 'candidate-source-graph', entry: artifact.entry,
              files: artifact.files, externalImports: artifact.externalImports },
          }));
          command(args, { input: upsertArtifacts('candidate-source-graph', candidates, 'rollback'), timeout: SQL_TIMEOUT_MS });
          const rollbackReadback = readArtifactRegistry();
          assert.equal(rollbackReadback.length, 3);
          assert.ok(rollbackReadback.every((item) => item.phase === 'held-source'
            && item.sha256 === cutoverArtifacts.held.sha256));
          receipt.record.disposableCutover.artifactRollbackReadback = true;
          command(args, { input: upsertArtifacts('candidate-source-graph', candidates), timeout: SQL_TIMEOUT_MS });
          const candidateReadback = readArtifactRegistry();
          assert.equal(candidateReadback.length, candidates.length);
          for (const candidate of candidates) {
            assert.deepEqual(candidateReadback.find((item) => item.route === candidate.route), {
              route: candidate.route, phase: 'candidate-source-graph', sha256: candidate.sha256,
              verifyJwt: candidate.verifyJwt,
            });
          }
          receipt.record.disposableCutover.candidateArtifactReadback = true;
          receipt.record.disposableCutover.candidateRoutes = candidateReadback;
          command(args, { input: `
            update private.chat_maintenance_storage_operations
            set safe_after=clock_timestamp()-interval '1 second'
            where state='grant_issued' and safe_after > clock_timestamp();
            update private.chat_maintenance_control
            set legacy_storage_ingress_until=clock_timestamp()-interval '1 second'
            where singleton and held and revision=1;`, timeout: SQL_TIMEOUT_MS });
          const ready = JSON.parse(psql('select private.chat_maintenance_storage_drain_state();').trim());
          assert.equal(ready.ready, true);
          assert.equal(ready.active, 0);
          assert.equal(ready.uncertain, 0);
          assert.equal(ready.unexpiredGrants, 0);
          const reopened = JSON.parse(psql(
            "select private.chat_maintenance_transition(1,false,'30000000-0000-4000-8000-000000000003');").trim());
          assert.deepEqual(reopened, { held: false, revision: '2' });
          receipt.record.disposableCutover.drain.legacyDrainAdvancedSynthetic = true;
          receipt.record.disposableCutover.drain.ready = true;
          receipt.record.disposableCutover.reopened = true;
          receipt.record.disposableCutover.reopenState = reopened;
          console.log('Candidate source-graph rollback/readback passed; exact hashes committed and revision 2 reopened only after the synthetic drain became ready');
        };
        const chain = [
          '20261119120000_chat_conversation_authority.sql',
          '20261119121000_chat_attachment_authority.sql',
          '20261119122000_chat_relationship_authority.sql',
          '20261119123000_chat_message_write_authority.sql',
          '20261119124000_chat_canonical_receipts.sql',
          '20261119125000_chat_media_publication_recovery.sql',
          '20261119126000_chat_mutation_feed.sql',
          '20261119130000_chat_media_terminal_outcome_authority.sql',
          '20261119131000_chat_terminal_decision_retention.sql',
          '20261120215258_chat_recovery_generation.sql',
          '20261120232814_chat_authorized_recovery_contract.sql',
          '20261120235124_chat_recovery_mobile_live.sql',
          '20261121090000_chat_dr1_recovered_projection.sql',
          '20261121091000_chat_dr1_recovered_media_authority.sql',
          '20261121100000_chat_dr2_controlled_activation.sql',
          '20261121101000_chat_dr2_permit_renewal.sql',
          '20261121102000_chat_dr2_transport_enforcement.sql',
          '20261121103000_chat_dr2a_privileged_containment.sql',
          '20261125234928_chat_read_preference_revision.sql',
          '20261126072200_chat_private_unread_revision.sql',
          '20261126080022_chat_summary_writer_execution.sql',
          '20261126084908_chat_legacy_read_privacy_containment.sql',
          '20261126094724_chat_legacy_summary_private_unread.sql',
          '20261126095449_chat_legacy_canonical_delivery_bridge.sql',
          '20261129114706_chat_receipt_inner_acl_grantor_containment.sql',
        ];
        for (const name of chain) {
          step = name;
          if (Date.now() > historyDeadline) throw new Error('Synthetic history replay exceeded its 25-minute admission deadline');
          const migration = read(`supabase/migrations/${name}`);
          const unit = isDisposableCutover
            ? cutover.migrations.find((item) => path.basename(item.path) === name)
            : null;
          if (isDisposableCutover && unit && !cutoverStarted) {
            beginDisposableCutover();
            const rollbackSql = require('./lib/bmre-staging-cutover-units.cjs')
              .transactionFor(unit, cutoverRevision).replace(/commit;\s*$/i, 'rollback;\n');
            command(args, { input: rollbackSql, timeout: SQL_TIMEOUT_MS });
            assert.equal(psql("select to_regclass('private.chat_recovery_promotions') is null;").trim(), 't');
            receipt.record.disposableCutover.preMigrationRollback = true;
            console.log(`Rolled back the first exact candidate unit before committed apply ${unit.id}`);
          }
          if (unit) {
            const transaction = require('./lib/bmre-staging-cutover-units.cjs')
              .transactionFor(unit, cutoverRevision);
            command(args, { input: transaction, timeout: SQL_TIMEOUT_MS });
            const missingFences = Number(psql(`
              with candidates(name) as (values
                ('public.messages'),('public.message_edits'),('public.message_reactions'),('public.message_hides'),
                ('public.message_pins'),('public.message_views'),('public.message_attachments'),
                ('public.message_attachment_secrets'),('public.chat_conversation_summaries'),
                ('public.chat_prefs'),('public.chat_typing_state'),('public.approved_chat_media_objects'),
                ('public.chat_attachment_cancellations'),('public.chat_attachment_cleanup_queue'),
                ('public.chat_attachment_finalization_keys'),('public.chat_media_album_item_cancellations'),
                ('public.chat_image_moderation_receipts'),('public.view_once_moderation_receipts'),
                ('private.chat_private_message_seen'),('private.chat_read_preference_revision_ledger'),
                ('private.chat_read_preference_cleanup_jobs'),('private.chat_private_unread_revision')),
              present as (select to_regclass(name) relation from candidates where to_regclass(name) is not null)
              select count(*) from present where 2 <> (select count(*) from pg_trigger
                where tgrelid=present.relation and not tgisinternal and tgenabled='A'
                  and tgname in ('a_chat_maintenance_v2_fence_write','a_chat_maintenance_v2_fence_truncate'));
            `).trim());
            assert.equal(missingFences, 0, `Candidate table maintenance attachment missing after ${unit.id}`);
            receipt.record.disposableCutover.attachedMigrationIds.push(unit.id);
          } else {
            command(args, { input: migration, timeout: SQL_TIMEOUT_MS });
          }
          receipt.record.chain.push({ name, sha256: createHash('sha256').update(migration).digest('hex') });
          console.log(`Applied synthetic Chat chain ${name} ${createHash('sha256').update(migration).digest('hex')}`);
        }
        if (isDisposableCutover) finishDisposableCutover();
        step = 'synthetic DR2 normal and fenced assertions';
        const assertions = read('supabase/tests/fixtures/bmre_synthetic_dr2_normal_path.sql');
        command(args, { input: assertions, timeout: SQL_TIMEOUT_MS });
        receipt.record.assertions.normalAndFencedPrivacy = true;
        console.log(`Synthetic DR2 normal/fenced privacy assertions passed ${createHash('sha256').update(assertions).digest('hex')}`);
        if (!isDisposableCutover) {
          step = 'synthetic Cron job fence';
          fenceSyntheticJobs();
        }
        step = 'synthetic recovery promotion and hold assertions';
        require('./lib/bmre-synthetic-dr2-promotion.cjs').runSyntheticPromotion(psql);
        receipt.record.assertions.promotionAndHold = true;
      }
    }
    if (process.argv.includes('--chat-foundation')) {
      // This is a deliberately incomplete dependency probe, not a selection of
      // the staging migration history. Stop on the first missing prerequisite.
      for (const name of [
        '20260715103000_confirmed_reciprocal_age_preferences.sql',
        '20260830160000_circle_dating_discovery.sql',
        '20260901140000_profile_contact_solicitation_guard.sql',
      ]) {
        step = name;
        const prerequisite = readFileSync(path.join(__dirname, '../supabase/migrations', name), 'utf8');
        command([...args, '--single-transaction'], { input: prerequisite, timeout: SQL_TIMEOUT_MS });
        console.log(`Applied synthetic prerequisite ${name} ${createHash('sha256').update(prerequisite).digest('hex')}`);
      }
      step = 'synthetic relationship seed';
      const seed = readFileSync(path.join(__dirname, '../supabase/tests/fixtures/relationship_acceptance_legacy.sql'), 'utf8');
      const end = seed.indexOf('insert into public.intent_requests');
      if (end < 0) throw new Error('Synthetic seed boundary missing');
      command([...args, '--single-transaction'], { input: seed.slice(0, end), timeout: SQL_TIMEOUT_MS });
      for (const name of [
        '20261028064220_relationship_acceptance_authority.sql',
        '20261119120000_chat_conversation_authority.sql',
        '20261119121000_chat_attachment_authority.sql',
        '20261119122000_chat_relationship_authority.sql',
        '20261119123000_chat_message_write_authority.sql',
      ]) {
        step = name;
        const migration = readFileSync(path.join(__dirname, '../supabase/migrations', name), 'utf8');
        command([...args, '--single-transaction'], { input: migration, timeout: SQL_TIMEOUT_MS });
        console.log(`Applied synthetic foundation probe ${name} ${createHash('sha256').update(migration).digest('hex')}`);
      }
      console.log('Synthetic foundation DDL applied; staging equivalence and DR2 remain unqualified.');
    }
  } catch (error) {
    if (receipt) receipt.record.stoppedAt = step;
    const firstError = (error.stderr || '').split(/\r?\n/).find((line) => /^ERROR:/.test(line));
    const safeStops = new Set([
      'Synthetic history replay exceeded its 25-minute admission deadline',
      'Synthetic history inventory requires review before the Chat chain',
    ]);
    const detail = safeStops.has(error.message) ? error.message : firstError || error.code || 'local execution failed';
    console.log(`Synthetic probe stopped at ${step}: ${detail}`);
    process.exitCode = 1;
  }
} finally {
  try {
    if (id && /^[a-f0-9]{64}$/.test(id)) {
      command(['rm', '-fv', id]);
      if (receipt) receipt.record.containerRemoved = true;
      console.log('Removed disposable repository-baseline container.');
    }
  } finally {
    if (receipt) {
      const output = receipt.finish(receiptDir);
      console.log(`Local synthetic receipt: ${output}`);
      if (receipt.record.outcome !== 'pass') process.exitCode = 1;
    }
  }
}
