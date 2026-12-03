/* global __dirname */
// Reuse the schema-only Chat harness in a disposable, network-disabled container.
// Exercise the checked-in repair migration, without applying it to a hosted project.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const harness = path.join(__dirname, 'test-chat-authorization-local.cjs');
let source = readFileSync(harness, 'utf8');
const marker = '    const testFailures = [];';
if (source.split(marker).length !== 2) throw new Error('Unexpected Chat test harness; refusing to run.');
const setup = `
    psql('revoke usage on schema auth from chat_receipt_writer;', 'supabase_admin');
    psql(\`alter function private.enforce_chat_client_message_write_v1() owner to postgres;
      alter function private.guard_canonical_chat_receipts() owner to postgres;
      alter function public.normalize_message_receipt_update() owner to postgres;
      grant chat_receipt_writer to postgres with admin true, inherit false, set false granted by supabase_admin;
      set role chat_receipt_writer;
      grant execute on function public.rpc_ack_chat_receipts(uuid,uuid[],boolean) to public, anon, authenticated, service_role;
      reset role;\`, 'supabase_admin');
    const membership = \`select jsonb_agg(jsonb_build_array(grantor::regrole::text,admin_option,inherit_option,set_option) order by grantor)
      from pg_auth_members where roleid='chat_receipt_writer'::regrole and member='postgres'::regrole;\`;
    const beforeMembership = psql(membership);
    assert.equal(beforeMembership.trim(), '[["supabase_admin", true, false, false]]');
    const aclQuery = \`select oid::regprocedure::text || ' ' || coalesce(proacl::text, 'NULL') from pg_proc
      where oid in ('private.enforce_chat_client_message_write_v1()'::regprocedure,
        'private.guard_canonical_chat_receipts()'::regprocedure,
        'public.normalize_message_receipt_update()'::regprocedure,
        'public.rpc_ack_chat_receipts(uuid,uuid[],boolean)'::regprocedure) order by oid::regprocedure::text;\`;
    const beforeAcl = psql(aclQuery);
    assert.equal(psql("select has_schema_privilege('chat_receipt_writer','auth','USAGE');").trim(), 'f');
    assert.throws(() => psql(read('supabase/tests/chat_canonical_receipts_m13.sql')), /permission denied for schema auth/);
    console.log('PASS pre-repair canonical receipt suite reproduces auth schema denial');
    psql('begin;\\n' + read('supabase/migrations/20261125183007_chat_receipt_auth_schema_compatibility.sql') + '\\ncommit;');
    assert.equal(psql(membership), beforeMembership, 'Pre-existing grantor and role options must be preserved');
    assert.equal(psql(aclQuery), beforeAcl, 'Existing function ACLs must remain unchanged');
    for (const apiRole of ['anon', 'service_role']) {
      psql(\`set role \${apiRole};
        do $$ begin
          begin
            perform public.rpc_ack_chat_receipts('e0110000-0000-4000-8000-000000000003', array['11110000-0000-4000-8000-000000000001'::uuid], true);
            raise exception 'expected no-identity denial';
          exception when insufficient_privilege then
            if sqlerrm <> 'chat_receipt_auth_required' then raise; end if;
          end;
        end $$;\`);
    }
    console.log('PASS anon and service calls without identity are denied by RPC body under staging ACL');
    assert.equal(psql("select has_schema_privilege('chat_receipt_writer','auth','USAGE');").trim(), 'f');
    psql(read('supabase/migrations/20261126095449_chat_legacy_canonical_delivery_bridge.sql'));
    assert.throws(
      () => psql(read('supabase/tests/chat_canonical_receipts_m13.sql')),
      /permission denied for schema auth/,
      'The deployed legacy delivery bridge must reproduce the hosted receipt denial',
    );
    console.log('PASS deployed legacy delivery bridge reproduces receipt denial');
    psql(read('supabase/migrations/20261129182326_chat_legacy_delivery_bridge_receipt_actor.sql'));
    assert.equal(psql("select has_schema_privilege('chat_receipt_writer','auth','USAGE');").trim(), 'f');
    console.log('PASS forward bridge repair preserves receipt-writer auth confinement');
    const privacyContainment = read(
      'supabase/migrations/20261126084908_chat_legacy_read_privacy_containment.sql',
    );
    const privacyTrigger = privacyContainment.match(
      /create function private\\.chat_withhold_unverified_legacy_read\\(\\)[\\s\\S]*?for each row execute function private\\.chat_withhold_unverified_legacy_read\\(\\);/,
    );
    assert.ok(privacyTrigger, 'Missing checked-in legacy read-privacy trigger');
    psql(privacyTrigger[0]);
    assert.equal(
      psql("select (position('auth.uid()' in prosrc) > 0 " +
        "and position('private.chat_receipt_uid()' in prosrc) = 0)::text " +
        "from pg_proc where oid='private.chat_withhold_unverified_legacy_read()'::regprocedure;").trim(),
      'true',
      'The deployed legacy read-privacy source must retain its unconfined auth lookup',
    );
    console.log('PASS deployed legacy read-privacy source retains the hosted failing auth lookup');
    psql(read('supabase/migrations/20261129185556_chat_legacy_read_privacy_receipt_actor.sql'));
    assert.equal(psql("select has_schema_privilege('chat_receipt_writer','auth','USAGE');").trim(), 'f');
    console.log('PASS forward read-privacy repair preserves receipt-writer auth confinement');
    psql(\`begin;
      select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000003', true);
      insert into public.messages(id, sender_id, receiver_id, text, client_message_id)
      values ('e0550000-0000-4000-8000-000000000001',
        'e0110000-0000-4000-8000-000000000003',
        'e0110000-0000-4000-8000-000000000004',
        'Synthetic repaired receipt', 'receipt-privacy-repair');
      set local role authenticated;
      select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000004', true);
      do $check$
      declare changed integer; canonical timestamptz; legacy timestamptz; published boolean;
      begin
        changed := public.rpc_ack_chat_receipts(
          'e0110000-0000-4000-8000-000000000003',
          array['e0550000-0000-4000-8000-000000000001'::uuid], false
        );
        if changed <> 1 then raise exception 'repaired delivery was not acknowledged'; end if;
        select recipient_delivered_at, delivered_at, is_read
          into canonical, legacy, published
          from public.messages
          where id = 'e0550000-0000-4000-8000-000000000001';
        if canonical is null or legacy is distinct from canonical
          or published is distinct from false then
          raise exception 'repaired delivery state is inconsistent';
        end if;
      end
      $check$;
      rollback;\`);
    console.log('PASS repaired receipt writer records canonical and legacy delivery without public Read');
    psql(\`drop trigger chat_m14_withhold_unverified_legacy_read on public.messages;
      drop function private.chat_withhold_unverified_legacy_read();\`);
`;
source = source.replace(marker, () => setup + marker);
const originalRead = 'const lines = psql(fixtureSql, owner).split(/\\r?\\n/);';
const adjustedRead = `
        // Staging currently grants these API roles EXECUTE; preserve and expose this drift.
        const stagingFixture = name === 'chat_canonical_receipts_m13'
          ? fixtureSql.replace("and not has_function_privilege('anon'", "and has_function_privilege('anon'")
            .replace("and not has_function_privilege('service_role'", "and has_function_privilege('service_role'")
            .replace('only the authenticated API role can call the receipt endpoint', 'staging ACL grants execute to anon, authenticated and service role')
            .replace(
              "select ok((select delivered_at is null and not is_read from public.messages where id = :'delivered_id'),\\n  'canonical delivery alone does not set the legacy delivery fields used by the recorded old sender');",
              "select ok((select delivered_at = recipient_delivered_at and not is_read from public.messages where id = :'delivered_id'),\\n  'canonical delivery is mirrored for the recorded old sender without manufacturing Read');",
            )
          : fixtureSql;
        const lines = psql(stagingFixture, owner).split(/\\r?\\n/);`;
