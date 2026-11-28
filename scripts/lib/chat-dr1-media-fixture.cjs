const assert = require('node:assert/strict');

function verifyDr1Media({ sql, claims, owner, sender, session, outsider, outsiderSession, generation, target, permit, receipt }) {
  const message = 'bd110000-0000-4000-8000-000000000012';
  const attachment = 'bd110000-0000-4000-8000-000000000013';
  const path = `${sender}/${owner}/dr1-media/synthetic.jpeg`;
  const projection = (label, {
    user = owner, sid = session, gen = generation, targetId = target, authority = permit,
    messageId = message, attachmentId = null, role = 'authenticated', expected,
  } = {}) => {
    const result = sql(label, claims(user, sid, role) + `select public.rpc_chat_recovered_media(
      '${gen}', '${targetId}', '${authority}', '${messageId}', ${attachmentId ? `'${attachmentId}'` : 'null'});`, { expected });
    return expected ? undefined : JSON.parse(result);
  };

  assert.equal(sql('dr1-media-privilege-surface', `select
    has_function_privilege('authenticated','public.rpc_chat_recovered_media(uuid,uuid,uuid,uuid,uuid)','execute')
    and not has_function_privilege('anon','public.rpc_chat_recovered_media(uuid,uuid,uuid,uuid,uuid)','execute')
    and not has_function_privilege('service_role','public.rpc_chat_recovered_media(uuid,uuid,uuid,uuid,uuid)','execute');`), 't');

  // Seed reconstructed rows as fixture data. The bounded media RPC still checks
  // attachment, ownership, live Storage metadata and policy as the caller.
  sql('dr1-media-canonical-fixture', `set session_replication_role='replica';
    insert into storage.buckets(id,name,public) values ('chat-media','chat-media',false) on conflict(id) do nothing;
    insert into public.messages(id,sender_id,receiver_id,text,client_message_id,message_type,storage_path,
      attachment_state,view_once,is_view_once,encrypted_media,deleted_for_all)
    values ('${message}','${sender}','${owner}','','dr1-media','image','${path}',
      'ready',false,false,false,false);
    insert into storage.objects(bucket_id,name,owner_id,metadata)
    values ('chat-media','${path}','${sender}','{"size":381,"mimetype":"image/jpeg"}');
    insert into public.message_attachments(id,message_id,client_message_id,sender_id,receiver_id,storage_path,
      attachment_type,mime_type,byte_size,lifecycle_status,validation_status,validation_details,is_view_once)
    values ('${attachment}','${message}','dr1-media','${sender}','${owner}','${path}',
      'image','image/jpeg',381,'ready','clean','{"byte_size_verified":true,"signature_verified":true}',false);
    reset session_replication_role;`);

  assert.deepEqual(projection('dr1-media-original-path-free'), {
    generationId: generation, targetId: target, messageId: message,
    attachments: [{ id: attachment, index: 0, kind: 'image' }],
  });
  assert.deepEqual(projection('dr1-media-authorized-generation-lease', { attachmentId: attachment }).attachments,
    [{ id: attachment, index: 0, kind: 'image', bucket: 'chat-media', path, leaseSeconds: 30 }]);
  assert.deepEqual(projection('dr1-media-wrong-message', { messageId: attachment, attachmentId: attachment }).attachments, []);
  projection('dr1-media-anonymous-denied', { user: '', sid: null, role: 'anon', expected: /42501:/ });
  projection('dr1-media-wrong-owner-denied', { user: outsider, sid: outsiderSession, expected: /42501:/ });
  projection('dr1-media-wrong-session-denied', { sid: outsiderSession, expected: /42501:/ });
  projection('dr1-media-wrong-generation-denied', { gen: attachment, expected: /22023: CHAT_GENERATION_MISMATCH/ });

  const fixtureState = (label, expression) => sql(label, `set session_replication_role='replica';
    update public.message_attachments set ${expression} where id='${attachment}';
    reset session_replication_role;`);
  fixtureState('dr1-media-mark-expired', "expires_at=statement_timestamp() - interval '1 day'");
  assert.deepEqual(projection('dr1-media-expired-denied', { attachmentId: attachment }).attachments, []);
  fixtureState('dr1-media-mark-view-once', `expires_at=null, is_view_once=true,
    validation_details='{"byte_size_verified":true,"ciphertext_verified":true}'`);
  assert.deepEqual(projection('dr1-media-view-once-denied').attachments, []);
  fixtureState('dr1-media-restore-ordinary-fixture', `is_view_once=false,
    validation_details='{"byte_size_verified":true,"signature_verified":true}'`);
  sql('dr1-media-mark-hidden', claims(owner, session) + `
    insert into public.message_hides(user_id,message_id,peer_id) values ('${owner}','${message}','${sender}');`);
  assert.deepEqual(projection('dr1-media-previously-authorized-but-hidden', { attachmentId: attachment }).attachments, []);
  receipt.cases.push('Recovered media authorized only for current owner, Auth session, target, generation and canonical visible originals, without locators in manifest or access to expired, hidden or view-once attachments');
}

module.exports = { verifyDr1Media };
