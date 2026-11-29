/* global __dirname */
// Apply only the internal-mutator grant change to a network-disabled local
// catalog clone. No application data or hosted project is touched.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const harness = path.join(__dirname, 'test-chat-authorization-local.cjs');
let source = readFileSync(harness, 'utf8');
const migrations = /const migrations = \[[\s\S]*?\];\r?\nconst tests = \[[\s\S]*?\];/;
if ((source.match(migrations) || []).length !== 1) throw new Error('Unexpected local Chat harness');
source = source.replace(migrations, `const migrations = ['20261128174125_internal_privileged_mutators_production_containment'];
const tests = ['internal_privileged_mutators_production_containment'];`);
const migrationMarker = '    for (const name of migrations) {';
if (!source.includes(migrationMarker)) throw new Error('Unexpected migration insertion point');
source = source.replace(migrationMarker, () => `    psql(\`alter function
      public.backfill_profile_country_codes(uuid[]) security invoker;\`);
    let driftRejected = false;
    try {
      psql(read('supabase/migrations/20261128174125_internal_privileged_mutators_production_containment.sql'));
    } catch (error) {
      driftRejected = /definition metadata drifted/.test(error.message);
    }
    assert.ok(driftRejected, 'catalog drift must reject the containment migration');
    assert.equal(psql(\`select has_function_privilege('anon',
      'public.backfill_profile_country_codes(uuid[])', 'EXECUTE');\`).trim(),
    't', 'a rejected migration must preserve the pre-existing client grant');
    psql(\`alter function public.backfill_profile_country_codes(uuid[]) security definer;\`);
    console.log('PASS fail-closed production catalog drift and rollback');
${migrationMarker}`);
const appliedMarker = '      console.log(`Applied in disposable database ${name}`);';
if (!source.includes(appliedMarker)) throw new Error('Unexpected applied migration marker');
source = source.replace(appliedMarker, () => `${appliedMarker}
      if (name === '20261128174125_internal_privileged_mutators_production_containment') {
        const verification = psql(read('supabase/verification/internal_privileged_mutators_production_containment.sql'));
        assert.match(verification, /internal_privileged_mutators_production_containment: PASS/);
        console.log('PASS catalog-only internal-mutator containment verifier');
      }`);
const testModule = new Module(harness, module);
testModule.filename = harness;
testModule.paths = Module._nodeModulePaths(__dirname);
testModule._compile(source, harness);
