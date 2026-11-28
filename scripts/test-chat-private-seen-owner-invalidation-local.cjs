// Uses only the network-disabled disposable Postgres fixture.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const harness = path.join(__dirname, 'test-chat-authorization-local.cjs');
let source = readFileSync(harness, 'utf8');
const marker = 'const retainedChatApis = [';
if (source.split(marker).length !== 2) throw new Error('Unexpected local Chat harness');
source = source.replace(marker, `tests.push('chat_private_seen_owner_invalidation');
${marker}`);
if (!process.argv.includes('--offline-sync')) process.argv.push('--offline-sync');
const testModule = new Module(harness, module);
testModule.filename = harness;
testModule.paths = Module._nodeModulePaths(__dirname);
testModule._compile(source, harness);
