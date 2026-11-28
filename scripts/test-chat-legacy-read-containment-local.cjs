// Disposable, network-disabled PostgreSQL compatibility fixture.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const harness = path.join(__dirname, 'test-chat-authorization-local.cjs');
let source = readFileSync(harness, 'utf8');
const migrationMarker = 'const retainedChatApis = [';
if (source.split(migrationMarker).length !== 2) throw new Error('Unexpected migration fixture');
source = source.replace(migrationMarker, `migrations.push('20261125234928_chat_read_preference_revision');\n${migrationMarker}`);
const finishMarker = "    if (testFailures.length) throw new Error(testFailures.join('\\n'));";
if (source.split(finishMarker).length !== 2) throw new Error('Unexpected test fixture');
source = source.replace(finishMarker, `${finishMarker}
    // Simulate the pre-existing DR2 internal name and recovery API so the
    // containment migration cannot accidentally collide with or bypass them.
    psql(\`create function private.rpc_ack_chat_receipts(uuid,uuid[],boolean) returns integer
      language plpgsql security definer as 'begin return private.rpc_ack_chat_receipts_bmre_legacy($1,$2,$3); end';
      create function private.chat_recovery_check_promoted_session(uuid,uuid,uuid) returns void language plpgsql as
      $body$begin if $3 <> 'cc000000-0000-4000-8000-000000000001'::uuid then raise exception 'bad permit'; end if; end$body$;
      create function private.chat_dr2_assert_recovery_write(uuid,uuid) returns void language plpgsql as
      $body$begin if $1 <> 'aa000000-0000-4000-8000-000000000001'::uuid then raise exception 'bad generation'; end if; end$body$;
      create function private.chat_dr1_peer_visible(uuid,uuid) returns boolean language sql as 'select true';
      create function public.rpc_chat_recovered_ack_receipts(uuid,uuid,uuid,uuid,uuid[],boolean default false)
      returns integer language sql security definer as 'select 0';
      grant execute on function public.rpc_chat_recovered_ack_receipts(uuid,uuid,uuid,uuid,uuid[],boolean) to authenticated;\`, 'supabase_admin');
    psql(read('supabase/migrations/20261126084908_chat_legacy_read_privacy_containment.sql'), 'supabase_admin');
    assert.throws(() => psql("set role authenticated; select set_config('request.jwt.claim.sub','e0110000-0000-4000-8000-000000000004',false); select public.rpc_set_chat_read_receipt_preference(false);"), /CHAT_READ_GENERATION_UNAVAILABLE/);
    psql(\`create function private.chat_dr2_assert_ordinary_write() returns void language plpgsql as
      $body$begin if current_setting('test.legacy_fenced',true) = 'true' then raise exception 'CHAT_GENERATION_FENCED'; end if; end$body$;
      create function public.rpc_chat_recovery_generation() returns jsonb language sql as
      $body$select jsonb_build_object('state','normal','generationId','aa000000-0000-4000-8000-000000000001','targetId','bb000000-0000-4000-8000-000000000001')$body$;\`, 'supabase_admin');
    const compatibilityLines = psql(read('supabase/tests/chat_legacy_read_privacy_containment.sql'), 'supabase_admin').split(/\\r?\\n/);
    const compatibilityFailures = compatibilityLines.filter(line => /^(?:not ok\\b|# Looks like)/.test(line));
    if (compatibilityFailures.length) throw new Error(compatibilityFailures.join('\\n'));
    console.log(compatibilityLines.join('\\n'));
`);
if (!process.argv.includes('--offline-sync')) process.argv.push('--offline-sync');
const testModule = new Module(harness, module);
testModule.filename = harness;
testModule.paths = Module._nodeModulePaths(__dirname);
testModule._compile(source, harness);
