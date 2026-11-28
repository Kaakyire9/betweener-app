// Local executable specification only. This is not used by the app, the
// database, or an Edge Function and does not itself enforce any lock.
const equal = (left, right) => left === right && left != null;
const populated = (value) => typeof value === 'string' && value.trim().length > 0;

function captureDepartureEvidence(input) {
  const { generation, target, request, sender, recipient, message, attachment, secret, relationship } = input;
  if (!populated(generation) || !populated(target) || !populated(request?.id) || !request.authorized || request.state !== 'requested'
    || !equal(request.userId, sender?.userId) || !sender.active || !recipient?.active
    || !relationship?.pairLocked || !relationship.accepted || !relationship.verifiedConsent
    || relationship.blocked || relationship.proofRevoked || !Object.hasOwn(relationship, 'revocationVersion')
    || !(relationship.revocationVersion === null || populated(relationship.revocationVersion))
    || !equal(relationship.senderProfile, sender.profileId)
    || !equal(relationship.recipientProfile, recipient.profileId)
    || !equal(message?.senderId, sender.userId) || !equal(message.receiverId, recipient.userId)
    || !populated(message.id) || !populated(message.clientId) || !message.viewOnce || !message.encrypted
    || !message.published || message.deleted || message.hidden || message.consumed
    || !equal(attachment?.messageId, message.id) || !populated(attachment.id)
    || !equal(attachment.senderId, sender.userId) || !equal(attachment.receiverId, recipient.userId)
    || !equal(attachment.clientId, message.clientId) || !attachment.ready || !attachment.clean
    || attachment.deleted || attachment.expired || !populated(attachment.bucket) || !populated(attachment.path)
    || !equal(secret?.attachmentId, attachment.id) || !populated(secret.senderPublicKey)
    || !populated(secret.receiverKey) || !populated(secret.keyNonce) || !populated(secret.mediaNonce)
    || !populated(secret.algorithm)) return null;

  return Object.freeze({ generation, target, requestId: request.id, senderId: sender.userId,
    recipientId: recipient.userId, senderProfile: sender.profileId, recipientProfile: recipient.profileId,
    messageId: message.id, clientId: message.clientId, attachmentId: attachment.id,
    bucket: attachment.bucket, path: attachment.path, senderPublicKey: secret.senderPublicKey,
    receiverKey: secret.receiverKey, keyNonce: secret.keyNonce, mediaNonce: secret.mediaNonce,
    algorithm: secret.algorithm, revocationVersion: relationship.revocationVersion });
}

function mayClaimRetainedViewOnce(evidence, current) {
  if (!evidence || !current?.pairLocked || !equal(current.authenticatedUserId, evidence.recipientId)
    || !current.deletionCommitted || !current.senderDeleted
    || !current.recipientActive || current.blocked || current.proofRevoked || current.hidden
    || current.deleted || current.expired || current.consumed || !current.published || !current.ready
    || !current.clean || !current.encrypted || !current.viewOnce) return false;
  return ['generation', 'target', 'requestId', 'senderId', 'recipientId', 'senderProfile',
    'recipientProfile', 'messageId', 'clientId', 'attachmentId', 'bucket', 'path',
    'senderPublicKey', 'receiverKey', 'keyNonce', 'mediaNonce', 'algorithm']
    .every((key) => equal(evidence[key], current[key]))
    && evidence.revocationVersion === current.revocationVersion;
}

module.exports = { captureDepartureEvidence, mayClaimRetainedViewOnce };
