const assert = require('node:assert/strict');
const { test } = require('node:test');
const nacl = require('tweetnacl');
const { encodeBase64 } = require('tweetnacl-util');
const { isViewOnceImageEnvelope } = require('../supabase/functions/_shared/view-once-image-envelope.ts');

function envelope() {
  const sender = nacl.box.keyPair();
  const receiver = nacl.box.keyPair();
  const mediaKey = nacl.randomBytes(nacl.secretbox.keyLength);
  const keyNonce = nacl.randomBytes(nacl.box.nonceLength);
  return {
    isViewOnce: true,
    attachmentType: 'image',
    mimeType: 'image/jpeg',
    encryptedMediaAlg: 'nacl-secretbox',
    encryptedKeySender: encodeBase64(nacl.box(mediaKey, keyNonce, sender.publicKey, sender.secretKey)),
    encryptedKeyReceiver: encodeBase64(nacl.box(mediaKey, keyNonce, receiver.publicKey, sender.secretKey)),
    encryptedKeyNonce: encodeBase64(keyNonce),
    encryptedMediaNonce: encodeBase64(nacl.randomBytes(nacl.secretbox.nonceLength)),
    senderPublicKey: encodeBase64(sender.publicKey),
  };
}

test('accepts legacy/current NaCl photo envelopes for each allowed MIME', () => {
  const input = envelope();
  for (const mimeType of ['image/jpeg', 'image/png', 'image/webp', 'image/gif']) {
    assert.equal(isViewOnceImageEnvelope({ ...input, mimeType }), true, mimeType);
  }
});

test('requires view-once, image, exact allowed MIME and algorithm', () => {
  const input = envelope();
  for (const invalid of [null, undefined, [], 'image', 1]) {
    assert.equal(isViewOnceImageEnvelope(invalid), false);
  }
  for (const change of [
    { isViewOnce: false }, { isViewOnce: 'true' }, { attachmentType: 'video' },
    { mimeType: 'image/heic' }, { mimeType: 'IMAGE/JPEG' }, { mimeType: 'image/jpeg; charset=utf-8' },
    { encryptedMediaAlg: 'other' }, { encryptedMediaAlg: null },
  ]) assert.equal(isViewOnceImageEnvelope({ ...input, ...change }), false, JSON.stringify(change));
});

test('requires canonical base64 and exact key and nonce sizes', () => {
  const input = envelope();
  const fields = {
    encryptedKeySender: 48,
    encryptedKeyReceiver: 48,
    encryptedKeyNonce: 24,
    encryptedMediaNonce: 24,
    senderPublicKey: 32,
  };
  for (const [field, length] of Object.entries(fields)) {
    for (const invalid of [undefined, null, 1, '', '!', ' '.repeat(input[field].length),
      encodeBase64(new Uint8Array(length - 1)), encodeBase64(new Uint8Array(length + 1)),
      input[field] + '\n', input[field].replace(/\+/, '-').replace(/\//, '_') + '=']) {
      assert.equal(isViewOnceImageEnvelope({ ...input, [field]: invalid }), false, `${field}: ${String(invalid)}`);
    }
  }
  // This differs only in unused padding bits; a permissive decoder accepts it.
  const nonCanonical = `${'A'.repeat(42)}B=`;
  assert.equal(atob(nonCanonical).length, 32);
  assert.equal(isViewOnceImageEnvelope({ ...input, senderPublicKey: nonCanonical }), false);
});
