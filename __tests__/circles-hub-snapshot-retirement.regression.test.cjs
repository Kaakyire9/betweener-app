/* global __dirname */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { compileFunction } = require('node:vm');
const ts = require('typescript');

// Exercise the actual store with delayed synthetic native storage operations.
// The final test is a negative control for independent JS instances.
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function createFixture({ stored = new Map(), legacy = new Map() } = {}) {
  let beforeWrite = async () => {};
  let beforeRead = async () => {};
  const core = {
    async readOfflineState(key) {
      await beforeRead(key);
      return { data: stored.get(key) ?? null, savedAt: null, isStale: false };
    },
    async writeOfflineEnvelope(key, data) {
      await beforeWrite(key, data);
      stored.set(key, structuredClone(data));
    },
  };
  const persisted = {
    async peekCacheEnvelope(key) { return legacy.get(key) ?? null; },
    async removeCache(key) { legacy.delete(key); },
  };
  const filename = path.join(__dirname, '../lib/offline/circles-store.ts');
  const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const module = { exports: {} };
  compileFunction(outputText, ['require', 'module', 'exports'], { filename })(
    (name) => {
      if (name === '@/lib/offline/core') return core;
      if (name === '@/lib/persisted-cache') return persisted;
      throw new Error(`Unexpected synthetic dependency: ${name}`);
    },
    module,
    module.exports,
  );
  return {
    store: module.exports,
    stored,
    legacy,
    pauseWrites(fn) { beforeWrite = fn; },
    pauseReads(fn) { beforeRead = fn; },
  };
}

test('same-key writes finish in invocation order despite delayed storage', async () => {
  const fixture = createFixture();
  const entered = deferred(), release = deferred();
  fixture.pauseWrites(async (_key, snapshot) => {
    if (snapshot.marker === 'old') { entered.resolve(); await release.promise; }
  });
  const old = fixture.store.writeCirclesHubSnapshot('alice', 'scope', { marker: 'old' });
  await entered.promise;
  // Model Alice retiring, Bob becoming current, and Alice returning before
  // the original native storage write has completed.
  const newer = fixture.store.writeCirclesHubSnapshot('alice', 'scope', { marker: 'new' });
  release.resolve();
  await Promise.all([old, newer]);
  const result = await fixture.store.readCirclesHubSnapshotState('alice', 'scope');
  assert.equal(result.data.marker, 'new');
});

test('a delayed legacy migration finishes before a later same-key write', async () => {
  const fixture = createFixture();
  fixture.legacy.set('cache:circles:v2:alice:scope', { data: { marker: 'legacy' } });
  const entered = deferred(), release = deferred();
  fixture.pauseWrites(async (_key, snapshot) => {
    if (snapshot.marker === 'legacy') { entered.resolve(); await release.promise; }
  });
  const migration = fixture.store.migrateLegacyCirclesHubSnapshot('alice', 'scope');
  await entered.promise;
  const fresh = fixture.store.writeCirclesHubSnapshot('alice', 'scope', { marker: 'fresh' });
  release.resolve();
  await Promise.all([migration, fresh]);
  const result = await fixture.store.readCirclesHubSnapshotState('alice', 'scope');
  assert.equal(result.data.marker, 'fresh');
});

test('a stalled snapshot does not block another profile', async () => {
  const fixture = createFixture();
  const entered = deferred(), release = deferred();
  fixture.pauseWrites(async (key) => {
    if (key.includes(':alice:')) { entered.resolve(); await release.promise; }
  });
  const old = fixture.store.writeCirclesHubSnapshot('alice', 'scope', { marker: 'old' });
  await entered.promise;
  await fixture.store.writeCirclesHubSnapshot('bob', 'scope', { marker: 'bob' });
  assert.equal((await fixture.store.readCirclesHubSnapshotState('bob', 'scope')).data.marker, 'bob');
  release.resolve();
  await old;
});

