/* global __dirname, __filename */
// Test-only schema clone and synthetic seed rehearsal. This does not create an
// archive or attest that the mutable local catalog is safe for distribution.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { evaluateInventory } = require('./lib/bmre-synthetic-dr2-inventory.cjs');
const { digest, parseExpected } = require('./lib/bmre-synthetic-dr2-provenance.cjs');
// Validate arguments before accessing the local Docker daemon.
parseExpected(process.argv);
if (process.argv.includes('--promotion') && !process.argv.includes('--dr2-chain')) {
  throw new Error('Promotion requires the DR2 chain');
}
const harness = path.join(__dirname, 'test-chat-authorization-local.cjs');
let source = fs.readFileSync(harness, 'utf8');
console.log('Synthetic runner hashes:', JSON.stringify({
  runner: digest(fs.readFileSync(__filename)),
  harness: digest(source),
  inventory: digest(fs.readFileSync(path.join(__dirname, 'lib/bmre-synthetic-dr2-inventory.cjs'))),
  provenance: digest(fs.readFileSync(path.join(__dirname, 'lib/bmre-synthetic-dr2-provenance.cjs'))),
  dockerRunner: digest(fs.readFileSync(path.join(__dirname, 'lib/connect-test-runtime.cjs'))),
  promotion: process.argv.includes('--promotion')
    ? digest(fs.readFileSync(path.join(__dirname, 'lib/bmre-synthetic-dr2-promotion.cjs'))) : null,
}));
const readMarker = "const read = (name) => readFileSync(path.join(root, name), 'utf8');";
if (source.split(readMarker).length !== 2) throw new Error('Fixture input boundary changed');
source = source.replace(readMarker, () => `const { createInputRecorder, inspectBaseline, parseExpected } = require('./lib/bmre-synthetic-dr2-provenance.cjs');
const read = createInputRecorder((name) => readFileSync(path.join(root, name), 'utf8'),
  (name, hash) => console.log('Synthetic fixture input', name, hash));`);
const baselineMarker = '  let attempted = false;';
if (source.split(baselineMarker).length !== 2) throw new Error('Fixture baseline boundary changed');
source = source.replace(baselineMarker, () => `  const imageId = docker(['image', 'inspect', '--format', '{{.Id}}', image]).trim();
  const bmreBaseline = inspectBaseline(catalog, roles, imageId, parseExpected(process.argv));
  console.log('Synthetic schema and role fingerprints:', JSON.stringify(bmreBaseline));
  let attempted = false;`);
const imageMarker = "      image, '-ec', `${binaries}/initdb";
if (source.split(imageMarker).length !== 2) throw new Error('Fixture image boundary changed');
source = source.replace(imageMarker, () => "      bmreBaseline.imageId, '-ec', `${binaries}/initdb");
const marker = "    if (verifyDepartureCaptureDraft) {\n      psql(`create function private.chat_dr2_assert_ordinary_write()";
if (source.split(marker).length !== 2) throw new Error('Schema-only harness boundary changed');
const probe = `
    // Only metadata and booleans leave the disposable, network-none fixture.
    const bmreInventory = JSON.parse(psql(\`
      create temporary table bmre_inventory (name text, rows bigint);
      do $inventory$
      declare item record; n bigint;
      begin
        for item in select schemaname, tablename from pg_tables
          where schemaname in ('auth','public','private','storage','realtime','vault','supabase_migrations')
          order by schemaname, tablename
        loop
          execute format('select count(*) from %I.%I', item.schemaname, item.tablename) into n;
          if n > 0 then insert into bmre_inventory values (item.schemaname || '.' || item.tablename, n); end if;
        end loop;
      end $inventory$;
      select json_build_object('tables', coalesce((select json_agg(json_build_object('table',name,'count',rows) order by name)
        from bmre_inventory), '[]'::json),
        'authCredentialRows', (select count(*) from auth.users where nullif(encrypted_password,'') is not null
          or nullif(confirmation_token,'') is not null or nullif(recovery_token,'') is not null or email is not null or phone is not null),
        'unexpectedAuthIds', (select count(*) from auth.users where id::text !~ '^e0110000-0000-4000-8000-'),
        'networkDisabled', inet_server_addr() is null and current_setting('listen_addresses') = '');
    \`, 'supabase_admin').trim().split(/\\r?\\n/).at(-1));
    console.log('Synthetic fixture populated table counts:', JSON.stringify(bmreInventory.tables));
    require('./lib/bmre-synthetic-dr2-inventory.cjs').evaluateInventory(bmreInventory);
    console.log('Synthetic DR2 schema-clone seed inventory passed');
`;
source = source.replace(marker, () => probe + marker);
if (process.argv.includes('--dr2-chain')) {
  const afterSuites = '    if (verifyOfflineSync) await verifyMutationSnapshotHorizon();';
  if (source.split(afterSuites).length !== 2) throw new Error('Schema-only suite boundary changed');
  const chain = `
    const bmreChain = [
      '20261119130000_chat_media_terminal_outcome_authority.sql',
      '20261119131000_chat_terminal_decision_retention.sql',
      '20261120215258_chat_recovery_generation.sql',
      '20261120232814_chat_authorized_recovery_contract.sql',
      '20261120235124_chat_recovery_mobile_live.sql',
      '20261121090000_chat_dr1_recovered_projection.sql',
      '20261121091000_chat_dr1_recovered_media_authority.sql',
      '20261121100000_chat_dr2_controlled_activation.sql',
      '20261121101000_chat_dr2_permit_renewal.sql',
      '20261121102000_chat_dr2_transport_enforcement.sql',
      '20261121103000_chat_dr2a_privileged_containment.sql',
      '20261125234928_chat_read_preference_revision.sql',
      '20261126072200_chat_private_unread_revision.sql',
      '20261126080022_chat_summary_writer_execution.sql',
      '20261126084908_chat_legacy_read_privacy_containment.sql',
      '20261126094724_chat_legacy_summary_private_unread.sql',
      '20261126095449_chat_legacy_canonical_delivery_bridge.sql',
    ];
    for (const file of bmreChain) {
      const migration = read('supabase/migrations/' + file);
      psql(migration, 'supabase_admin');
      console.log('Applied synthetic chain', file, createHash('sha256').update(migration).digest('hex'));
    }
    psql(read('supabase/tests/fixtures/bmre_synthetic_dr2_normal_path.sql'), 'supabase_admin');
    console.log('Synthetic DR2 normal/fenced generation, privacy and private-seen checks passed');
    if (process.argv.includes('--promotion')) {
      await require('./lib/bmre-synthetic-dr2-promotion.cjs').runSyntheticPromotion(psql);
    }
`;
  source = source.replace(afterSuites, () => afterSuites + '\n' + chain);
}
if (!process.argv.includes('--integrated-certification')) process.argv.push('--integrated-certification');
// Check the evaluator is present before creating a disposable container.
if (typeof evaluateInventory !== 'function') throw new Error('Missing synthetic inventory evaluator');
const compiled = new Module(harness, module);
compiled.filename = harness;
compiled.paths = Module._nodeModulePaths(__dirname);
compiled._compile(source, harness);
