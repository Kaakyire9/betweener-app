/* global __dirname */
// Prepares the scoped Storage-role variant. This script never opens or runs SQL.
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { createHash } = require('node:crypto');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const projectRef = 'xsgzxadwuxuziubglvps';
const root = path.resolve(__dirname, '..');
const sourcePath = 'supabase/operations/chat-maintenance-bootstrap.sql';
const frozenSha256 = '7a1e5d907f74790a158c1b2240fe9aa38cd9f447473b956daecbbc9a56b34317';
const manifestPath = 'docs/releases/betweener-1-2-0-chat-maintenance-candidate-delta.json';
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const begin = 'begin;\n';
const storageAlter = 'alter table storage.objects enable always trigger a_chat_maintenance_fence_write;\n';
const assumeOwner = 'set local role supabase_storage_admin;\n';
const restoreLogin = 'set local role none;\n';

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function singleAnchor(source, anchor) {
  const index = source.indexOf(anchor);
  assert.notEqual(index, -1, `Missing approved SQL anchor ${anchor.trim()}`);
  assert.equal(source.indexOf(anchor, index + anchor.length), -1, `Multiple approved SQL anchors ${anchor.trim()}`);
  return index;
}

function preparePayload(source, runId) {
  assert.match(runId ?? '', uuidPattern, 'Provide a lowercase UUID as --run-id');
  assert.equal(sha256(source), frozenSha256, 'Frozen bootstrap bytes changed');
  const text = source.toString('utf8');
  assert.ok(Buffer.from(text, 'utf8').equals(source), 'Source must round-trip through UTF-8');
  const beginEnd = singleAnchor(text, begin) + begin.length;
  const alterIndex = singleAnchor(text, storageAlter);
  const alterEnd = alterIndex + storageAlter.length;
  assert.ok(beginEnd < alterIndex && text.endsWith('\ncommit;\n'), 'Unexpected transaction structure');
  const runTag = `betweener-chat-bootstrap-${runId}`;
  const checks = `set local lock_timeout = '5s';

do $runner_guard$
begin
  if pg_catalog.current_database() <> 'postgres' or session_user <> 'postgres'
    or current_user <> 'postgres' or pg_catalog.current_setting('role') <> 'none'
    or pg_catalog.current_setting('application_name') <> '${runTag}'
    or pg_catalog.current_setting('lock_timeout') <> '5s'
    or pg_catalog.pg_stat_get_backend_start(pg_catalog.pg_backend_pid()) is null
  then
    raise exception 'CHAT_BOOTSTRAP_RUNNER_ATTESTATION_FAILED' using errcode = '42501';
  end if;
  if (select pg_catalog.pg_get_userbyid(relowner) from pg_catalog.pg_class
        where oid = pg_catalog.to_regclass('storage.objects')) is distinct from 'supabase_storage_admin'
    or not pg_catalog.pg_has_role(session_user, 'supabase_storage_admin', 'SET')
    or not pg_catalog.has_schema_privilege('supabase_storage_admin', 'storage', 'USAGE')
  then
    raise exception 'CHAT_BOOTSTRAP_STORAGE_OWNER_PATH_REQUIRED' using errcode = '42501';
  end if;
end;
$runner_guard$;

select pg_catalog.jsonb_build_object(
  'database', pg_catalog.current_database(), 'login', session_user, 'effective_role', current_user,
  'role_setting', pg_catalog.current_setting('role'), 'lock_timeout', pg_catalog.current_setting('lock_timeout'),
  'pid', pg_catalog.pg_backend_pid(), 'backend_start', pg_catalog.pg_stat_get_backend_start(pg_catalog.pg_backend_pid()),
  'run_tag', pg_catalog.current_setting('application_name')
) as chat_bootstrap_runner;
`;
  const confirmRestoredRole = `do $restored_role$
begin
  if current_user <> session_user or pg_catalog.current_setting('role') <> 'none'
    or not exists (select 1 from pg_catalog.pg_trigger
      where tgrelid = 'storage.objects'::regclass
        and tgname = 'a_chat_maintenance_fence_write' and tgenabled = 'A')
  then
    raise exception 'CHAT_BOOTSTRAP_STORAGE_FENCE_ATTESTATION_FAILED' using errcode = '42501';
  end if;
end;
$restored_role$;
`;
  const payload = text.slice(0, beginEnd) + checks + text.slice(beginEnd, alterIndex) + assumeOwner
    + storageAlter + restoreLogin + confirmRestoredRole + text.slice(alterEnd);
  assert.ok(Buffer.from(payload.replace(checks, '').replace(assumeOwner, '')
    .replace(restoreLogin + confirmRestoredRole, '')).equals(source), 'Could not recover exact frozen source');
  return { runTag, payload: Buffer.from(payload) };
}

function main(args) {
  assert.equal(args.length, 2, 'Usage: node scripts/prepare-chat-staging-bootstrap.cjs --run-id <lowercase UUID>');
  assert.equal(args[0], '--run-id', 'Expected --run-id');
  const manifest = JSON.parse(readFileSync(path.join(root, manifestPath), 'utf8'));
  assert.equal(manifest.target, projectRef, 'Staging manifest target differs');
  assert.equal(manifest.sqlBootstrap.path, sourcePath, 'Frozen bootstrap path differs');
  assert.equal(manifest.sqlBootstrap.sha256, frozenSha256, 'Frozen manifest digest differs');
  const source = readFileSync(path.join(root, sourcePath));
  assert.equal(source.length, manifest.sqlBootstrap.bytes, 'Frozen bootstrap length differs');
  const runId = args[1];
  const { runTag, payload } = preparePayload(source, runId);
  const outputDir = path.join('.tmp', 'chat-staging-db-operator', 'payloads', runId);
  mkdirSync(path.join(root, outputDir), { recursive: true, mode: 0o700 });
  const payloadPath = path.join(outputDir, 'bootstrap-role-switch.sql');
  const receiptPath = path.join(outputDir, 'preparation-receipt.json');
  const receipt = {
    stageProject: projectRef,
    runTag,
    frozenBootstrap: { path: sourcePath, sha256: frozenSha256, bytes: source.length },
    preparedPayload: { path: payloadPath, sha256: sha256(payload), bytes: payload.length },
    requiresApprovedExecutionWrapper: true,
    requiredPsqlArguments: ['-X', '--no-password', '--set=ON_ERROR_STOP=1'],
    stagingAuthority: 'UNVERIFIED',
    executionAuthorized: false,
    executionAttempted: false,
    hostedOperations: 0,
  };
  writeFileSync(path.join(root, payloadPath), payload, { flag: 'wx', mode: 0o600 });
  writeFileSync(path.join(root, receiptPath), `${JSON.stringify(receipt, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  process.stdout.write(`${JSON.stringify({ ...receipt, receiptPath }, null, 2)}\n`);
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { preparePayload };
