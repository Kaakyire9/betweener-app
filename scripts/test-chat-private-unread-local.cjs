// Run only against the existing network-disabled disposable Postgres fixture.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const harness = path.join(__dirname, 'test-chat-authorization-local.cjs');
let source = readFileSync(harness, 'utf8');
const replaceOnce = (marker, replacement) => {
  if (source.split(marker).length !== 2) throw new Error('Unexpected local Chat harness: ' + marker);
  source = source.replace(marker, () => replacement);
};
const migrationMarker = 'const retainedChatApis = [';
replaceOnce(migrationMarker, `migrations.push('20261125234928_chat_read_preference_revision');
migrations.push('20261126072200_chat_private_unread_revision');
tests.push('chat_private_unread_revision');
${migrationMarker}`);
const setupMarker = '    const testFailures = [];';
replaceOnce(setupMarker, `
    psql(\`create function private.chat_dr2_assert_ordinary_write() returns void language sql as 'select';
      create function private.chat_feed_active_generation() returns jsonb language sql as
      $body$select jsonb_build_object('generation_id','aa000000-0000-4000-8000-000000000001','target_id','bb000000-0000-4000-8000-000000000001')$body$;
      create function public.rpc_chat_recovery_generation() returns jsonb language sql as
      $body$select jsonb_build_object('state','normal','generationId','aa000000-0000-4000-8000-000000000001','targetId','bb000000-0000-4000-8000-000000000001')$body$;\`, 'supabase_admin');
${setupMarker}`);
const horizonMarker = '    if (verifyOfflineSync) await verifyMutationSnapshotHorizon();';
replaceOnce(horizonMarker, `
    // A later transaction may commit while an older xid is still open. The
    // authoritative count and owner revision must remain a consistent pair.
    const unreadSender = 'e0110000-0000-4000-8000-000000000003';
    const unreadOwner = 'e0110000-0000-4000-8000-000000000004';
    const unreadGen = 'aa000000-0000-4000-8000-000000000001';
    const unreadTarget = 'bb000000-0000-4000-8000-000000000001';
    const unreadClaim = (id) => "set role authenticated; select set_config('request.jwt.claim.sub','" + id + "',false);";
    const unreadSnapshot = () => JSON.parse(psql(unreadClaim(unreadOwner) +
      " select public.rpc_chat_private_unread_snapshot(array['" + unreadSender + "'::uuid],'" + unreadGen + "','" + unreadTarget + "');").trim().split(/\\r?\\n/).at(-1));
    psql('create table private.chat_unread_test_barrier (released boolean not null); insert into private.chat_unread_test_barrier values (false);');
    const unreadBefore = unreadSnapshot();
    const pendingUnread = concurrent(psqlArgs('postgres', database),
      "set application_name='chat_unread_older'; begin; select pg_current_xact_id(); " +
      "do $body$ begin loop exit when (select released from private.chat_unread_test_barrier); perform pg_sleep(0.05); end loop; end $body$; " +
      unreadClaim(unreadSender) + " insert into public.messages(sender_id,receiver_id,text,client_message_id) values ('" +
      unreadSender + "','" + unreadOwner + "','fixture older','unread-overlap-older'); commit;", 50000).then(() => null, (error) => error);
    try {
      let unreadWaiting = false;
      for (let attempt = 0; attempt < 100 && !unreadWaiting; attempt++) {
        unreadWaiting = psql("select exists(select 1 from pg_stat_activity where application_name='chat_unread_older' and wait_event='PgSleep');").trim() === 't';
        if (!unreadWaiting) await delay(100);
      }
      assert.ok(unreadWaiting, 'older unread transaction must be open');
      psql(unreadClaim(unreadSender) + " insert into public.messages(sender_id,receiver_id,text,client_message_id) values ('" +
        unreadSender + "','" + unreadOwner + "','fixture later','unread-overlap-later');");
      const unreadDuring = unreadSnapshot();
      assert.equal(BigInt(unreadDuring.revision), BigInt(unreadBefore.revision) + 1n);
      assert.equal(unreadDuring.rows[0].unread, unreadBefore.rows[0].unread + 1);
    } finally {
      psql('update private.chat_unread_test_barrier set released = true;');
      const unreadError = await pendingUnread;
      if (unreadError) throw unreadError;
    }
    const unreadAfter = unreadSnapshot();
    assert.equal(BigInt(unreadAfter.revision), BigInt(unreadBefore.revision) + 2n);
    assert.equal(unreadAfter.rows[0].unread, unreadBefore.rows[0].unread + 2);
    console.log('PASS private unread snapshot revision with overlapping commits');
    psql('update private.chat_unread_test_barrier set released = false;');
    const pendingSeen = concurrent(psqlArgs('postgres', database),
      "set application_name='chat_unread_seen'; begin; " + unreadClaim(unreadOwner) +
      " select public.rpc_chat_record_private_seen('" + unreadSender + "',array[(select id from public.messages where client_message_id='unread-overlap-later')]::uuid[]); reset role; " +
      "do $body$ begin loop exit when (select released from private.chat_unread_test_barrier); perform pg_sleep(0.05); end loop; end $body$; commit;", 50000).then(() => null, (error) => error);
    try {
      let seenWaiting = false;
      for (let attempt = 0; attempt < 100 && !seenWaiting; attempt++) {
        seenWaiting = psql("select exists(select 1 from pg_stat_activity where application_name='chat_unread_seen' and wait_event='PgSleep');").trim() === 't';
        if (!seenWaiting) await delay(100);
      }
      assert.ok(seenWaiting, 'private-seen write must be pending');
      const beforeSeenCommit = unreadSnapshot();
      assert.equal(beforeSeenCommit.revision, unreadAfter.revision);
      assert.equal(beforeSeenCommit.rows[0].unread, unreadAfter.rows[0].unread);
    } finally {
      psql('update private.chat_unread_test_barrier set released = true;');
      const seenError = await pendingSeen;
      if (seenError) throw seenError;
    }
    const afterSeenCommit = unreadSnapshot();
    assert.equal(BigInt(afterSeenCommit.revision), BigInt(unreadAfter.revision) + 1n);
    assert.equal(afterSeenCommit.rows[0].unread, unreadAfter.rows[0].unread - 1);
    console.log('PASS private unread snapshot atomic across pending seen commit');
${horizonMarker}`);
if (!process.argv.includes('--offline-sync')) process.argv.push('--offline-sync');
const testModule = new Module(harness, module);
testModule.filename = harness;
testModule.paths = Module._nodeModulePaths(__dirname);
testModule._compile(source, harness);
