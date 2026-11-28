const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { captureOpaqueMedia } = require('../supabase/functions/_shared/opaque-media-capture.ts');

function fakeStore(options = {}) {
  let source = new Uint8Array([1, 2, 3, 4]);
  let nextId = 0;
  const objects = new Map();
  const calls = [];
  const dependencies = {
    async readSource(maxBytes) {
      calls.push(['source', maxBytes]);
      return source;
    },
    async sha256(bytes) {
      calls.push(['hash']);
      return createHash('sha256').update(bytes).digest('hex');
    },
    async reserve(input) {
      const id = String(++nextId);
      calls.push(['reserve', id, input]);
      if (options.changeSource) source.fill(9);
      if (options.failReservation) throw new Error('reservation_response_lost');
      return { id, bucket: 'private', path: `reserved/${id}` };
    },
    async writeReserved(reservation, bytes) {
      calls.push(['write', reservation.id]);
      if (objects.has(reservation.path)) throw new Error('already_exists');
      objects.set(reservation.path, Uint8Array.from(bytes));
      if (options.loseFirstWrite && reservation.id === '1') throw new Error('write_response_lost');
    },
    async readReserved(reservation, maxBytes) {
      calls.push(['read', reservation.id, maxBytes]);
      const bytes = Uint8Array.from(objects.get(reservation.path));
      if (options.tamperRead) bytes[0] ^= 1;
      return bytes;
    },
  };
  return { calls, dependencies, objects, setSource(value) { source = value; } };
}

test('reserves before a create-only write and verifies exact captured bytes and SHA-256', async () => {
  const store = fakeStore();
  const result = await captureOpaqueMedia({ maxBytes: 16, dependencies: store.dependencies });
  assert.deepEqual(store.calls.map((call) => call[0]), ['source', 'hash', 'reserve', 'write', 'read']);
  assert.equal(result.sha256, createHash('sha256').update(new Uint8Array([1, 2, 3, 4])).digest('hex'));
  assert.equal(result.byteSize, 4);
  assert.deepEqual(store.objects.get(result.reservation.path), new Uint8Array([1, 2, 3, 4]));
  assert.deepEqual(store.calls[2][2], { sha256: result.sha256, byteSize: 4 });
});

test('captures one detached snapshot when the source changes during reservation', async () => {
  const store = fakeStore({ changeSource: true });
  const result = await captureOpaqueMedia({ maxBytes: 16, dependencies: store.dependencies });
  assert.deepEqual(store.objects.get(result.reservation.path), new Uint8Array([1, 2, 3, 4]));
  assert.equal(result.sha256, createHash('sha256').update(new Uint8Array([1, 2, 3, 4])).digest('hex'));
});

test('an ambiguous write fails closed and a later attempt uses a new reserved destination', async () => {
  const store = fakeStore({ loseFirstWrite: true });
  await assert.rejects(captureOpaqueMedia({ maxBytes: 16, dependencies: store.dependencies }), /write_response_lost/);
  assert.deepEqual(store.calls.map((call) => call[0]), ['source', 'hash', 'reserve', 'write']);
  assert.ok(store.objects.has('reserved/1'));
  const second = await captureOpaqueMedia({ maxBytes: 16, dependencies: store.dependencies });
  assert.equal(second.reservation.path, 'reserved/2');
  assert.ok(store.objects.has('reserved/1'));
  assert.ok(store.objects.has('reserved/2'));
});

test('reservation failure never writes, reads a destination, or returns success', async () => {
  const store = fakeStore({ failReservation: true });
  await assert.rejects(captureOpaqueMedia({ maxBytes: 16, dependencies: store.dependencies }), /reservation_response_lost/);
  assert.deepEqual(store.calls.map((call) => call[0]), ['source', 'hash', 'reserve']);
  assert.equal(store.objects.size, 0);
});

test('a changed destination fails verification without deleting the object', async () => {
  const store = fakeStore({ tamperRead: true });
  await assert.rejects(captureOpaqueMedia({ maxBytes: 16, dependencies: store.dependencies }), /opaque_capture_verification_failed/);
  assert.ok(store.objects.has('reserved/1'));
});

test('colliding reservation cannot overwrite a previous destination', async () => {
  const store = fakeStore();
  const first = await captureOpaqueMedia({ maxBytes: 16, dependencies: store.dependencies });
  store.setSource(new Uint8Array([7, 7, 7, 7]));
  store.dependencies.reserve = async () => first.reservation;
  await assert.rejects(captureOpaqueMedia({ maxBytes: 16, dependencies: store.dependencies }), /already_exists/);
  assert.deepEqual(store.objects.get(first.reservation.path), new Uint8Array([1, 2, 3, 4]));
});

test('malformed reservation stops before writing', async () => {
  const store = fakeStore();
  store.dependencies.reserve = async () => ({ id: '', bucket: 'private', path: 'reserved/1' });
  await assert.rejects(captureOpaqueMedia({ maxBytes: 16, dependencies: store.dependencies }), /opaque_capture_invalid_reservation/);
  assert.deepEqual(store.calls.map((call) => call[0]), ['source', 'hash']);
  assert.equal(store.objects.size, 0);
});

test('rejects invalid limits, empty or oversized source, and malformed hashes before reservation', async () => {
  for (const maxBytes of [0, -1, 1.5, 15 * 1024 * 1024 + 1, Infinity]) {
    const store = fakeStore();
    await assert.rejects(captureOpaqueMedia({ maxBytes, dependencies: store.dependencies }), /opaque_capture_invalid_limit/);
    assert.deepEqual(store.calls, []);
  }
  for (const value of [new Uint8Array(), new Uint8Array(17)]) {
    const store = fakeStore();
    store.setSource(value);
    await assert.rejects(captureOpaqueMedia({ maxBytes: 16, dependencies: store.dependencies }), /opaque_capture_invalid_source/);
    assert.deepEqual(store.calls.map((call) => call[0]), ['source']);
  }
  const store = fakeStore();
  store.dependencies.sha256 = async () => 'malformed';
  await assert.rejects(captureOpaqueMedia({ maxBytes: 16, dependencies: store.dependencies }), /opaque_capture_invalid_hash/);
  assert.deepEqual(store.calls.map((call) => call[0]), ['source']);
});
