/* global __dirname */
// Disposable catalog rehearsal only; helper SQL is never installed on a hosted project.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const harness = path.join(__dirname, 'test-chat-authorization-local.cjs');
let source = readFileSync(harness, 'utf8');
const selection = /const migrations = \[[\s\S]*?\];\r?\nconst tests = \[[\s\S]*?\];/;
if ((source.match(selection) || []).length !== 1) throw new Error('Unexpected local harness');
source = source.replace(selection, `const migrations = ['20261126134738_circle_membership_client_write_fence'];
const tests = ['circle_succession_transaction_prototype'];`);
const marker = 'let fixtureSql = read(`supabase/tests/${name}.sql`);';
if (!source.includes(marker)) throw new Error('Fixture insertion point missing');
source = source.replace(marker, `${marker}\n        fixtureSql = read('supabase/tests/helpers/circle_succession_transaction_prototype.sql') + '\\n' + fixtureSql;`);
const concurrencyMarker = '    if (verifyOfflineSync) await verifyMutationSnapshotHorizon();';
if (!source.includes(concurrencyMarker)) throw new Error('Concurrency insertion point missing');
source = source.replace(concurrencyMarker,
  readFileSync(path.join(__dirname, 'lib', 'circle-succession-archive-race-fixture.txt'), 'utf8') + '\n' + concurrencyMarker);
const testModule = new Module(harness, module);
testModule.filename = harness;
testModule.paths = Module._nodeModulePaths(__dirname);
testModule._compile(source, harness);
