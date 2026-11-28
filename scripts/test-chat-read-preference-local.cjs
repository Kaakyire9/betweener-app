// Execute against the existing schema-only, network-disabled Postgres fixture.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const harness = path.join(__dirname, 'test-chat-authorization-local.cjs');
let source = readFileSync(harness, 'utf8');
const marker = 'const retainedChatApis = [';
if (source.split(marker).length !== 2) throw new Error('Unexpected local Chat harness');
source = source.replace(marker, `migrations.push('20261125234928_chat_read_preference_revision');
tests.push('chat_read_preference_revision');
tests.push('chat_cleanup_unread_absent');
${marker}`);
const ownerSelector = "const owner = name === 'chat_terminal_decision_retention_m110a' ? 'supabase_admin' : 'postgres';";
if (source.split(ownerSelector).length !== 2) throw new Error('Unexpected local test owner selector');
source = source.replace(ownerSelector,
  "const owner = ['chat_terminal_decision_retention_m110a', 'chat_read_preference_revision'].includes(name) ? 'supabase_admin' : 'postgres';");
const setupMarker = '    const testFailures = [];';
if (source.split(setupMarker).length !== 2) throw new Error('Unexpected preference fixture setup');
source = source.replace(setupMarker, `
    assert.throws(() => psql("set role authenticated; select set_config('request.jwt.claim.sub','e0110000-0000-4000-8000-000000000004',false); select public.rpc_ack_chat_read_if_preference_unchanged('e0110000-0000-4000-8000-000000000003',array['11110000-0000-4000-8000-000000000001'::uuid],'0','aa000000-0000-4000-8000-000000000001','bb000000-0000-4000-8000-000000000001');"), /CHAT_READ_GENERATION_UNAVAILABLE/);
    psql(\`create function private.chat_dr2_assert_ordinary_write() returns void language sql as 'select';
      create function private.chat_feed_active_generation() returns jsonb language sql as
      $body$select jsonb_build_object('generation_id',coalesce(nullif(current_setting('test.cleanup_generation',true),''),'aa000000-0000-4000-8000-000000000001'),'target_id','bb000000-0000-4000-8000-000000000001')$body$;
      create function public.rpc_chat_recovery_generation() returns jsonb language sql as
      $body$select jsonb_build_object('state','normal','generationId','aa000000-0000-4000-8000-000000000001','targetId','bb000000-0000-4000-8000-000000000001')$body$;\`, 'supabase_admin');
    console.log('PASS missing DR2/generation contract fails closed; subsequent baseline tests use synthetic NORMAL helpers');
${setupMarker}`);
const finishMarker = "    if (testFailures.length) throw new Error(testFailures.join('\\n'));";
if (source.split(finishMarker).length !== 2) throw new Error('Unexpected local test completion');
const concurrency = `
    const sender = 'e0110000-0000-4000-8000-000000000003';
    const recipient = 'e0110000-0000-4000-8000-000000000004';
    const senderContext = "set role authenticated; select set_config('request.jwt.claim.sub', '" + sender + "', false);";
    const recipientContext = "set role authenticated; select set_config('request.jwt.claim.sub', '" + recipient + "', false);";
    const inserted = psql(senderContext + " insert into public.messages(sender_id,receiver_id,text,client_message_id) values ('" + sender + "','" + recipient + "','synthetic race','revision-race') returning id;");
    const id = inserted.split(/\\r?\\n/).filter(line => /^[0-9a-f-]{36}$/.test(line)).at(-1);
    assert.ok(id, 'fixture message missing');
    const casRevision = psql(recipientContext + " select public.rpc_get_chat_read_preference_snapshot()->>'revision';").trim().split(/\\r?\\n/).at(-1);
    const casBarrier = concurrent(psqlArgs('postgres', database), "set application_name='pref_cas_barrier'; begin; select pg_advisory_xact_lock(hashtextextended('chat-read-receipts:" + recipient + "',0)); select pg_advisory_xact_lock(hashtextextended('chat-cas-start:" + recipient + "',0)); do $barrier$ begin for i in 1..1000 loop perform pg_stat_clear_snapshot(); if (select count(*) from pg_stat_activity where application_name in ('pref_cas_one','pref_cas_two') and wait_event='advisory')=2 then return; end if; perform pg_sleep(0.02); end loop; raise exception 'CAS contenders did not reach barrier'; end; $barrier$; commit;");
    let casReady = false;
    for (let i=0; i<40 && !casReady; i++) {
      await delay(100);
      casReady = psql("select exists(select 1 from pg_stat_activity where application_name='pref_cas_barrier' and wait_event='PgSleep');").trim() === 't';
    }
    assert.ok(casReady, 'CAS barrier did not acquire owner lock');
    const casArgs = ",'" + casRevision + "','aa000000-0000-4000-8000-000000000001','bb000000-0000-4000-8000-000000000001');";
    const startGate = " begin; select pg_advisory_xact_lock_shared(hashtextextended('chat-cas-start:" + recipient + "',0)); ";
    const firstCas = concurrent(psqlArgs('postgres', database), "set application_name='pref_cas_one'; " + recipientContext + startGate + "select public.rpc_set_chat_read_preference_if_revision(true" + casArgs + " commit;");
    const secondCas = concurrent(psqlArgs('postgres', database), "set application_name='pref_cas_two'; " + recipientContext + startGate + "select public.rpc_set_chat_read_preference_if_revision(false" + casArgs + " commit;");
    const [, firstCasResult, secondCasResult] = await Promise.all([casBarrier, firstCas, secondCas]);
    const firstApplied = /"kind"\\s*:\\s*"applied"/.test(firstCasResult);
    const secondApplied = /"kind"\\s*:\\s*"applied"/.test(secondCasResult);
    assert.notEqual(firstApplied, secondApplied, 'exactly one concurrent CAS must apply');
    assert.match(firstApplied ? secondCasResult : firstCasResult, /"kind"\\s*:\\s*"conflict"/, 'the other CAS must report a conflict');
    const casEnabled = psql(recipientContext + " select public.rpc_get_chat_read_preference_snapshot()->>'enabled';").trim().split(/\\r?\\n/).at(-1);
    assert.equal(casEnabled, firstApplied ? 'true' : 'false', 'the persisted preference must match the winning CAS');
    psql(recipientContext + " select public.rpc_set_chat_read_receipt_preference(true);");
    console.log('PASS concurrent same-revision preference setters choose one winner');
    const revision = psql(recipientContext + " select public.rpc_get_chat_read_preference_snapshot()->>'revision';").trim().split(/\\r?\\n/).at(-1);
    const setter = concurrent(psqlArgs('postgres', database), "set application_name='pref_revision_setter'; begin; " + recipientContext + " select public.rpc_set_chat_read_receipt_preference(false); select pg_sleep(8); commit;");
    let sleeping = false;
    for (let i=0; i<40 && !sleeping; i++) {
      await delay(100);
      sleeping = psql("select exists(select 1 from pg_stat_activity where application_name='pref_revision_setter' and wait_event='PgSleep');").trim() === 't';
    }
    assert.ok(sleeping, 'setter did not acquire lock');
    const guarded = concurrent(psqlArgs('postgres', database), recipientContext + " select public.rpc_ack_chat_read_if_preference_unchanged('" + sender + "',array['" + id + "'::uuid],'" + revision + "','aa000000-0000-4000-8000-000000000001','bb000000-0000-4000-8000-000000000001');");
    const [, guardedResult] = await Promise.all([setter, guarded]);
    assert.match(guardedResult, /"kind"\\s*:\\s*"privacy_suppressed"/, 'concurrent opt-out must win before guarded read');
    const newRevision = psql(recipientContext + " select public.rpc_set_chat_read_receipt_preference(true); select public.rpc_get_chat_read_preference_snapshot()->>'revision';").trim().split(/\\r?\\n/).at(-1);
    const legacy = concurrent(psqlArgs('postgres', database), "set application_name='pref_revision_legacy'; begin; " + recipientContext + " select public.rpc_ack_chat_receipts('" + sender + "',array['" + id + "'::uuid],true); select pg_sleep(8); commit;");
    sleeping = false;
    for (let i=0; i<40 && !sleeping; i++) {
      await delay(100);
      sleeping = psql("select exists(select 1 from pg_stat_activity where application_name='pref_revision_legacy' and wait_event='PgSleep');").trim() === 't';
    }
    assert.ok(sleeping, 'legacy read did not acquire row lock');
    const second = concurrent(psqlArgs('postgres', database), recipientContext + " select public.rpc_ack_chat_read_if_preference_unchanged('" + sender + "',array['" + id + "'::uuid],'" + newRevision + "','aa000000-0000-4000-8000-000000000001','bb000000-0000-4000-8000-000000000001');");
    const [, secondResult] = await Promise.all([legacy, second]);
    assert.match(secondResult, /"changed"\\s*:\\s*0/, 'legacy/guarded overlap must remain idempotent');
    console.log('PASS concurrent opt-out/guarded-read ordering and legacy/guarded idempotency');

    // A receipt transaction can stall after it has acquired the shared owner
    // lock. The settings request must fail rather than hang or report success.
    const heldReceipt = concurrent(psqlArgs('postgres', database), "set application_name='pref_revision_stalled_receipt'; begin; select pg_advisory_xact_lock_shared(hashtextextended('chat-read-receipts:" + recipient + "',0)); select pg_sleep(7); commit;");
    sleeping = false;
    for (let i=0; i<40 && !sleeping; i++) {
      await delay(100);
      sleeping = psql("select exists(select 1 from pg_stat_activity where application_name='pref_revision_stalled_receipt' and wait_event='PgSleep');").trim() === 't';
    }
    assert.ok(sleeping, 'receipt did not acquire shared preference lock');
    const stalledSetter = assert.rejects(concurrent(psqlArgs('postgres', database), recipientContext + " select public.rpc_set_chat_read_receipt_preference(false);"), /lock timeout/);
    await Promise.all([heldReceipt, stalledSetter]);
    assert.match(psql(recipientContext + " select public.rpc_get_chat_read_preference_snapshot()->>'enabled';"), /true/, 'timed-out opt-out cannot be reported as saved');
    console.log('PASS stalled receipt bounds the preference setter and leaves its outcome unsaved');

    const deletedOwner = 'e0110000-0000-4000-8000-999999999997';
    const deletionRequest = 'e0110000-0000-4000-8000-999999999996';
    psql("insert into auth.users(id) values ('" + deletedOwner + "'); insert into public.account_deletion_requests(id,user_id,reason_keys,status) values ('" + deletionRequest + "','" + deletedOwner + "',array['test'],'requested');", 'supabase_admin');
    psql("set role service_role; select set_config('request.jwt.claims','{\\\"role\\\":\\\"service_role\\\"}',false); select public.rpc_prepare_chat_preference_cleanup('" + deletionRequest + "','aa000000-0000-4000-8000-000000000001','bb000000-0000-4000-8000-000000000001');", 'supabase_admin');
    const deletedContext = "set role authenticated; select set_config('request.jwt.claim.sub', '" + deletedOwner + "', false);";
    const pendingSetter = concurrent(psqlArgs('supabase_admin', database), "set application_name='pref_revision_deletion'; begin; " + deletedContext + " select public.rpc_set_chat_read_receipt_preference(false); select pg_sleep(12); commit;");
    sleeping = false;
    for (let i=0; i<40 && !sleeping; i++) {
      await delay(100);
      sleeping = psql("select exists(select 1 from pg_stat_activity where application_name='pref_revision_deletion' and wait_event='PgSleep');").trim() === 't';
    }
    assert.ok(sleeping, 'setter did not lock active account');
    const softDelete = concurrent(psqlArgs('supabase_admin', database), "update auth.users set deleted_at=clock_timestamp() where id='" + deletedOwner + "';");
    await Promise.all([pendingSetter, softDelete]);
    assert.throws(() => psql("set role service_role; select set_config('request.jwt.claims','{\\\"role\\\":\\\"service_role\\\"}',false); select public.rpc_clear_deleted_chat_preference_revision('" + deletionRequest + "','" + deletedOwner + "');", 'supabase_admin'), /ACCOUNT_DELETION_CLEANUP_PENDING/);
    assert.throws(() => psql(deletedContext + " select public.rpc_set_chat_read_receipt_preference(true);", 'supabase_admin'), /chat_receipt_auth_required/);
    assert.equal(psql("select count(*) from private.chat_read_preference_revision_ledger where user_id='" + deletedOwner + "';", 'supabase_admin').trim(), '1');
    console.log('PASS setter/soft-delete race preserves a newer preference revision and denies stale tokens');

    // Recheck after the owner lock: a reactivation committed while cleanup is
    // waiting must not delete the active owner's revision.
    const reactivatedOwner = 'e0110000-0000-4000-8000-999999999995';
    const reactivatedRequest = 'e0110000-0000-4000-8000-999999999994';
    psql("insert into auth.users(id) values ('" + reactivatedOwner + "'); insert into public.account_deletion_requests(id,user_id,reason_keys,status) values ('" + reactivatedRequest + "','" + reactivatedOwner + "',array['test'],'requested');", 'supabase_admin');
    psql("set role authenticated; select set_config('request.jwt.claim.sub','" + reactivatedOwner + "',false); select public.rpc_set_chat_read_receipt_preference(false);", 'supabase_admin');
    psql("set role service_role; select set_config('request.jwt.claims','{\\\"role\\\":\\\"service_role\\\"}',false); select public.rpc_prepare_chat_preference_cleanup('" + reactivatedRequest + "','aa000000-0000-4000-8000-000000000001','bb000000-0000-4000-8000-000000000001');", 'supabase_admin');
    psql("update auth.users set deleted_at=clock_timestamp() where id='" + reactivatedOwner + "';", 'supabase_admin');
    const reactivation = concurrent(psqlArgs('supabase_admin', database), "set application_name='pref_revision_reactivation'; begin; select pg_advisory_xact_lock(hashtextextended('chat-read-receipts:" + reactivatedOwner + "',0)); select pg_sleep(12); update auth.users set deleted_at=null where id='" + reactivatedOwner + "'; commit;");
    sleeping = false;
    for (let i=0; i<40 && !sleeping; i++) {
      await delay(100);
      sleeping = psql("select exists(select 1 from pg_stat_activity where application_name='pref_revision_reactivation' and wait_event='PgSleep');").trim() === 't';
    }
    assert.ok(sleeping, 'reactivation did not acquire the owner lock');
    const rejectedCleanup = assert.rejects(concurrent(psqlArgs('supabase_admin', database), "set application_name='pref_revision_cleanup_wait'; set role service_role; select set_config('request.jwt.claims','{\\\"role\\\":\\\"service_role\\\"}',false); select public.rpc_clear_deleted_chat_preference_revision('" + reactivatedRequest + "','" + reactivatedOwner + "');"), /ACCOUNT_DELETION_CLEANUP_PENDING/);
    let waiting = false;
    for (let i=0; i<40 && !waiting; i++) {
      await delay(100);
      waiting = psql("select exists(select 1 from pg_stat_activity where application_name='pref_revision_cleanup_wait' and wait_event='advisory');").trim() === 't';
    }
    assert.ok(waiting, 'cleanup did not wait on the owner lock');
    await Promise.all([reactivation, rejectedCleanup]);
    assert.equal(psql("select count(*) from private.chat_read_preference_revision_ledger where user_id='" + reactivatedOwner + "';", 'supabase_admin').trim(), '1');
    console.log('PASS cleanup rechecks Auth state after the owner lock');

    // A permanently stalled receipt must not hold the cleanup transaction
    // forever. Its timeout is an incomplete cleanup, not a successful erase.
    psql("update auth.users set deleted_at=clock_timestamp() where id='" + reactivatedOwner + "';", 'supabase_admin');
    const heldCleanup = concurrent(psqlArgs('supabase_admin', database), "set application_name='pref_revision_stalled_cleanup'; begin; select pg_advisory_xact_lock_shared(hashtextextended('chat-read-receipts:" + reactivatedOwner + "',0)); select pg_sleep(22); commit;");
    sleeping = false;
    for (let i=0; i<40 && !sleeping; i++) {
      await delay(100);
      sleeping = psql("select exists(select 1 from pg_stat_activity where application_name='pref_revision_stalled_cleanup' and wait_event='PgSleep');").trim() === 't';
    }
    assert.ok(sleeping, 'receipt did not acquire cleanup owner lock');
    const stalledCleanup = assert.rejects(concurrent(psqlArgs('supabase_admin', database), "set role service_role; select set_config('request.jwt.claims','{\\\"role\\\":\\\"service_role\\\"}',false); select public.rpc_clear_deleted_chat_preference_revision('" + reactivatedRequest + "','" + reactivatedOwner + "');"), /lock timeout/);
    await Promise.all([heldCleanup, stalledCleanup]);
    assert.equal(psql("select count(*) from private.chat_read_preference_revision_ledger where user_id='" + reactivatedOwner + "';", 'supabase_admin').trim(), '1', 'timed-out cleanup must leave the ledger pending');
    console.log('PASS stalled receipt bounds cleanup without claiming erasure');
`;
source = source.replace(finishMarker, () => finishMarker + '\n' + concurrency);
if (!process.argv.includes('--receipts')) process.argv.push('--receipts');
const testModule = new Module(harness, module);
testModule.filename = harness;
testModule.paths = Module._nodeModulePaths(__dirname);
testModule._compile(source, harness);
