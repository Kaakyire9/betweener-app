/* global __dirname */
// Apply only the summary-writer grant change to a network-disabled local
// catalog clone. No application data or hosted project is touched.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const harness = path.join(__dirname, 'test-chat-authorization-local.cjs');
let source = readFileSync(harness, 'utf8');
const baseline = readFileSync(path.join(__dirname, '..', 'supabase', 'migrations',
  '20260713034644_remote_production_baseline.sql'), 'utf8');
const productionFunctions = [
  'upsert_chat_conversation_summary_from_message',
  'refresh_chat_conversation_summary',
  'refresh_chat_conversation_summary_unchecked',
  'trg_refresh_chat_conversation_summary_from_messages',
  'trg_refresh_chat_conversation_summary_from_hides',
  'trg_refresh_chat_conversation_summary_from_reactions',
];
const productionPrestate = productionFunctions.map((name) => {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matches = [...baseline.matchAll(new RegExp(
    `CREATE OR REPLACE FUNCTION "public"\\."${escaped}"\\([\\s\\S]*?\\r?\\n\\$\\$;`, 'g'))];
  if (matches.length !== 1) throw new Error(`Expected one production baseline definition for ${name}`);
  return matches[0][0];
}).join('\n\n');
const migrations = /const migrations = \[[\s\S]*?\];\r?\nconst tests = \[[\s\S]*?\];/;
if ((source.match(migrations) || []).length !== 1) throw new Error('Unexpected local Chat harness');
source = source.replace(migrations, `const migrations = ['20261128171725_chat_summary_writer_production_containment'];
const tests = ['chat_summary_writer_execution'];`);
const seedMarker = "    console.log('Seeded synthetic users and historical relationship rows.');";
if (!source.includes(seedMarker)) throw new Error('Unexpected production prestate insertion point');
source = source.replace(seedMarker, () => `${seedMarker}
    psql(${JSON.stringify(productionPrestate)});
    console.log('Restored reviewed production Chat summary function definitions.');`);
const migrationMarker = '    for (const name of migrations) {';
if (!source.includes(migrationMarker)) throw new Error('Unexpected migration insertion point');
source = source.replace(migrationMarker, () => `    psql(\`alter function
      public.upsert_chat_conversation_summary_from_message(uuid,uuid,uuid,integer)
      security invoker;\`);
    let driftRejected = false;
    try {
      psql(read('supabase/migrations/20261128171725_chat_summary_writer_production_containment.sql'));
    } catch (error) {
      driftRejected = /definition metadata drifted/.test(error.message);
    }
    assert.ok(driftRejected, 'catalog drift must reject the containment migration');
    assert.equal(psql(\`select has_function_privilege('anon',
      'public.upsert_chat_conversation_summary_from_message(uuid,uuid,uuid,integer)', 'EXECUTE');\`).trim(),
    't', 'a rejected migration must preserve the pre-existing client grant');
    psql(\`alter function
      public.upsert_chat_conversation_summary_from_message(uuid,uuid,uuid,integer)
      security definer;\`);
    console.log('PASS fail-closed production catalog drift and rollback');
${migrationMarker}`);
const appliedMarker = '      console.log(`Applied in disposable database ${name}`);';
if (!source.includes(appliedMarker)) throw new Error('Unexpected applied migration marker');
source = source.replace(appliedMarker, () => `${appliedMarker}
      if (name === '20261128171725_chat_summary_writer_production_containment') {
        const verification = psql(read('supabase/verification/chat_summary_writer_production_containment.sql'));
        assert.match(verification, /chat_summary_writer_production_containment: PASS/);
        console.log('PASS catalog-only Chat summary containment verifier');
      }`);
const testModule = new Module(harness, module);
testModule.filename = harness;
testModule.paths = Module._nodeModulePaths(__dirname);
testModule._compile(source, harness);
