/* global Buffer */
'use strict';

// Synthetic recovery drills only. This helper is not an operational backup,
// approved real-media capture tool, or independently qualified key manager.

const {
  constants,
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
} = require('node:crypto');

const keyLength = 32;
const nonceLength = 12;
const tagLength = 16;

function fingerprint(publicKey) {
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(spki).digest('hex');
}

function recipientFingerprint(keyPem) {
  return fingerprint(createPublicKey(keyPem));
}

function rsaOaepOptions(key) {
  if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 2048) {
    throw new Error('The recipient must use an RSA key of at least 2048 bits');
  }
  return { key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' };
}

function associatedBytes(associatedData) {
  return typeof associatedData === 'string' ? Buffer.from(associatedData, 'utf8') : associatedData;
}

function keyLifetime(key) {
  let disposed = false;
  return {
    get() {
      if (disposed) throw new Error('The media envelope has been disposed');
      return key;
    },
    dispose() {
      key.fill(0);
      disposed = true;
    },
  };
}

function createEnvelope(publicKeyPem, expectedSpkiSha256) {
  if (!/^\s*-----BEGIN (?:RSA )?PUBLIC KEY-----\r?\n/.test(publicKeyPem)) {
    throw new Error('The capture requires a PEM public key');
  }
  const publicKey = createPublicKey(publicKeyPem);
  const options = rsaOaepOptions(publicKey);
  if (typeof expectedSpkiSha256 !== 'string' || fingerprint(publicKey) !== expectedSpkiSha256.toLowerCase()) {
    throw new Error('The capture recipient fingerprint does not match');
  }

  const key = randomBytes(keyLength);
  let wrappedKey;
  try {
    wrappedKey = publicEncrypt(options, key).toString('base64');
  } catch (error) {
    key.fill(0);
    throw error;
  }
  const lifetime = keyLifetime(key);

  return {
    wrappedKey,
    encrypt(bytes, associatedData) {
      const nonce = randomBytes(nonceLength);
      const cipher = createCipheriv('aes-256-gcm', lifetime.get(), nonce, { authTagLength: tagLength });
      cipher.setAAD(associatedBytes(associatedData));
      return Buffer.concat([nonce, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
    },
    dispose: lifetime.dispose,
  };
}

function openEnvelope(privateKeyPem, wrappedKey) {
  if (typeof wrappedKey !== 'string') throw new Error('The wrapped key must be base64');
  const encodedKey = Buffer.from(wrappedKey, 'base64');
  if (!encodedKey.length || encodedKey.toString('base64') !== wrappedKey) {
    throw new Error('The wrapped key must be canonical base64');
  }

  const key = privateDecrypt(rsaOaepOptions(createPrivateKey(privateKeyPem)), encodedKey);
  if (key.length !== keyLength) {
    key.fill(0);
    throw new Error('Unexpected media envelope key length');
  }
  const lifetime = keyLifetime(key);

  return {
    decrypt(bytes, associatedData) {
      if (!(bytes instanceof Uint8Array) || bytes.length < nonceLength + tagLength) {
        throw new Error('The encrypted media envelope is truncated or invalid');
      }
      const nonce = bytes.subarray(0, nonceLength);
      const body = bytes.subarray(nonceLength, -tagLength);
      const tag = bytes.subarray(-tagLength);
      const decipher = createDecipheriv('aes-256-gcm', lifetime.get(), nonce, { authTagLength: tagLength });
      decipher.setAAD(associatedBytes(associatedData));
      decipher.setAuthTag(tag);
      const plaintext = decipher.update(body);
      try {
        return Buffer.concat([plaintext, decipher.final()]);
      } finally {
        plaintext.fill(0);
      }
    },
    dispose: lifetime.dispose,
  };
}

module.exports = { createEnvelope, openEnvelope, recipientFingerprint };
