// Disposable pinned DR2 activation fixture; the summary/read assertions roll back.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const harness = path.join(__dirname, 'test-chat-dr2-activation-local.cjs');
let source = readFileSync(harness, 'utf8');
function replaceOnce(needle, replacement) {
  if (source.split(needle).length !== 2) throw new Error(`Unexpected DR2 fixture hook: ${needle}`);
  source = source.replace(needle, () => replacement);
}
const transport = "  '20261121102000_chat_dr2_transport_enforcement.sql',";
replaceOnce('owner, sender, session, otherSession, outsiderSession, generation, target,',
  'owner, sender, session, otherSession, outsider, outsiderSession, generation, target,');
replaceOnce(transport, transport + `
  '20261125234928_chat_read_preference_revision.sql',
  '20261126084908_chat_legacy_read_privacy_containment.sql',
  '20261126094724_chat_legacy_summary_private_unread.sql',
  '20261126095449_chat_legacy_canonical_delivery_bridge.sql',
  '20261129182326_chat_legacy_delivery_bridge_receipt_actor.sql',
  '20261129185556_chat_legacy_read_privacy_receipt_actor.sql',`);
const healthy = "  assert.equal(routeState('healthy-edge-mode'), 'normal');";
replaceOnce(healthy, healthy + `
  const testMessage = 'e0330000-0000-4000-8000-000000000001';
  const secondMessage = 'e0330000-0000-4000-8000-000000000002';
  const recipientClaims = claims(owner, session);
  sql('legacy-summary-private-seen', \`begin;
    -- This archive ended after a block/unblock; its revoked pair must fail
    -- acknowledgement before this fixture reconstructs prior consent.
    \${recipientClaims}
    do $revoked$
    declare changed integer; message_id uuid;
    begin
      if public.can_users_chat('\${sender}','\${owner}') then
        raise exception 'fixture unexpectedly has current consent';
      end if;
      select id into message_id from public.messages where client_message_id='m16-text'
        and sender_id='\${sender}' and receiver_id='\${owner}';
      if message_id is null then raise exception 'fixture message missing'; end if;
      changed := public.rpc_ack_chat_receipts('\${sender}',array[message_id],false);
      if changed <> 0 then raise exception 'revoked pair acknowledged delivery'; end if;
    end $revoked$;
    reset role;
    -- Set up the pre-revocation state of this retained accepted-match pair.
    -- The archive's revoke/unblock sequence prevents a new intent (already
    -- matched), so undo that fixture revocation only within this transaction.
    delete from private.relationship_consent_revocations where
      profile_a_id=least((select id from public.profiles where user_id='\${sender}'),
        (select id from public.profiles where user_id='\${owner}')) and
      profile_b_id=greatest((select id from public.profiles where user_id='\${sender}'),
        (select id from public.profiles where user_id='\${owner}'));
    -- The pinned archive deliberately has no current publication consent.
    -- Bypass only that insert guard for this rolled-back synthetic seed.
    alter table public.messages disable trigger chat_enforce_publication_consent;
    insert into public.messages(id,sender_id,receiver_id,text,client_message_id)
      values ('\${testMessage}','\${sender}','\${owner}','synthetic test','dr2-summary-bridge'),
        ('\${secondMessage}','\${outsider}','\${owner}','second peer','dr2-summary-bridge-two');
    alter table public.messages enable trigger chat_enforce_publication_consent;
    \${claims(outsider, outsiderSession)}
    do $check$
    declare changed integer;
    begin
      changed := public.rpc_ack_chat_receipts('\${sender}',array['\${testMessage}'::uuid],false);
      if changed <> 0 then raise exception 'nonrecipient acknowledged delivery'; end if;
    end $check$;
    \${recipientClaims}
    do $check$
    declare prior integer; afterward integer; published boolean; all_peers uuid[]; page_peers uuid[];
      canonical timestamptz; legacy timestamptz; before_legacy timestamptz; changed integer;
    begin
      select unread_count into prior from public.rpc_get_chat_conversation_summaries(200,0) where other_user_id='\${sender}';
      if prior is null or prior < 1 then raise exception 'missing unread before private seen'; end if;
      select delivered_at into legacy from public.messages where id='\${testMessage}';
      if legacy is not null then raise exception 'unauthorized delivery was mirrored'; end if;
      changed := public.rpc_ack_chat_receipts('\${sender}',array['\${testMessage}'::uuid],false);
      if changed <> 1 then raise exception 'recipient delivery not acknowledged'; end if;
      select delivered_at, recipient_delivered_at, is_read into legacy, canonical, published
        from public.messages where id='\${testMessage}';
      if canonical is null or legacy is distinct from canonical or published is distinct from false then
        raise exception 'canonical delivery was not truthfully mirrored';
      end if;
      before_legacy := legacy;
      perform public.rpc_ack_chat_receipts('\${sender}',array['\${testMessage}'::uuid],false);
      select delivered_at into legacy from public.messages where id='\${testMessage}';
      if legacy is distinct from before_legacy then raise exception 'legacy delivery regressed on retry'; end if;
      perform public.rpc_mark_message_read('\${testMessage}');
      select unread_count into afterward from public.rpc_get_chat_conversation_summaries(200,0) where other_user_id='\${sender}';
      if afterward <> prior - 1 then raise exception 'private seen did not remove exactly one unread'; end if;
      select is_read into published from public.messages where id='\${testMessage}';
      if published is distinct from false then raise exception 'private seen published read'; end if;
      select array_agg(other_user_id order by last_message_created_at desc nulls last, last_message_id desc nulls last)
        into all_peers from public.rpc_get_chat_conversation_summaries(200,0);
      select array_agg(other_user_id order by page_no) into page_peers from (
        select other_user_id, 1 page_no from public.rpc_get_chat_conversation_summaries(1,0)
        union all select other_user_id, 2 page_no from public.rpc_get_chat_conversation_summaries(1,1)
      ) pages;
      if cardinality(all_peers) < 2 or page_peers is distinct from all_peers[1:2] then
        raise exception 'legacy summary page order changed';
      end if;
    end $check$;
    \${claims(outsider, outsiderSession)}
    do $check$
    declare observed boolean;
    begin
      select last_message_is_read into observed from public.rpc_get_chat_conversation_summaries(200,0)
        where other_user_id='\${owner}' and last_message_id='\${secondMessage}';
      if observed is distinct from false then raise exception 'peer summary leaked private read'; end if;
    end $check$;
    rollback;\`);
  sql('legacy-summary-denies-anon', "set role anon; select public.rpc_get_chat_conversation_summaries(10,0);", { expected: /42501:/ });
  receipt.cases.push('Actual DR2 wrapper: legacy private seen reduces only recipient summary without public read');
`);
const fenced = "  const fenced = json('explicit-fence', ownerOperation + fence());";
replaceOnce(fenced, fenced + `
  sql('fenced-legacy-summary-rejected', claims(owner, session) + 'select public.rpc_get_chat_conversation_summaries(10,0);',
    { expected: /PT426: CHAT_CLIENT_UPGRADE_REQUIRED/ });
`);
if (process.argv.includes('--concurrency')) {
  replaceOnce('    receipt.syntheticControlledSeal = true;',
    '    receipt.syntheticControlledSeal = false; receipt.concurrencyOnly = true;');
  const marker = "  receipt.cases.push('Actual DR2 wrapper: legacy private seen reduces only recipient summary without public read');";
  replaceOnce(marker, marker + `
  // This separate disposable run reconstructs a historical delivery before
  // reinstalling the exact bridge migration, and stops before activation.
  const deliveryId = 'e0440000-0000-4000-8000-000000000001';
  const seenId = 'e0440000-0000-4000-8000-000000000002';
  const historicalId = 'e0440000-0000-4000-8000-000000000003';
  const priorLegacyId = 'e0440000-0000-4000-8000-000000000004';
  const incomingId = 'e0440000-0000-4000-8000-000000000005';
  const priorAt = '2025-01-02 03:04:05+00';
  const bridge = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261126095449_chat_legacy_canonical_delivery_bridge.sql'), 'utf8');
  sql('concurrency-seed-and-bridge-reinstall', \`
    drop trigger chat_m13_mirror_canonical_delivery_to_legacy on public.messages;
    drop function private.chat_mirror_canonical_delivery_to_legacy();
    delete from private.relationship_consent_revocations where
      profile_a_id=least((select id from public.profiles where user_id='\${sender}'),(select id from public.profiles where user_id='\${owner}')) and
      profile_b_id=greatest((select id from public.profiles where user_id='\${sender}'),(select id from public.profiles where user_id='\${owner}'));
    insert into public.messages(id,sender_id,receiver_id,text,client_message_id,delivered_at) values
      ('\${deliveryId}','\${sender}','\${owner}','delivery','bridge-race-delivery',null),
      ('\${seenId}','\${sender}','\${owner}','seen','bridge-race-seen',null),
      ('\${priorLegacyId}','\${sender}','\${owner}','legacy','bridge-prior-legacy','\${priorAt}');
    alter table public.messages disable trigger chat_m13_guard_canonical_receipts;
    insert into public.messages(id,sender_id,receiver_id,text,client_message_id,recipient_delivered_at)
      values ('\${historicalId}','\${sender}','\${owner}','historical','bridge-historical','\${priorAt}');
    alter table public.messages enable trigger chat_m13_guard_canonical_receipts;
  \` + bridge);
  const recipient = claims(owner, session);
  const peerCount = recipient + "select unread_count from public.rpc_get_chat_conversation_summaries(200,0) where other_user_id='" + sender + "';";
  const baseline = Number(sql('race-unread-before', peerCount));
  assert.ok(Number.isInteger(baseline) && baseline >= 4);
  assert.equal(sql('race-no-implicit-historical-backfill', recipient + "select delivered_at is null from public.messages where id='" + historicalId + "';"), 't');
  assert.equal(sql('race-unauthorized-ack', claims(outsider, outsiderSession) + "select public.rpc_ack_chat_receipts('" + sender + "',array['" + deliveryId + "'::uuid],false);"), '0');
  const ack = recipient + "select public.rpc_ack_chat_receipts('" + sender + "',array['" + deliveryId + "'::uuid,'" + priorLegacyId + "'::uuid],false);";
  const seen = recipient + "select public.rpc_mark_message_read('" + seenId + "');";
  const incoming = "insert into public.messages(id,sender_id,receiver_id,text,client_message_id) values ('" + incomingId + "','" + sender + "','" + owner + "','new','bridge-race-new');";
  await withOpenWriter(ack + seen, async () => {
    assert.equal(Number(sql('race-summary-during-uncommitted-seen', peerCount)), baseline);
    sql('race-concurrent-ack-times-out', recipient + "set lock_timeout='500ms'; select public.rpc_ack_chat_receipts('" + sender + "',array['" + deliveryId + "'::uuid],false);", { expected: /55P03:/ });
    sql('race-concurrent-new-message-times-out', "set lock_timeout='500ms'; " + incoming, { expected: /55P03:/ });
  });
  assert.equal(sql('race-ack-retry-after-commit', recipient + "select public.rpc_ack_chat_receipts('" + sender + "',array['" + deliveryId + "'::uuid],false);"), '0');
  assert.equal(Number(sql('race-unread-after-seen', peerCount)), baseline - 1);
  sql('race-new-message-retry', incoming);
  assert.equal(Number(sql('race-unread-after-new-message', peerCount)), baseline);
  const state = json('race-final-receipts', recipient + \`select jsonb_build_object(
    'equalDelivery',(select delivered_at=recipient_delivered_at from public.messages where id='\${deliveryId}'),
    'preservesPrior',(select delivered_at='\${priorAt}'::timestamptz from public.messages where id='\${priorLegacyId}'),
    'historicalStillNull',(select delivered_at is null from public.messages where id='\${historicalId}'),
    'privateOnly',(select not is_read and recipient_read_at is null from public.messages where id='\${seenId}'),
    'incomingUnread',(select not is_read from public.messages where id='\${incomingId}'))\`);
  assert.deepEqual(state, { equalDelivery: true, preservesPrior: true, historicalStillNull: true, privateOnly: true, incomingUnread: true });
  receipt.cases.push('Concurrent ack and new-message lock timeouts retry without lost unread or legacy timestamp regression; no historical backfill');
  return;
`);
}
const testModule = new Module(harness, module);
testModule.filename = harness;
testModule.paths = Module._nodeModulePaths(__dirname);
testModule._compile(source, harness);
