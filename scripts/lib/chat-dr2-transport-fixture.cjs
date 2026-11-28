const assert = require('node:assert/strict');

function verifyDr2Transports({ sql, claims, safeSql, owner, sender, outsider, session, otherSession,
  outsiderSession, generation, target, permit, ownerOperation, receipt, preparedReports = false }) {
  const ownerClaims = claims(owner, session);
  const serviceClaims = "set role service_role; set request.jwt.claim.role = 'service_role';\n";
  const upgrade = { expected: /PT426: CHAT_CLIENT_UPGRADE_REQUIRED/ };
  const rejected = { expected: /42501:/ };
  const call = (name, ...args) => `select public.${name}(${args.map(safeSql).join(',')});`;
  const canonical = sql('route-fixture-owned-history', `select m.id from public.messages m
    where (m.receiver_id,m.sender_id) = (${safeSql(owner)},${safeSql(sender)}) and m.deleted_for_all is false
      and m.deleted_at is null and not exists (select 1 from public.message_hides h where h.user_id = m.receiver_id
        and h.message_id = m.id) order by m.created_at, m.id limit 1;`);
  assert.match(canonical, /^[0-9a-f-]{36}$/);

  // Installed 1.1.1 and 1.2.0 use authenticated RLS/legacy RPC surfaces.
  // Their asserted version headers have no authority to open recovered scope.
  for (const installed of ['1.1.1', '1.2.0', 'candidate']) {
    const legacy = ownerClaims + `set request.headers = '{"x-betweener-version":"${installed}"}';\n`;
    assert.equal(sql(`legacy-${installed}-direct-history-held`, legacy + `select count(*) from public.messages where id=${safeSql(canonical)};`), '0');
    sql(`legacy-${installed}-summaries-table-denied`, legacy + 'select count(*) from public.chat_conversation_summaries;', rejected);
    sql(`legacy-${installed}-summary-rpc-upgrade`, legacy + 'select public.rpc_get_chat_conversation_summaries();', upgrade);
    sql(`legacy-${installed}-read-upgrade`, legacy + call('rpc_mark_message_read', canonical), upgrade);
    sql(`legacy-${installed}-edit-upgrade`, legacy + call('edit_message', canonical, 'synthetic'), upgrade);
    sql(`legacy-${installed}-delete-upgrade`, legacy + call('rpc_delete_chat_message_for_everyone', canonical), upgrade);
    sql(`legacy-${installed}-legacy-delivery-upgrade`, legacy + call('rpc_acknowledge_messages_delivered', sender, canonical), upgrade);
    sql(`legacy-${installed}-v1-feed-upgrade`, legacy + 'select public.rpc_chat_mutation_page();', upgrade);
  }

  const ids = `array[${safeSql(canonical)}::uuid]`;
  sql('receipt-legacy-authority-upgrade', ownerClaims + `select public.rpc_ack_chat_receipts(${safeSql(sender)},${ids},false);`, upgrade);
  sql('seen-legacy-authority-upgrade', ownerClaims + `select public.rpc_chat_record_private_seen(${safeSql(sender)},${ids});`, upgrade);
  const proofArgs = [generation,target,permit,sender].map(safeSql).join(',');
  sql('scoped-receipt-denies-other-owner', claims(outsider, outsiderSession) +
    `select public.rpc_chat_recovered_ack_receipts(${proofArgs},${ids},false);`, rejected);
  sql('scoped-receipt-denies-other-session', claims(owner, otherSession) +
    `select public.rpc_chat_recovered_ack_receipts(${proofArgs},${ids},false);`, rejected);
  const receiptResult = sql('scoped-receipt-retains-pair-check', ownerClaims +
    `select public.rpc_chat_recovered_ack_receipts(${proofArgs},${ids},false);`);
  assert.match(receiptResult, /^[01]$/);
  assert.match(sql('scoped-private-seen-retains-owner-check', ownerClaims +
    `select public.rpc_chat_recovered_record_private_seen(${proofArgs},${ids});`), /^[01]$/);
  sql('public-callers-cannot-use-internal-writer', ownerClaims +
    `select private.rpc_ack_chat_receipts(${safeSql(sender)},${ids},false);`, rejected);

  sql('old-view-once-claim-upgrade', ownerClaims + call('rpc_claim_view_once_attachment', canonical), upgrade);
  sql('old-view-once-prepare-retains-mobile-acl', ownerClaims + call('rpc_prepare_view_once_attachment', canonical), rejected);
  sql('old-view-once-complete-retains-mobile-acl', ownerClaims + call('rpc_complete_view_once_attachment', canonical), rejected);
  sql('old-service-view-once-prepare-upgrade', serviceClaims + call('rpc_prepare_view_once_attachment', canonical), upgrade);
  sql('old-service-view-once-complete-upgrade', serviceClaims + call('rpc_complete_view_once_attachment', canonical), upgrade);
  assert.equal(sql('raw-storage-chat-objects-held', ownerClaims +
    "select count(*) from storage.objects where bucket_id in ('chat-media','voice-messages','chat-attachment-staging-v1-2','view-once-moderation');"), '0');
  sql('old-report-cannot-copy-chat-evidence', ownerClaims +
    call('rpc_submit_report', sender, 'synthetic', canonical), upgrade);
  const reportId = 'da228000-0000-4000-8000-000000000001';
  const genericReportId = 'da228000-0000-4000-8000-000000000002';
  if (!preparedReports) {
    sql('synthetic-existing-chat-report-evidence', `insert into public.reports
      (id,reporter_id,reported_id,reason,evidence_message_id,evidence_message_text)
      values (${safeSql(reportId)},${safeSql(owner)},${safeSql(sender)},'synthetic',${safeSql(canonical)},'held-synthetic'),
      (${safeSql(genericReportId)},${safeSql(owner)},${safeSql(sender)},'synthetic', null, null);`);
  }
  assert.equal(sql('old-report-copied-evidence-held', ownerClaims +
    `select count(*) from public.reports where id=${safeSql(reportId)};`), '0');
  assert.equal(sql('generic-owned-report-remains-available', ownerClaims +
    `select count(*) from public.reports where id=${safeSql(genericReportId)};`), '1');
  sql('old-service-publication-upgrade', serviceClaims +
    call('rpc_service_send_moderated_private_message', sender, owner, 'dr2-synthetic-op', 'synthetic'), upgrade);
  sql('old-service-attachment-claim-upgrade', serviceClaims +
    `select public.rpc_claim_chat_attachment_finalization(${safeSql(sender)},'dr2-synthetic-op','{}'::jsonb);`, upgrade);
  sql('old-service-cleanup-upgrade', serviceClaims + 'select public.rpc_claim_chat_attachment_cleanup(1);', upgrade);
  sql('service-role-direct-chat-reads-isolated', serviceClaims + 'select id from public.messages limit 1;', rejected);
  sql('service-rls-bypass-does-not-enable-chat-writes', serviceClaims +
    "update public.messages set text = 'held-synthetic';", upgrade);
  sql('mobile-cannot-use-trigger-only-guard', ownerClaims +
    'select public.chat_dr2_require_legacy_write_trigger();', rejected);

  sql('realtime-publisher-cannot-be-changed-by-mobile', ownerClaims + 'select private.chat_dr2_isolate_realtime();', rejected);
  const detached = sql('operator-detaches-chat-visibility-publication', `begin;
    do $$ begin
      if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
        alter publication supabase_realtime add table public.messages,public.message_reactions;
      else
        create publication supabase_realtime for table public.messages,public.message_reactions;
      end if;
    end; $$;
    ${ownerOperation}select private.chat_dr2_isolate_realtime();
    select private.chat_dr2_realtime_isolated(); rollback;`);
  assert.match(detached, /(^|\n)t$/);

  const pushId = 'da229000-0000-4000-8000-000000000001';
  sql('synthetic-old-queued-chat-push', `insert into private.push_notification_events
    (id,delivery_kind,recipient_user_id,actor_user_id,event_type,title,body,idempotency_key,expires_at)
    values (${safeSql(pushId)},'unicast',${safeSql(owner)},${safeSql(sender)},'message','fixture','synthetic',
      'dr2-synthetic-old-chat',clock_timestamp()+interval '2 minutes');`);
  assert.equal(sql('old-chat-db-push-no-dispatch', `select private.dispatch_push_notification_event_v1(${safeSql(pushId)});`), 'f');
  assert.deepEqual(JSON.parse(sql('old-chat-service-push-no-claim', serviceClaims +
    call('rpc_service_claim_push_notification_event_v1', pushId))), { claimStatus: 'not_authorized' });
  receipt.cases.push('Both legacy caller shapes fail closed for direct Chat/history, RPCs, canonical receipts, v1, and view-once');
  receipt.cases.push('Recovered receipt and seen routes require the current owner, session and permit and retain exact participant scope');
  receipt.cases.push('Chat storage direct reads and service-role finalization, cleanup and direct mutations are held');
  receipt.cases.push('Old Chat publication and queued Chat push require the scoped recovery isolation');
}

module.exports = { verifyDr2Transports };
