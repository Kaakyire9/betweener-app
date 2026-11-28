const assert = require('node:assert/strict');

function verifyDr2Renewal({
  sql, claims, owner, session, outsider, outsiderSession, generation, target, permit, cursor,
  operation, attestOperation, receipt,
}) {
  const renewal = `public.rpc_chat_recovery_renew('${generation}','${target}','${permit}')`;
  const read = (name, actorSession = session) => JSON.parse(sql(name,
    `${claims(owner, actorSession)} select ${renewal};`));
  const checkState = (value, state) => assert.deepEqual(value, { generationId: generation, targetId: target, state });
  checkState(read('renewal-current-session'), 'continue');

  const replacementSession = 'bd220000-0000-4000-8000-000000000003';
  sql('renewal-replacement-session-seed', `insert into auth.sessions(id,user_id)
    values ('${replacementSession}','${owner}') on conflict (id) do nothing;`);
  checkState(read('renewal-same-owner-replacement-session', replacementSession), 'reconcile');
  sql('renewal-expire-auth-session', `update auth.sessions set not_after=now()-interval '1 minute'
    where id='${replacementSession}' and user_id='${owner}';`);
  sql('renewal-expired-auth-denied', `${claims(owner, replacementSession)} select ${renewal};`,
    { expected: /42501: CHAT_RECOVERY_AUTH_REQUIRED/ });
  sql('renewal-mismatched-auth-denied', `${claims('bd220000-0000-4000-8000-000000000005', session)} select ${renewal};`,
    { expected: /42501: CHAT_RECOVERY_AUTH_REQUIRED/ });
  sql('renewal-another-account-cannot-use-permit', `${claims(outsider, outsiderSession)} select ${renewal};`,
    { expected: /42501: CHAT_RECOVERY_RENEWAL_SCOPE_INVALID/ });

  const visibility = `(user_id,peer_user_id)=('${owner}','${outsider}')`;
  const prior = sql('renewal-read-synthetic-visibility', `select coalesce((select hidden::text
    from public.peer_visibility_prefs where ${visibility}), 'absent');`);
  assert.ok(['absent', 'true', 'false'].includes(prior));
  sql('renewal-change-visibility', `insert into public.peer_visibility_prefs(user_id,peer_user_id,hidden)
    values ('${owner}','${outsider}',${prior !== 'true'})
    on conflict (user_id,peer_user_id) do update set hidden=excluded.hidden;`);
  checkState(read('renewal-drift-requires-reattestation'), 'reattestation_required');
  sql('renewal-restore-synthetic-visibility', prior === 'absent'
    ? `delete from public.peer_visibility_prefs where ${visibility};`
    : `update public.peer_visibility_prefs set hidden=${prior} where ${visibility};`);
  checkState(read('renewal-unchanged-scope-continues'), 'continue');

  sql('renewal-retire-operator-evidence', `update private.chat_recovery_authority set expires_at=now()-interval '1 minute'
    where (generation_id,target_id,owner_user_id)=('${generation}','${target}','${owner}');`);
  checkState(read('renewal-expired-evidence-holds'), 'reattestation_required');
  const oldFeedCall = `public.rpc_chat_mutation_page_v2('${generation}','${target}','${permit}','${cursor}',1)`;
  sql('renewal-expired-permit-cannot-read', `${claims(owner, session)} select ${oldFeedCall};`, { expected: /42501:/ });

  const freshEvidence = 'bd220000-0000-4000-8000-000000000006';
  sql('renewal-fresh-authoritative-evidence', `${attestOperation}
    select private.chat_dr2_admit_owner('${operation}','${owner}','${freshEvidence}',repeat('8',64),now()+interval '20 minutes');`);
  checkState(read('renewal-new-evidence-requires-reconciliation'), 'reconcile');
  checkState(read('renewal-repeat-is-read-only'), 'reconcile');
  sql('renewal-old-permit-remains-denied', `${claims(owner, session)} select ${oldFeedCall};`, { expected: /42501:/ });
  const manifest = JSON.parse(sql('renewal-fresh-owner-scoped-manifest', `${claims(owner, session)}
    select public.rpc_chat_recovery_step('${generation}','${target}',null,null);`));
  assert.equal(manifest.stage, 'manifest');
  assert.equal(manifest.generationId, generation);
  assert.equal(manifest.targetId, target);
  assert.equal(manifest.pageIndex, 0);
  receipt.cases.push('Permit continuation, replacement and expired Auth sessions, expired evidence, privileged reattestation and fresh manifest. Old permit remains denied.');
}

module.exports = { verifyDr2Renewal };
