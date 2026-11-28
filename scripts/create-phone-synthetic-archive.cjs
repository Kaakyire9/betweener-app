/* global Buffer */
'use strict';

// Offline experiment: creates one fixed synthetic archive. Never reads Storage,
// an owner private key, arbitrary input content, or user media.
const crypto = require('node:crypto');
const fs = require('node:fs');
const { createEnvelope } = require('./lib/bmre-synthetic-envelope.cjs');

const format = 'betweener-synthetic-recovery-drill-v1';
const objectId = 'd0bc73f8-7cca-49c8-86e0-4fcfbaa0b204';
const sourceSha256 = '65a54ea39d195a55c7521c7ab452b91747921307cb5383d4ae7db7c4d288d0e8';
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function createSyntheticArchive(publicPem, fingerprint) {
  const object = Buffer.from('Betweener staging storage restore drill: synthetic data only.\n');
  if (object.length !== 62 || sha(object) !== sourceSha256) throw Error('Synthetic fixture mismatch');
  const envelope = createEnvelope(publicPem, fingerprint);
  try {
    const manifest = { format, project: 'xsgzxadwuxuziubglvps', bucket: 'bmre-storage-drill-d0bc73f8',
      objectPath: 'synthetic.txt', objectId, synthetic: true, sourceSize: 62, sourceSha256, cipherFile: 'object.bin' };
    const aad = part => `${format}:${objectId}:${part}`;
    return Buffer.from(JSON.stringify({ packageFormat: 'betweener-synthetic-portable-package-v1',
      format, objectId, recipient: fingerprint, wrappedKey: envelope.wrappedKey,
      encryptedManifest: envelope.encrypt(Buffer.from(JSON.stringify(manifest)), aad('manifest')).toString('base64'),
      encryptedObject: envelope.encrypt(object, aad('object')).toString('base64') }));
  } finally { envelope.dispose(); object.fill(0); }
}

if (require.main === module) {
  try {
    const [publicPath, fingerprint, outputPath, ...extra] = process.argv.slice(2);
    if (!publicPath || !fingerprint || !outputPath || extra.length) throw Error('Expected public-key path, fingerprint and new output path');
    const stat = fs.statSync(publicPath);
    if (!stat.isFile() || stat.size > 4096) throw Error('Invalid public-key file');
    const archive = createSyntheticArchive(fs.readFileSync(publicPath, 'utf8'), fingerprint);
    fs.writeFileSync(outputPath, archive, { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ archiveSha256: sha(archive), syntheticSha256: sourceSha256, syntheticBytes: 62 }));
  } catch (error) {
    console.error(`Synthetic archive failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { createSyntheticArchive };
