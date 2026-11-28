/* global __dirname */
// Rehearses existing membership authority against a disposable local
// schema-only clone. No hosted or application rows are read or modified.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const harness = path.join(__dirname, 'test-chat-authorization-local.cjs');
let source = readFileSync(harness, 'utf8');
const selection = /const migrations = \[[\s\S]*?\];\r?\nconst tests = \[[\s\S]*?\];/;
if ((source.match(selection) || []).length !== 1) throw new Error('Unexpected local harness');
source = source.replace(selection, `const migrations = [];
const tests = ['circle_succession_legacy_authority'];`);
const testModule = new Module(harness, module);
testModule.filename = harness;
testModule.paths = Module._nodeModulePaths(__dirname);
testModule._compile(source, harness);
