const assert = require('node:assert/strict');

const chatReport = 'da228000-0000-4000-8000-000000000001';
const profileReport = 'da228000-0000-4000-8000-000000000002';
const chatReview = 'da22a000-0000-4000-8000-000000000001';
const profileReview = 'da22a000-0000-4000-8000-000000000002';
const pickedPush = 'da22a000-0000-4000-8000-000000000003';
const message = 'da22a000-0000-4000-8000-000000000004';
const attachment = 'da22a000-0000-4000-8000-000000000005';
const childSafetyReview = 'da22a000-0000-4000-8000-000000000006';
const pendingChatPush = 'da22a000-0000-4000-8000-000000000007';
const oldChatPush = 'da22a000-0000-4000-8000-000000000008';
const unrelatedPush = 'da22a000-0000-4000-8000-000000000009';
const approvedChatReview = 'da22a000-0000-4000-8000-000000000010';
const mediaPeer = 'e0110000-0000-4000-8000-000000000003';
const ownerProfile = 'e0120000-0000-4000-8000-000000000002';
const mediaPeerProfile = 'e0120000-0000-4000-8000-000000000003';
const serviceClaims = "set role service_role; set request.jwt.claim.role = 'service_role';\n";
const upgrade = { expected: /PT426: CHAT_CLIENT_UPGRADE_REQUIRED/ };
const denied = { expected: /42501:/ };

const scopedMediaPath = (sender, owner) => `${sender}/${owner}/dr2a-synthetic-original.jpg`;
const chatQuarantinePath = (owner) => `${owner}/dr2a-synthetic-op/test.jpg`;
const profileQuarantinePath = (owner) => `${owner}/dr2a-synthetic-profile.jpg`;
const childQuarantinePath = (owner) => `child-safety-hold/${owner}/dr2a-synthetic-profile.jpg`;
const broker = (event, reviewer) => `select public.rpc_service_chat_dr2a_moderation_evidence('${event}','${reviewer}');`;
const recordChatReview = (owner, sender) => `select public.rpc_service_record_content_moderation_event(
  '${owner}','${sender}','chat_image',null,'dr2a-synthetic-op','moderation-quarantine','${chatQuarantinePath(owner)}',
  'REVIEW','{}',0,null,'{}','synthetic','synthetic',null,null);`;
const reverseApprovedChat = `public.rpc_admin_reverse_content_moderation_event('${approvedChatReview}','synthetic appeal')`;

