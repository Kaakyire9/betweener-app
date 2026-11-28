// Combine the isolated receipt and unread migrations, then exercise cleanup
// against an in-flight qualifying message. Never copies hosted user rows.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const harness = path.join(__dirname, 'test-chat-read-preference-local.cjs');
let source = readFileSync(harness, 'utf8');
function replaceOnce(marker, replacement) {
  if (source.split(marker).length !== 2) throw new Error('Unexpected combined cleanup harness hook');
  source = source.replace(marker, () => replacement);
}
replaceOnce("migrations.push('20261125234928_chat_read_preference_revision');",
  "migrations.push('20261125234928_chat_read_preference_revision');\nmigrations.push('20261126072200_chat_private_unread_revision');");
// The standalone preference suite assumes untouched baseline preferences;
// the broader media/feed suites deliberately alter those fixture values.
replaceOnce("tests.push('chat_read_preference_revision');", "// Preference assertions run in the separate preference-only fixture.");
replaceOnce("tests.push('chat_cleanup_unread_absent');", "tests.push('chat_read_preference_unread_cleanup');");
const marker = "    console.log('PASS stalled receipt bounds cleanup without claiming erasure');";
replaceOnce(marker, marker + `
    // Separate transactions simulate the Edge Function stopping after Auth's
    // soft delete. A service retry succeeds without the deleted user's session.
    const crashOwner = 'e0550000-0000-4000-8000-000000000011';
    const crashRequest = 'e0550000-0000-4000-8000-000000000012';
    psql("insert into auth.users(id) values ('" + crashOwner + "'); insert into public.account_deletion_requests(id,user_id,reason_keys,status) values ('" + crashRequest + "','" + crashOwner + "',array['test'],'requested');", 'supabase_admin');
    psql("set role authenticated; select set_config('request.jwt.claim.sub','" + crashOwner + "',false); select public.rpc_set_chat_read_receipt_preference(false);", 'supabase_admin');
    const retryContext = "set role service_role; select set_config('request.jwt.claims',json_build_object('role','service_role')::text,false);";
    psql(retryContext + " select public.rpc_prepare_chat_preference_cleanup('" + crashRequest + "','aa000000-0000-4000-8000-000000000001','bb000000-0000-4000-8000-000000000001');", 'supabase_admin');
    psql("update auth.users set deleted_at=clock_timestamp() where id='" + crashOwner + "';", 'supabase_admin');
    for (let i=0; i<5; i++) {
      psql(retryContext + ' select public.rpc_retry_chat_preference_cleanup_jobs();', 'supabase_admin');
      if (psql("select state from private.chat_read_preference_cleanup_jobs where request_id='" + crashRequest + "';", 'supabase_admin').trim()==='completed') break;
    }
    assert.equal(psql("select state from private.chat_read_preference_cleanup_jobs where request_id='" + crashRequest + "';", 'supabase_admin').trim(), 'completed');
    assert.equal(psql("select count(*) from private.chat_read_preference_revision_ledger where user_id='" + crashOwner + "';", 'supabase_admin').trim(), '0');
    console.log('PASS durable cleanup retries across separate sessions without deleted user login');

    const overlapOwner = 'e0110000-0000-4000-8000-000000000004';
    const overlapSender = 'e0110000-0000-4000-8000-000000000003';
    const overlapRequest = 'e0550000-0000-4000-8000-000000000001';
    psql("insert into public.account_deletion_requests(id,user_id,reason_keys,status) values ('" + overlapRequest + "','" + overlapOwner + "',array['test'],'requested');", 'supabase_admin');
    psql("set role service_role; select set_config('request.jwt.claims',json_build_object('role','service_role')::text,false); select public.rpc_prepare_chat_preference_cleanup('" + overlapRequest + "','aa000000-0000-4000-8000-000000000001','bb000000-0000-4000-8000-000000000001');", 'supabase_admin');
    const pendingMessage = concurrent(psqlArgs('postgres', database), "set application_name='unread_cleanup_message'; begin; set role authenticated; select set_config('request.jwt.claim.sub','" + overlapSender + "',false); insert into public.messages(sender_id,receiver_id,text,client_message_id) values ('" + overlapSender + "','" + overlapOwner + "','synthetic overlapping message','cleanup-unread-overlap'); select pg_sleep(12); commit;");
    let pendingMessageReady = false;
    for (let i=0; i<40 && !pendingMessageReady; i++) {
      await delay(100);
      pendingMessageReady = psql("select exists(select 1 from pg_stat_activity where application_name='unread_cleanup_message' and wait_event='PgSleep');").trim() === 't';
    }
    assert.ok(pendingMessageReady, 'qualifying message did not acquire unread lock');
    psql("update auth.users set deleted_at=clock_timestamp() where id='" + overlapOwner + "';", 'supabase_admin');
    const overlappingCleanup = concurrent(psqlArgs('supabase_admin', database), "set application_name='unread_cleanup_worker'; select private.process_chat_preference_cleanup('" + overlapRequest + "');");
    let unreadBlocked = false;
    for (let i=0; i<40 && !unreadBlocked; i++) {
      await delay(100);
      unreadBlocked = psql("select exists(select 1 from pg_stat_activity where application_name='unread_cleanup_worker' and wait_event='advisory');").trim() === 't';
    }
    assert.ok(unreadBlocked, 'cleanup did not wait for the qualifying message');
    const [, cleanupResult] = await Promise.all([pendingMessage, overlappingCleanup]);
    assert.match(cleanupResult, /superseded/, 'changed unread revision must retire the old cleanup');
    assert.equal(psql("select state from private.chat_read_preference_cleanup_jobs where request_id='" + overlapRequest + "';", 'supabase_admin').trim(), 'superseded');
    assert.equal(psql("select count(*) from private.chat_private_unread_revision where owner_user_id='" + overlapOwner + "';", 'supabase_admin').trim(), '1');
    console.log('PASS overlapping qualifying message prevents stale unread cleanup');
    // Later harness cases reuse this synthetic account.
    psql("update auth.users set deleted_at=null where id='" + overlapOwner + "';", 'supabase_admin');
`);
if (!process.argv.includes('--offline-sync')) process.argv.push('--offline-sync');
const testModule = new Module(harness, module);
testModule.filename = harness;
testModule.paths = Module._nodeModulePaths(__dirname);
testModule._compile(source, harness);