test('a rejected write does not stall subsequent writes for the same key', async () => {
  const fixture = createFixture();
  fixture.pauseWrites(async (_key, snapshot) => {
    if (snapshot.marker === 'failed') throw new Error('synthetic storage failure');
  });
  await assert.rejects(fixture.store.writeCirclesHubSnapshot('alice', 'scope', { marker: 'failed' }));
  await fixture.store.writeCirclesHubSnapshot('alice', 'scope', { marker: 'next' });
  assert.equal((await fixture.store.readCirclesHubSnapshotState('alice', 'scope')).data.marker, 'next');
});

test('optional guard rejects a retired load after a newer load', async () => {
  const fixture = createFixture();
  const release = deferred();
  let current = true;
  const oldLoad = (async () => {
    await release.promise;
    await fixture.store.writeCirclesHubSnapshot('alice', 'scope', { marker: 'old load' }, { isCurrent: () => current });
  })();
  current = false;
  await fixture.store.writeCirclesHubSnapshot('alice', 'scope', { marker: 'new load' });
  release.resolve();
  await oldLoad;
  assert.equal((await fixture.store.readCirclesHubSnapshotState('alice', 'scope')).data.marker, 'new load');
});

test('negative control: an unfenced retired load can submit its old snapshot after the new load', async () => {
  const fixture = createFixture();
  const release = deferred();
  const oldLoad = (async () => {
    await release.promise;
    await fixture.store.writeCirclesHubSnapshot('alice', 'scope', { marker: 'old load' });
  })();
  await fixture.store.writeCirclesHubSnapshot('alice', 'scope', { marker: 'new load' });
  release.resolve();
  await oldLoad;
  assert.equal((await fixture.store.readCirclesHubSnapshotState('alice', 'scope')).data.marker, 'old load');
});

test('a write retired while waiting in the queue does not reach storage', async () => {
  const fixture = createFixture();
  const entered = deferred(), release = deferred();
  fixture.pauseWrites(async (_key, snapshot) => {
    if (snapshot.marker === 'first') { entered.resolve(); await release.promise; }
  });
  const first = fixture.store.writeCirclesHubSnapshot('alice', 'scope', { marker: 'first' });
  await entered.promise;
  let current = true;
  const stale = fixture.store.writeCirclesHubSnapshot('alice', 'scope', { marker: 'stale' }, { isCurrent: () => current });
  current = false;
  release.resolve();
  await Promise.all([first, stale]);
  assert.equal((await fixture.store.readCirclesHubSnapshotState('alice', 'scope')).data.marker, 'first');
});

test('a retired legacy migration does not write or delete the legacy snapshot', async () => {
  const fixture = createFixture();
  fixture.legacy.set('cache:circles:v2:alice:scope', { data: { marker: 'legacy' } });
  const entered = deferred(), release = deferred();
  fixture.pauseReads(async () => { entered.resolve(); await release.promise; });
  let current = true;
  const migration = fixture.store.migrateLegacyCirclesHubSnapshot('alice', 'scope', () => current);
  await entered.promise;
  current = false;
  release.resolve();
  assert.equal(await migration, null);
  assert.equal(fixture.stored.size, 0);
  assert.equal(fixture.legacy.size, 1);
});

test('negative control: retirement cannot cancel a native write already started', async () => {
  const fixture = createFixture();
  const entered = deferred(), release = deferred();
  fixture.pauseWrites(async () => { entered.resolve(); await release.promise; });
  let current = true;
  const write = fixture.store.writeCirclesHubSnapshot('alice', 'scope', { marker: 'started' }, { isCurrent: () => current });
  await entered.promise;
  current = false;
  release.resolve();
  await write;
  assert.equal((await fixture.store.readCirclesHubSnapshotState('alice', 'scope')).data.marker, 'started');
});

test('negative control: separate JS instances can still overwrite the same key', async () => {
  const first = createFixture();
  const second = createFixture(first);
  const entered = deferred(), release = deferred();
  first.pauseWrites(async () => { entered.resolve(); await release.promise; });
  const old = first.store.writeCirclesHubSnapshot('alice', 'scope', { marker: 'old' });
  await entered.promise;
  await second.store.writeCirclesHubSnapshot('alice', 'scope', { marker: 'new' });
  release.resolve();
  await old;
  assert.equal((await second.store.readCirclesHubSnapshotState('alice', 'scope')).data.marker, 'old');
});
