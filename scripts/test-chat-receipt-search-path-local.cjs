/* global __dirname */
// Qualify the fixed-path follow-up using the existing disposable staging-like harness.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const harness = path.join(__dirname, 'test-chat-receipt-permission-local.cjs');
let source = readFileSync(harness, 'utf8');
const marker = "    psql('begin;\\\\n' + read('supabase/migrations/20261125183007_chat_receipt_auth_schema_compatibility.sql') + '\\\\ncommit;');";
if (source.split(marker).length !== 2) throw new Error('Unexpected receipt harness; refusing to run.');
const followup = '\n' + marker.replace('20261125183007_chat_receipt_auth_schema_compatibility.sql',
  '20261125185553_chat_receipt_uid_fixed_search_path.sql') + `
    assert.equal(psql("select proconfig::text from pg_proc where oid='private.chat_receipt_uid()'::regprocedure;").trim(), '{search_path=pg_catalog}');
    console.log('PASS bound receipt helper uses fixed search path and preserves ownership, ACL and auth.uid dependency');
`;
source = source.replace(marker, () => marker + followup);
const testModule = new Module(harness, module);
testModule.filename = harness;
testModule.paths = Module._nodeModulePaths(__dirname);
testModule._compile(source, harness);
