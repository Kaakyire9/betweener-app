const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { randomBytes } = require('node:crypto');
const Module = require('node:module');
const ts = require('typescript');
const nacl = require('tweetnacl');
const { encodeBase64 } = require('tweetnacl-util');

// Exercise the actual app crypto with local platform substitutes.
const filename = require.resolve('../lib/e2ee.ts');
const source = readFileSync(filename, 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;
const cryptoModule = new Module(filename, module);
cryptoModule.filename = filename;
cryptoModule.paths = module.paths;
const standardRequire = cryptoModule.require.bind(cryptoModule);
cryptoModule.require = (id) => {
  if (id === 'expo-crypto') return { getRandomBytes: (size) => new Uint8Array(randomBytes(size)) };
  if (id === 'expo-secure-store') return {};
  return standardRequire(id);
};
cryptoModule._compile(compiled, filename);
const { encryptMediaBytes, decryptMediaBytes, ENCRYPTED_MEDIA_OVERHEAD_BYTES } = cryptoModule.exports;
const { prepareDurableViewOnceAttachment } = require('../lib/chat/attachments/view-once-send-service.ts');

test('on-phone image preparation stages ciphertext decryptable by the intended participants', async () => {
  const sender = nacl.box.keyPair();
  const receiver = nacl.box.keyPair();
  const unrelated = nacl.box.keyPair();
  const original = new Uint8Array([255, 216, 255, 4, 5, 6]);
  const plain = new Uint8Array(original);
  let staged;
  const prepared = await prepareDurableViewOnceAttachment({
    kind: 'image', uri: 'file://photo.jpg', fileName: 'photo.jpg', contentType: 'image/jpeg',
    receiverPublicKey: encodeBase64(receiver.publicKey), imageLimitBytes: 100, videoLimitBytes: 100,
    getFileSize: async () => plain.length,
    readBytes: async () => plain,
    encrypt: ({ plainBytes, receiverPublicKey }) => encryptMediaBytes({
      plainBytes, senderKeypair: sender, receiverPublicKeyB64: receiverPublicKey,
    }),
    persistCiphertext: async ({ bytes }) => { staged = new Uint8Array(bytes); return 'file://photo.jpg.enc'; },
  });
  assert.equal(staged.length, original.length + ENCRYPTED_MEDIA_OVERHEAD_BYTES);
  assert.notDeepEqual(staged.subarray(0, original.length), original);
  assert.deepEqual(plain, new Uint8Array(original.length));
  const decrypt = (cipherBytes, secretKey) => decryptMediaBytes({
    cipherBytes, mediaNonceB64: prepared.mediaNonceB64, keyNonceB64: prepared.keyNonceB64,
    encryptedKeyB64: prepared.encryptedKeyReceiverB64,
    senderPublicKeyB64: encodeBase64(sender.publicKey), receiverSecretKeyB64: encodeBase64(secretKey),
  });
  assert.deepEqual(await decrypt(staged, receiver.secretKey), original);
  assert.deepEqual(await decryptMediaBytes({
    cipherBytes: staged, mediaNonceB64: prepared.mediaNonceB64, keyNonceB64: prepared.keyNonceB64,
    encryptedKeyB64: prepared.encryptedKeySenderB64,
    senderPublicKeyB64: encodeBase64(sender.publicKey), receiverSecretKeyB64: encodeBase64(sender.secretKey),
  }), original);
  assert.equal(await decrypt(staged, unrelated.secretKey), null);
  const tampered = new Uint8Array(staged);
  tampered[0] ^= 1;
  assert.equal(await decrypt(tampered, receiver.secretKey), null);
});
