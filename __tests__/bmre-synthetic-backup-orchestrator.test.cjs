/* global Buffer */
'use strict';

require('../test/offline-network-guard.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runSyntheticBackup } = require('../scripts/lib/bmre-synthetic-backup-orchestrator.cjs');
const { openEnvelope } = require('../scripts/lib/bmre-synthetic-envelope.cjs');
const { DAY_MS, RETENTION_MS } = require('../scripts/lib/bmre-synthetic-backup-operations.cjs');

const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const runId = 'fixture-1234567890abcdef';
const capturedAt = DAY_MS;

// Dedicated disposable fixture directory; no network or real destination.
async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bmre-orchestrator-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const statePath = path.join(directory, 'state.json');
  const objectPath = path.join(directory, 'object.json');
  let puts = 0;
  const state = {
    async read() { try { return JSON.parse(await fs.readFile(statePath, 'utf8')); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; } },
    async write(_id, value) { const tmp = `${statePath}.tmp`; await fs.writeFile(tmp, JSON.stringify(value));
      await fs.rename(tmp, statePath); },
  };
  const destination = {
    async read() { try { return await fs.readFile(objectPath); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; } },
    async putIfAbsent(_key, bytes) { puts++; await fs.writeFile(objectPath, bytes, { flag: 'wx' }); },
  };
  const alerts = [];
  return { state, destination, statePath, objectPath, alerts, get puts() { return puts; },
    args: { runId, capturedAt, now: capturedAt, recipientPublicKey: keys.publicKey, state, destination,
      onAlert: async event => { alerts.push(event); } } };
}

test('interrupted committed upload resumes using the saved ciphertext without another put', async t => {
  const f = await fixture(t);
  const put = f.destination.putIfAbsent;
  f.destination.putIfAbsent = async (...args) => { await put(...args); throw new Error('response lost'); };
  assert.deepEqual(await runSyntheticBackup(f.args), { status: 'retry', alertDelivered: true });
  const prepared = await f.state.read();
  assert.equal(prepared.status, 'prepared');
  assert.ok(!JSON.stringify(prepared).includes('BMRE fixed synthetic backup fixture'));
  // Reconstruct both adapters from their on-disk files to simulate process restart.
  const state = { read: async () => JSON.parse(await fs.readFile(f.statePath, 'utf8')),
    write: async (_id, value) => fs.writeFile(f.statePath, JSON.stringify(value)) };
  const destination = { read: async () => fs.readFile(f.objectPath),
    putIfAbsent: async () => { throw new Error('unexpected duplicate put'); } };
  assert.deepEqual(await runSyntheticBackup({ ...f.args, state, destination }), { status: 'complete', alertDelivered: false });
  assert.equal(f.puts, 1);
  assert.equal((await state.read()).status, 'complete');
  const archive = JSON.parse(await fs.readFile(f.objectPath, 'utf8'));
  const box = openEnvelope(keys.privateKey, archive.wrappedKey);
  try {
    assert.equal(box.decrypt(Buffer.from(archive.ciphertext, 'base64'),
      `bmre-synthetic:${runId}:${capturedAt}`).toString(), 'BMRE fixed synthetic backup fixture v1\n');
  } finally { box.dispose(); }
  assert.deepEqual(f.alerts, [{ synthetic: true, code: 'run_incomplete' }]);
});

test('failure to persist prepared state prevents the destination write', async t => {
  const f = await fixture(t);
  f.state.write = async () => { throw new Error('simulated disk failure'); };
  assert.deepEqual(await runSyntheticBackup(f.args), { status: 'retry', alertDelivered: true });
  assert.equal(f.puts, 0);
  assert.equal(await f.destination.read(), null);
});

test('an occupied conflicting path is never overwritten and emits only a fixed alert', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.objectPath, 'unrelated synthetic bytes');
  assert.deepEqual(await runSyntheticBackup(f.args), { status: 'conflict', alertDelivered: true });
  assert.equal(await fs.readFile(f.objectPath, 'utf8'), 'unrelated synthetic bytes');
  assert.equal(f.puts, 0);
  assert.deepEqual(f.alerts, [{ synthetic: true, code: 'destination_conflict' }]);
});

test('completion requires matching destination readback and is rechecked after restart', async t => {
  const f = await fixture(t);
  assert.equal((await runSyntheticBackup(f.args)).status, 'complete');
  await fs.unlink(f.objectPath);
  assert.deepEqual(await runSyntheticBackup(f.args), { status: 'missing_copy', alertDelivered: true });
  assert.equal(f.puts, 1);
});

test('expiry, late completion, changed recipient and corrupt state are handled conservatively', async t => {
  const f = await fixture(t);
  assert.deepEqual(await runSyntheticBackup({ ...f.args, now: capturedAt + RETENTION_MS }),
    { status: 'expired', alertDelivered: true });
  assert.equal(f.puts, 0);
  assert.deepEqual(await runSyntheticBackup({ ...f.args, now: capturedAt + DAY_MS }),
    { status: 'complete_late', alertDelivered: true });
  assert.equal((await runSyntheticBackup({ ...f.args, recipientPublicKey: other.publicKey })).status, 'invalid_state');
  const state = await f.state.read();
  await f.state.write(runId, { ...state, archiveDigest: '0'.repeat(64) });
  assert.equal((await runSyntheticBackup(f.args)).status, 'invalid_state');
  assert.equal(f.puts, 1);
});

test('alert failure stays visible and invalid inputs never access adapters', async t => {
  const f = await fixture(t);
  assert.deepEqual(await runSyntheticBackup({ ...f.args, now: capturedAt + RETENTION_MS,
    onAlert: async () => { throw new Error('secret must not escape'); } }),
  { status: 'expired', alertDelivered: false });
  assert.deepEqual(await runSyntheticBackup({ ...f.args, runId: 'real-media' }), { status: 'invalid' });
  assert.equal(await f.state.read(), null);
  assert.equal(f.puts, 0);
});
