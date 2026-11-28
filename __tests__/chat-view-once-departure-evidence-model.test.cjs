const test = require('node:test');
const assert = require('node:assert/strict');
const { captureDepartureEvidence, mayClaimRetainedViewOnce } = require('../scripts/lib/chat-view-once-departure-evidence-model.cjs');

function fixture() {
  const input = { generation: 'g1', target: 't1', request: { id: 'request', userId: 'alice', authorized: true, state: 'requested' },
    sender: { userId: 'alice', profileId: 'p-a', active: true }, recipient: { userId: 'bob', profileId: 'p-b', active: true },
    relationship: { senderProfile: 'p-a', recipientProfile: 'p-b', pairLocked: true, accepted: true, verifiedConsent: true, blocked: false, proofRevoked: false, revocationVersion: null },
    message: { id: 'm1', clientId: 'client1', senderId: 'alice', receiverId: 'bob', viewOnce: true, encrypted: true, published: true },
    attachment: { id: 'a1', messageId: 'm1', clientId: 'client1', senderId: 'alice', receiverId: 'bob', ready: true, clean: true, bucket: 'chat-media', path: 'ciphertext' },
    secret: { attachmentId: 'a1', senderPublicKey: 'sender-key', receiverKey: 'receiver-key', keyNonce: 'kn', mediaNonce: 'mn', algorithm: 'nacl' } };
  const evidence = captureDepartureEvidence(input);
  const current = { ...evidence, authenticatedUserId: 'bob', pairLocked: true, deletionCommitted: true, senderDeleted: true, recipientActive: true,
    published: true, ready: true, clean: true, encrypted: true, viewOnce: true };
  return { input, evidence, current };
}

test('verified, exact, locked evidence permits the modeled recipient claim after soft deletion', () => {
  const { evidence, current } = fixture();
  assert.ok(evidence);
  assert.equal(mayClaimRetainedViewOnce(evidence, current), true);
});
test('an accepted label, missing pair lock, revoked proof or block cannot create evidence', () => {
  for (const [key, value] of [['verifiedConsent', false], ['pairLocked', false], ['proofRevoked', true], ['blocked', true]]) {
    const { input } = fixture(); input.relationship[key] = value;
    assert.equal(captureDepartureEvidence(input), null, key);
  }
});
test('capture requires a still-active sender and an authorized matching deletion request', () => {
  for (const change of [i => { i.sender.active = false; }, i => { i.request.authorized = false; },
    i => { i.request.userId = 'other'; }, i => { i.request.state = 'completed'; }]) {
    const { input } = fixture(); change(input); assert.equal(captureDepartureEvidence(input), null);
  }
});
test('capture requires exact publication, attachment, encrypted envelope and sender key', () => {
  for (const change of [i => { i.message.encrypted = false; }, i => { i.attachment.messageId = 'other'; },
    i => { i.attachment.clientId = 'other'; }, i => { i.attachment.receiverId = 'other'; },
    i => { i.attachment.clean = false; }, i => { i.secret.senderPublicKey = ''; },
    i => { i.secret.attachmentId = 'other'; }, i => { i.message.consumed = true; }]) {
    const { input } = fixture(); change(input); assert.equal(captureDepartureEvidence(input), null);
  }
});
test('a different generation, target, recipient, object or encrypted key cannot reuse evidence', () => {
  for (const key of ['generation', 'target', 'requestId', 'senderId', 'recipientId', 'senderProfile', 'recipientProfile',
    'messageId', 'clientId', 'attachmentId', 'bucket', 'path', 'senderPublicKey', 'receiverKey', 'keyNonce', 'mediaNonce', 'algorithm']) {
    const { evidence, current } = fixture(); current[key] = 'different';
    assert.equal(mayClaimRetainedViewOnce(evidence, current), false, key);
  }
});
test('new revocation, block, changed eligibility or replay prevents disclosure', () => {
  for (const [key, value] of [['revocationVersion', 'new'], ['blocked', true], ['proofRevoked', true], ['hidden', true],
    ['deleted', true], ['expired', true], ['consumed', true], ['recipientActive', false], ['pairLocked', false],
    ['deletionCommitted', false], ['senderDeleted', false], ['published', false], ['ready', false], ['clean', false]]) {
    const { evidence, current } = fixture(); current[key] = value;
    assert.equal(mayClaimRetainedViewOnce(evidence, current), false, key);
  }
});
test('same earlier revocation watermark is not itself proof of current consent', () => {
  const { input } = fixture(); input.relationship.revocationVersion = 'old'; input.relationship.verifiedConsent = false;
  assert.equal(captureDepartureEvidence(input), null);
});
test('missing watermark evidence and a different authenticated claimant are denied', () => {
  const { input, evidence, current } = fixture();
  delete input.relationship.revocationVersion;
  assert.equal(captureDepartureEvidence(input), null);
  current.authenticatedUserId = 'mallory';
  assert.equal(mayClaimRetainedViewOnce(evidence, current), false);
});