if (source.split(originalRead).length !== 2) throw new Error('Unexpected Chat test reader; refusing to run.');
source = source.replace(originalRead, () => adjustedRead);
const finishMarker = "    if (testFailures.length) throw new Error(testFailures.join('\\n'));";
if (source.split(finishMarker).length !== 2) throw new Error('Unexpected Chat test finish; refusing to run.');
const concurrency = `
    const sender = 'e0110000-0000-4000-8000-000000000003';
    const recipient = 'e0110000-0000-4000-8000-000000000004';
    const seed = psql(\`set role authenticated;
      select set_config('request.jwt.claim.sub', '\${sender}', false);
      insert into public.messages(sender_id, receiver_id, text, client_message_id)
      values ('\${sender}', '\${recipient}', 'Synthetic concurrent receipt', 'receipt-race-test') returning id;\`);
    const messageId = seed.split(/\\r?\\n/).filter((line) => /^[0-9a-f-]{36}$/.test(line)).at(-1);
    assert.ok(messageId, 'Missing synthetic race message');
    const ack = \`set role authenticated;
      select set_config('request.jwt.claim.sub', '\${recipient}', false);
      select 'receipt-result:' || public.rpc_ack_chat_receipts('\${sender}', array['\${messageId}'::uuid], true);\`;
    const first = concurrent(psqlArgs('postgres', database), \`set application_name='receipt_race_first'; begin; \${ack} select pg_sleep(12); commit;\`);
    let sleeping = false;
    for (let attempt=0; attempt<20 && !sleeping; attempt+=1) {
      await delay(150);
      sleeping = psql("select exists(select 1 from pg_stat_activity where application_name='receipt_race_first' and wait_event='PgSleep');").trim() === 't';
    }
    assert.ok(sleeping, 'First acknowledgement did not hold its transaction open');
    const second = concurrent(psqlArgs('postgres', database), ack);
    const results = await Promise.all([first, second]);
    const counts = results.map((s) => Number(s.match(/receipt-result:(\\d+)/)?.[1]));
    assert.deepEqual(counts, [1, 0], 'Contending acknowledgements must update exactly once');
    assert.equal(psql(\`select (recipient_read_at is not null and recipient_delivered_at is not null)::text from public.messages where id='\${messageId}';\`).trim(), 'true');
    console.log('PASS duplicate read acknowledgement while first transaction is open');
`;
source = source.replace(finishMarker, () => finishMarker + concurrency);
if (!process.argv.includes('--receipts')) process.argv.push('--receipts');
const testModule = new Module(harness, module);
testModule.filename = harness;
testModule.paths = Module._nodeModulePaths(__dirname);
testModule._compile(source, harness);