function prepareDr2aPrivileges({ sql, claims, owner, sender, session, receipt }) {
  const media = scopedMediaPath(mediaPeer, owner);
  sql('dr2a-add-synthetic-reviewer-evidence-and-preclaimed-work', `
    insert into public.internal_admins(user_id) values ('${owner}') on conflict do nothing;
    insert into storage.buckets (id,name,public) values
      ('chat-media','chat-media',false),('moderation-quarantine','moderation-quarantine',false) on conflict do nothing;
    insert into storage.objects(bucket_id,name,owner_id,metadata) values
      ('moderation-quarantine','${chatQuarantinePath(owner)}','${owner}','{}'),
      ('moderation-quarantine','${profileQuarantinePath(owner)}','${owner}','{}'),
      ('moderation-quarantine','${childQuarantinePath(owner)}','${owner}','{}'),
      ('chat-media','${media}','${mediaPeer}','{"size":381,"mimetype":"image/jpeg"}');
    insert into public.content_moderation_events
      (id,actor_user_id,target_user_id,content_type,client_content_id,storage_bucket,storage_path,decision,status,provider,provider_model,categories)
      values ('${chatReview}','${owner}','${sender}','chat_image','dr2a-synthetic-op','moderation-quarantine','${chatQuarantinePath(owner)}',
        'REVIEW','PENDING_REVIEW','synthetic','synthetic','{}'),
      ('${profileReview}','${owner}',null,'profile_image',null,'moderation-quarantine','${profileQuarantinePath(owner)}',
        'REVIEW','PENDING_REVIEW','synthetic','synthetic','{}'),
      ('${childSafetyReview}','${owner}',null,'profile_image',null,'moderation-quarantine','${childQuarantinePath(owner)}',
        'REVIEW','PENDING_REVIEW','synthetic','synthetic','{suspected_child_sexual_content}');
    insert into public.content_moderation_events
      (id,actor_user_id,target_user_id,content_type,storage_bucket,storage_path,decision,status,provider,provider_model,
       reviewed_at,reviewed_by,review_outcome)
      values ('${approvedChatReview}','${owner}','${sender}','chat_image','moderation-quarantine','${chatQuarantinePath(owner)}',
        'REVIEW','APPROVED','synthetic','synthetic',now(),'${owner}','APPROVE');
    insert into public.reports(id,reporter_id,reported_id,reason,evidence_message_id,evidence_message_text)
      select '${chatReport}','${owner}','${sender}','synthetic',m.id,'held-synthetic' from public.messages m
      where m.receiver_id='${owner}' and m.sender_id='${sender}' and m.deleted_for_all is false
        and m.deleted_at is null order by m.created_at,m.id limit 1;
    insert into public.reports(id,reporter_id,reported_id,reason) values ('${profileReport}','${owner}','${sender}','synthetic');
    insert into private.push_notification_events
      (id,delivery_kind,recipient_user_id,actor_user_id,event_type,title,body,idempotency_key,status,expires_at,claimed_at)
    values ('${pickedPush}','unicast','${owner}','${sender}','message','fixture','synthetic',
      'dr2a-synthetic-preclaimed-chat','processing',clock_timestamp()+interval '15 minutes',clock_timestamp()-interval '2 hours');
    insert into private.push_notification_events
      (id,delivery_kind,recipient_user_id,actor_user_id,event_type,title,body,idempotency_key,status,created_at,expires_at,completed_at)
    values ('${pendingChatPush}','unicast','${owner}','${sender}','message','fixture','synthetic',
      'dr2a-synthetic-pending-chat','pending',clock_timestamp()-interval '1 hour',clock_timestamp()-interval '1 minute',null),
      ('${oldChatPush}','unicast','${owner}','${sender}','message','fixture','synthetic',
      'dr2a-synthetic-old-complete-chat','delivered',clock_timestamp()-interval '32 days',clock_timestamp()-interval '31 days',clock_timestamp()-interval '31 days'),
      ('${unrelatedPush}','unicast','${owner}',null,'system_message','fixture','synthetic',
      'dr2a-synthetic-ordinary-expiry','pending',clock_timestamp()-interval '1 hour',clock_timestamp()-interval '1 minute',null);
  `);
  sql('dr2a-seed-authorized-synthetic-media-relationship', `begin;
    select set_config('request.jwt.claim.sub','${owner}',true);
    select private.relationship_record_decision('${ownerProfile}','${mediaPeerProfile}','reconfirmation','dr2a-synthetic-media');
    select set_config('request.jwt.claim.sub','${mediaPeer}',true);
    select private.relationship_record_decision('${mediaPeerProfile}','${ownerProfile}','reconfirmation','dr2a-synthetic-media');
    select private.relationship_finish_acceptance('${ownerProfile}','${mediaPeerProfile}','reconfirmation','dr2a-synthetic-media');
    commit;`);
  assert.equal(sql('dr2a-synthetic-media-current-consent',
    `select private.chat_pair_can_publish('${mediaPeer}','${owner}');`), 't');

  // Model pre-feed fixture data without adding events to the original twelve.
  sql('dr2a-seed-canonical-synthetic-recovered-media', `set session_replication_role='replica';
    insert into public.messages(id,sender_id,receiver_id,text,client_message_id,message_type,storage_path,
      attachment_state,view_once,is_view_once,encrypted_media,deleted_for_all)
    values ('${message}','${mediaPeer}','${owner}','','dr2a-media','image','${media}','ready',false,false,false,false);
    insert into public.message_attachments(id,message_id,client_message_id,sender_id,receiver_id,storage_path,
      attachment_type,mime_type,byte_size,lifecycle_status,validation_status,validation_details,is_view_once)
    values ('${attachment}','${message}','dr2a-media','${mediaPeer}','${owner}','${media}',
      'image','image/jpeg',381,'ready','clean','{"byte_size_verified":true,"signature_verified":true}',false);
    reset session_replication_role;`);
  const user = claims(owner, session);
  assert.equal(sql('dr2a-healthy-canonical-ownership-lookup', user +
    `select public.can_access_chat_storage_object('chat-media','${media}');`), 't');
  assert.equal(sql('dr2a-healthy-typed-admin-report-visibility', user +
    `select count(*) from public.rpc_admin_get_reports_queue() where id in ('${chatReport}','${profileReport}');`), '2');
  const evidence = JSON.parse(sql('dr2a-healthy-admin-evidence-broker', serviceClaims + broker(chatReview, owner)));
  assert.equal(evidence.chat_evidence, true);
  assert.equal(evidence.storage_path, chatQuarantinePath(owner));
  assert.equal(sql('dr2a-healthy-chat-event-record-replay', serviceClaims + recordChatReview(owner, sender)), chatReview);
  assert.equal(sql('dr2a-healthy-chat-decision-reversal-replay', user + `select ${reverseApprovedChat}->>'idempotent';`), 'true');
  receipt.cases.push('Healthy legacy media ownership, copied report access and service evidence broker retain their expected authority');
}

