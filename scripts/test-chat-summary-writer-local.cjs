/* global __dirname */
// Apply only the summary-writer grant change to a network-disabled local
// catalog clone. No application data or hosted project is touched.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const harness = path.join(__dirname, 'test-chat-authorization-local.cjs');
let source = readFileSync(harness, 'utf8');
const migrations = /const migrations = \[[\s\S]*?\];\r?\nconst tests = \[[\s\S]*?\];/;
if ((source.match(migrations) || []).length !== 1) throw new Error('Unexpected local Chat harness');
source = source.replace(migrations, `const migrations = ['20261126080022_chat_summary_writer_execution'];
const tests = ['chat_summary_writer_execution'];`);
const testModule = new Module(harness, module);
testModule.filename = harness;
testModule.paths = Module._nodeModulePaths(__dirname);
testModule._compile(source, harness);
