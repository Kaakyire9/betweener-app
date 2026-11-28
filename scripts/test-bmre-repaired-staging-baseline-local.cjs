/* global __dirname */
// Local-only extension of the synthetic history fixture. It models the observed
// receipt catalog before DR1/DR2 using synthetic roles and then executes both
// checked-in staging repair files with every original guard intact. This is
// not an attestation of staging, Supautils, or the actual migration executor.
// The repairs run as a synthetic non-superuser; the later suffix runs as the
// fixture administrator, a superuser.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const harness = path.join(__dirname, 'test-bmre-repo-baseline-feasibility.cjs');
let source = fs.readFileSync(harness, 'utf8');
const marker = '        for (const name of chain) {\n          step = name;';
if (source.split(marker).length !== 2) throw new Error('Synthetic chain boundary changed');
const injection = `        for (const name of chain) {
          step = name;
          if (name === '20261121090000_chat_dr1_recovered_projection.sql') {
            step = 'synthetic staging receipt catalog preconditions';
            read('scripts/test-bmre-repaired-staging-baseline-local.cjs');
            receipt.record.scope = 'local-synthetic-staging-repair-model-not-hosted';
            // Match the observed role owner, memberships and effective ACL for
            // this synthetic test, as in the existing receipt-permission fixture.
            command(args, { input: \`
              revoke usage on schema auth from chat_receipt_writer;
              alter function private.enforce_chat_client_message_write_v1() owner to postgres;
              alter function private.guard_canonical_chat_receipts() owner to postgres;
              alter function public.normalize_message_receipt_update() owner to postgres;
              grant chat_receipt_writer to postgres with admin true, inherit false, set false granted by supabase_admin;
              set role chat_receipt_writer;
              grant execute on function public.rpc_ack_chat_receipts(uuid,uuid[],boolean)
                to public, anon, authenticated, service_role;
              reset role;
              -- Model the observed non-superuser postgres, database ownership
              -- and auth USAGE; this does not install managed Supautils hooks.
              alter database chat_m12_fixture owner to postgres;
              grant usage on schema auth to postgres;
              alter role postgres nosuperuser bypassrls createrole createdb;\`, timeout: SQL_TIMEOUT_MS });
            receipt.record.syntheticStagingRepairs = [];
            for (const repair of [
              '20261125183007_chat_receipt_auth_schema_compatibility.sql',
              '20261125185553_chat_receipt_uid_fixed_search_path.sql',
            ]) {
              step = repair;
              const sql = read('supabase/migrations/' + repair);
              // Each exact file runs transactionally as postgres; no guards or
              // statements are modified. The synthetic postgres is non-superuser;
              // the surrounding fixture connection and later suffix use an administrator.
              command([...args, '--single-transaction'], { input: 'set role postgres;\\n' + sql, timeout: SQL_TIMEOUT_MS });
              receipt.record.syntheticStagingRepairs.push({ name: repair, sha256: createHash('sha256').update(sql).digest('hex') });
              console.log('Applied guarded synthetic staging receipt repair', repair);
            }
          }`;
source = source.replace(marker, () => injection);
if (!process.argv.includes('--history-chat')) process.argv.push('--history-chat');
const compiled = new Module(harness, module);
compiled.filename = harness;
compiled.paths = Module._nodeModulePaths(__dirname);
compiled._compile(source, harness);