function verifyDr2aPrivileges({ sql, claims, owner, sender, outsider, session, outsiderSession,
  generation, target, permit, receipt }) {
  const user = claims(owner, session);
  const otherUser = claims(outsider, outsiderSession);
  const media = scopedMediaPath(mediaPeer, owner);
  const route = JSON.parse(sql('dr2a-route-state-immutable-scope', serviceClaims +
    'select public.rpc_service_chat_dr2_route_state();'));
  assert.deepEqual(route, { state: 'upgrade_required', generationId: generation, targetId: target });
  assert.equal(sql('dr2a-legacy-direct-media-lookup-held', user +
    `select public.can_access_chat_storage_object('chat-media','${media}');`), 'f');
  assert.equal(sql('dr2a-service-legacy-media-lookup-held', serviceClaims +
    `select public.can_access_chat_storage_object('chat-media','${media}','${owner}');`), 'f');
  assert.equal(sql('dr2a-legacy-staging-lookup-held', user +
    `select public.can_stage_chat_storage_object('chat-media','${owner}/${sender}/pending.jpg','${owner}');`), 'f');
  sql('dr2a-private-canonical-lookup-not-an-api', user +
    `select private.chat_dr2a_can_access_chat_storage_object('chat-media','${media}','${owner}');`, denied);
  const projection = `select public.rpc_chat_recovered_media('${generation}','${target}','${permit}','${message}','${attachment}');`;
  assert.deepEqual(JSON.parse(sql('dr2a-valid-recovered-media-still-authorized', user + projection)).attachments,
    [{ id: attachment, index: 0, kind: 'image', bucket: 'chat-media', path: media, leaseSeconds: 30 }]);
  sql('dr2a-recovered-media-denies-other-owner', otherUser + projection, denied);
  receipt.cases.push('Legacy media lookup holds while the validated recovery permit preserves only current owner and canonical media authorization');

  assert.equal(sql('dr2a-admin-report-view-holds-chat-rows', user +
    `select coalesce(array_agg(id)::text,'{}') from public.rpc_admin_get_reports_queue() where id in ('${chatReport}','${profileReport}');`),
  `{${profileReport}}`);
  assert.equal(sql('dr2a-admin-moderation-view-holds-chat-rows', user +
    `select coalesce(array_agg(event_id)::text,'{}') from public.rpc_admin_get_content_moderation_events(500)
      where event_id in ('${chatReview}','${profileReview}');`), `{${profileReview}}`);
  sql('dr2a-service-raw-copied-reports-read-held', serviceClaims + 'select evidence_message_text from public.reports;', denied);
  sql('dr2a-service-raw-moderation-read-held', serviceClaims + 'select storage_path from public.content_moderation_events;', denied);
  sql('dr2a-unprivileged-moderation-evidence-lookup-denied', user + broker(profileReview, owner), denied);
  sql('dr2a-moderation-evidence-broker-denies-non-admin', serviceClaims + broker(profileReview, outsider), denied);
  assert.equal(sql('dr2a-moderation-evidence-broker-holds-chat', serviceClaims +
    `select public.rpc_service_chat_dr2a_moderation_evidence('${chatReview}','${owner}') is null;`), 't');
  const profile = JSON.parse(sql('dr2a-profile-evidence-remains-scoped', serviceClaims + broker(profileReview, owner)));
  assert.equal(profile.chat_evidence, false);
  assert.equal(profile.storage_path, profileQuarantinePath(owner));
  sql('dr2a-child-safety-evidence-remains-restricted', serviceClaims + broker(childSafetyReview, owner),
    { expected: /42501: CHILD_SAFETY_REVIEWER_REQUIRED/ });
  sql('dr2a-admin-merge-preview-holds-before-identities-move', user +
    `select public.rpc_admin_preview_account_merge_case('${chatReport}');`, upgrade);
  sql('dr2a-admin-merge-executor-holds', user + `select public.rpc_admin_execute_account_merge_case('${chatReport}');`, upgrade);
  receipt.cases.push('Mixed privileged administrative SQL and shared service table ACLs hold copied Chat rows while preserving scoped profile evidence');

  sql('dr2a-human-review-cannot-release-held-chat', user +
    `select public.rpc_admin_resolve_content_moderation_event('${chatReview}','REJECT');`, upgrade);
  sql('dr2a-existing-chat-event-id-cannot-leak-via-record-replay', serviceClaims + recordChatReview(owner, sender), upgrade);
  sql('dr2a-existing-chat-decision-cannot-leak-via-reversal-replay', user + `select ${reverseApprovedChat};`, upgrade);
  sql('dr2a-content-retention-claims-held', serviceClaims +
    'select public.rpc_service_claim_moderation_evidence_retention(1);', upgrade);
  sql('dr2a-delete-chat-moderation-evidence-held',
    `delete from public.content_moderation_events where id='${chatReview}';`, upgrade);
  sql('dr2a-change-chat-report-evidence-held',
    `update public.reports set evidence_message_id=null,evidence_message_text=null where id='${chatReport}';`, upgrade);
  sql('dr2a-shared-quarantine-rename-held', `update storage.objects set name='${owner}/spoofed-profile.jpg'
    where bucket_id='moderation-quarantine' and name='${chatQuarantinePath(owner)}';`, upgrade);
  sql('dr2a-shared-quarantine-new-chat-metadata-held', `insert into storage.objects(bucket_id,name,owner_id)
    values ('moderation-quarantine','chat-image-pending/${owner}/client/blocked.jpg','${owner}');`, upgrade);
  sql('dr2a-bucket-public-exposure-held', "update storage.buckets set public=true where id='chat-media';", upgrade);
  sql('dr2a-retain-ordinary-profile-quarantine-operation', `update storage.objects set metadata='{"fixture":"profile"}'
    where bucket_id='moderation-quarantine' and name='${profileQuarantinePath(owner)}';`);
  assert.equal(sql('dr2a-pre-fence-claim-cannot-create-push-reservation', serviceClaims +
    `select count(*) from public.rpc_service_reserve_push_notification_deliveries_v1('${pickedPush}',array['${attachment}'::uuid]);`), '0');
  assert.equal(sql('dr2a-no-old-generation-push-reservation-row',
    `select count(*) from private.push_notification_delivery_reservations where event_id='${pickedPush}';`), '0');
  assert.equal(sql('dr2a-stale-chat-worker-cannot-complete-push', serviceClaims +
    `select public.rpc_service_complete_push_notification_event_v1('${pickedPush}',true,1,1,'synthetic');`), 'f');
  assert.equal(sql('dr2a-timed-chat-queue-entry-cannot-be-auto-expired',
    `select private.expire_pending_push_notification_events_v1(1,'${pendingChatPush}');`), '0');
  assert.equal(sql('dr2a-unrelated-push-expiry-remains-available',
    `select private.expire_pending_push_notification_events_v1(1,'${unrelatedPush}');`), '1');
  sql('dr2a-expiry-and-prune-sweep', 'select private.prune_push_notification_events_v1();');
  assert.equal(sql('dr2a-old-push-claim-retained-for-outcome-review',
    `select status from private.push_notification_events where id='${pickedPush}';`), 'processing');
  assert.equal(sql('dr2a-prune-preserves-completed-retired-chat-evidence',
    `select status from private.push_notification_events where id='${oldChatPush}';`), 'delivered');
  receipt.cases.push('Mixed Chat writes, moderation, quarantine, reservations and completion for a preclaimed Chat push remain held');
}

module.exports = { prepareDr2aPrivileges, verifyDr2aPrivileges };
