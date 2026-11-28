// Extend the existing pinned, synthetic DR2 fixture without changing it.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const harness = path.join(__dirname, 'test-chat-dr2-activation-local.cjs');
let source = readFileSync(harness, 'utf8');
function replaceExactlyOnce(needle, replacement) {
  if (source.split(needle).length !== 2) throw new Error('Unexpected DR2 harness hook');
  source = source.replace(needle, () => replacement);
}
const migration = "  '20261121102000_chat_dr2_transport_enforcement.sql',";
replaceExactlyOnce(migration, migration + "\n  '20261125234928_chat_read_preference_revision.sql',");
const healthy = "  assert.equal(routeState('healthy-edge-mode'), 'normal');";
replaceExactlyOnce(healthy, healthy + `
  const pref = json('normal-preference-snapshot', claims(owner, session) + 'select public.rpc_get_chat_read_preference_snapshot();');
  const identity = discover('normal-guarded-generation');
  const guarded = claims(owner, session) + "select public.rpc_ack_chat_read_if_preference_unchanged('" + sender +
    "', array['ffffffff-ffff-4fff-8fff-ffffffffffff'::uuid], '" + pref.revision + "','" + identity.generationId + "','" + identity.targetId + "');";
  assert.equal(json('normal-guarded-receipt', guarded).kind, 'ineligible');
  const stale = claims(owner, session) + "select public.rpc_ack_chat_read_if_preference_unchanged('" + sender +
    "', array['ffffffff-ffff-4fff-8fff-ffffffffffff'::uuid], '" + pref.revision + "','ffffffff-ffff-4fff-8fff-fffffffffff1','" + identity.targetId + "');";
  assert.equal(json('stale-generation-reused-revision', stale).kind, 'withheld');
  const cleanupOwner = 'e0220000-0000-4000-8000-000000000001';
  const cleanupRequest = 'e0220000-0000-4000-8000-000000000002';
  sql('cleanup-fixture', "insert into auth.users(id) values ('" + cleanupOwner + "'); insert into public.account_deletion_requests(id,user_id,reason_keys,status) values ('" + cleanupRequest + "','" + cleanupOwner + "',array['test'],'requested');");
  sql('cleanup-preference', "set role authenticated; select set_config('request.jwt.claim.sub','" + cleanupOwner + "',false); select public.rpc_set_chat_read_receipt_preference(false);");
  const serviceClaim = "set role service_role; select set_config('request.jwt.claims','{\\\"role\\\":\\\"service_role\\\"}',false);";
  sql('cleanup-job-prepared', serviceClaim + " select public.rpc_prepare_chat_preference_cleanup('" + cleanupRequest + "','" + identity.generationId + "','" + identity.targetId + "');");
  sql('cleanup-owner-soft-deleted', "update auth.users set deleted_at=clock_timestamp() where id='" + cleanupOwner + "';");
  receipt.cases.push('Guarded preference receipt checks DR2 ordinary admission before message work');
`);
const writer = "  await withOpenWriter('lock table private.chat_mutation_events in row exclusive mode;', async () => {";
replaceExactlyOnce(writer, '  await withOpenWriter(guarded, async () => {');
const fenced = "  const fenced = json('explicit-fence', ownerOperation + fence());";
replaceExactlyOnce(fenced, fenced + `
  sql('fenced-guarded-read-rejected', guarded, { expected: /PT426: CHAT_CLIENT_UPGRADE_REQUIRED/ });
  sql('fenced-cleanup-direct-rejected', serviceClaim + " select public.rpc_clear_deleted_chat_preference_revision('" + cleanupRequest + "','" + cleanupOwner + "');", { expected: /CHAT_RECOVERY_HOLD|CHAT_CLIENT_UPGRADE_REQUIRED/ });
  assert.equal(sql('fenced-cleanup-retains-ledger', "select count(*) from private.chat_read_preference_revision_ledger where user_id='" + cleanupOwner + "';"), '1');
  receipt.cases.push('A pre-fence deletion job cannot erase a revision while DR2 admission is fenced');
`);
const testModule = new Module(harness, module);
testModule.filename = harness;
testModule.paths = Module._nodeModulePaths(__dirname);
testModule._compile(source, harness);
