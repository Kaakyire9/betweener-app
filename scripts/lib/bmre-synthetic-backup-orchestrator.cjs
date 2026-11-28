/* global Buffer */
'use strict';

// Fixture-only rehearsal. Adapters are injected test doubles and this module
// neither grants Storage access nor provides an operational backup service.
// The state adapter must durably and atomically persist complete records, and
// destination.putIfAbsent must never overwrite. Those are test assumptions.
const { createHash } = require('node:crypto');
const { createEnvelope, recipientFingerprint } = require('./bmre-synthetic-envelope.cjs');
const { RETENTION_MS, DAY_MS } = require('./bmre-synthetic-backup-operations.cjs');

const fixture = Buffer.from('BMRE fixed synthetic backup fixture v1\n');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const fixtureDigest = digest(fixture);
const validTime = n => Number.isSafeInteger(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER - RETENTION_MS;
const canonicalBase64 = value => typeof value === 'string' && value.length > 0 &&
  Buffer.from(value, 'base64').toString('base64') === value;

async function alert(callback, code) {
  if (typeof callback !== 'function') return false;
  try { await callback({ synthetic: true, code }); return true; } catch (_) { return false; }
}

function prepare(runId, capturedAt, publicKey, fingerprint) {
  const box = createEnvelope(publicKey, fingerprint);
  try {
    const envelope = { version: 1, synthetic: true, runId, capturedAt, fixtureDigest, fingerprint,
      wrappedKey: box.wrappedKey,
      ciphertext: box.encrypt(fixture, `bmre-synthetic:${runId}:${capturedAt}`).toString('base64') };
    const bytes = Buffer.from(JSON.stringify(envelope));
    return { version: 1, synthetic: true, runId, capturedAt, fingerprint,
      archive: bytes.toString('base64'), archiveDigest: digest(bytes), status: 'prepared' };
  } finally { box.dispose(); }
}

function validRecord(record, runId, capturedAt, fingerprint) {
  if (!record || record.version !== 1 || record.synthetic !== true || record.runId !== runId ||
      record.capturedAt !== capturedAt || record.fingerprint !== fingerprint ||
      !['prepared', 'complete'].includes(record.status) || !canonicalBase64(record.archive) ||
      !/^[a-f0-9]{64}$/.test(record.archiveDigest || '')) return false;
  const bytes = Buffer.from(record.archive, 'base64');
  if (digest(bytes) !== record.archiveDigest) return false;
  try {
    const env = JSON.parse(bytes.toString('utf8'));
    return env.version === 1 && env.synthetic === true && env.runId === runId && env.capturedAt === capturedAt &&
      env.fixtureDigest === fixtureDigest && env.fingerprint === fingerprint &&
      canonicalBase64(env.wrappedKey) && canonicalBase64(env.ciphertext);
  } catch (_) { return false; }
}

async function runSyntheticBackup({ runId, capturedAt, now, recipientPublicKey, state, destination, onAlert } = {}) {
  if (typeof runId !== 'string' || !/^fixture-[a-f0-9]{16}$/.test(runId) ||
      !validTime(capturedAt) || !validTime(now) || now < capturedAt ||
      typeof recipientPublicKey !== 'string' || !/^\s*-----BEGIN (?:RSA )?PUBLIC KEY-----\r?\n/.test(recipientPublicKey) ||
      !state || typeof state.read !== 'function' || typeof state.write !== 'function' ||
      !destination || typeof destination.read !== 'function' || typeof destination.putIfAbsent !== 'function') {
    return { status: 'invalid' };
  }
  if (now - capturedAt >= RETENTION_MS) {
    return { status: 'expired', alertDelivered: await alert(onAlert, 'expired_run') };
  }
  let fingerprint;
  try { fingerprint = recipientFingerprint(recipientPublicKey); } catch (_) { return { status: 'invalid' }; }
  const objectKey = `synthetic-only/${runId}.json`;
  let record;
  try {
    record = await state.read(runId);
    if (record == null) {
      record = prepare(runId, capturedAt, recipientPublicKey, fingerprint);
      // Persist the exact encrypted bytes before the first destination write.
      await state.write(runId, record);
    } else if (!validRecord(record, runId, capturedAt, fingerprint)) {
      return { status: 'invalid_state', alertDelivered: await alert(onAlert, 'invalid_state') };
    }
    const expected = Buffer.from(record.archive, 'base64');
    const existing = await destination.read(objectKey);
    if (existing == null) {
      if (record.status === 'complete') {
        return { status: 'missing_copy', alertDelivered: await alert(onAlert, 'missing_copy') };
      }
      // A lost response remains prepared. On retry, read before any new put.
      await destination.putIfAbsent(objectKey, expected);
    } else if (!Buffer.isBuffer(existing) || !existing.equals(expected)) {
      return { status: 'conflict', alertDelivered: await alert(onAlert, 'destination_conflict') };
    }
    const verified = await destination.read(objectKey);
    if (!Buffer.isBuffer(verified) || !verified.equals(expected)) {
      return { status: 'unverified', alertDelivered: await alert(onAlert, 'readback_unverified') };
    }
    if (record.status !== 'complete') await state.write(runId, { ...record, status: 'complete' });
    const late = now - capturedAt >= DAY_MS;
    return { status: late ? 'complete_late' : 'complete',
      alertDelivered: late ? await alert(onAlert, 'missed_target') : false };
  } catch (_) {
    return { status: 'retry', alertDelivered: await alert(onAlert, 'run_incomplete') };
  }
}

module.exports = { runSyntheticBackup };
