'use strict';
require('../test/offline-network-guard.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { rehearseSignedUpload } = require('../scripts/lib/bmre-signed-upload-collision.cjs');
const original = Buffer.from('77u/U3ludGhldGljIHN0YWdpbmcgcmVzdG9yZSBvcmlnaW5hbCA5ZTdh', 'base64');
const payload = Buffer.from('Synthetic signed-upload collision rehearsal.\n');
const settings = { apiKey: 'public-fixture', issuerToken: 'secret-fixture', random: () => Buffer.alloc(16, 8) };

function fake(mode = 'success') {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      const path = new URL(url).pathname;
      const target = path.endsWith('bmre-test-occupied-9e7a.txt');
      assert.equal(new URL(url).origin, 'https://xsgzxadwuxuziubglvps.supabase.co');
      assert.equal(options.redirect, 'manual');
      if (options.method === 'GET') {
        if (mode === 'bad_before' && calls.length === 1) return new Response('different');
        if (mode === 'bad_after' && calls.length === 7) return new Response('different');
        return new Response(target ? original : payload);
      }
      if (options.method === 'POST') {
        assert.equal(options.headers['x-upsert'], 'false');
        assert.equal(options.headers.authorization, 'Bearer secret-fixture');
        if (mode === 'bad_sign_url') return new Response(JSON.stringify({ url: '/object/upload/sign/elsewhere/target?token=stolen' }));
        if (mode === 'target_sign_denied' && target) return new Response('{}', { status: 403 });
        return new Response(JSON.stringify({ url: `${path.replace('/storage/v1', '')}?token=signed-fixture` }));
      }
      assert.equal(options.method, 'PUT');
      assert.equal(options.headers.authorization, undefined);
      assert.equal(options.headers['x-upsert'], 'false');
      assert.deepEqual(options.body, payload);
      if (target && mode === 'uncertain') throw Error('signed-fixture secret-fixture');
      if (target && mode === 'denied') return new Response('{"error":"Unauthorized"}', { status: 403 });
      return target ? new Response('{"error":"Duplicate"}', { status: 400 }) : new Response('{}');
    },
  };
}

test('signed PUT checks control, duplicate, and original bytes with no secret output', async () => {
  const m = fake();
  const result = await rehearseSignedUpload({ ...settings, fetchImpl: m.fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.stage, 'collision_rejected');
  assert.deepEqual(m.calls.map(c => c.options.method), ['GET', 'POST', 'PUT', 'GET', 'POST', 'PUT', 'GET']);
  assert.ok(m.calls.filter(c => c.options.method === 'POST').every(c => c.options.headers['x-upsert'] === 'false'));
  assert.doesNotMatch(JSON.stringify(result), /fixture|https:|token/i);
  assert.equal(new Set(m.calls.filter(c => c.options.method === 'GET').map(c => new URL(c.url).searchParams.get('bmre_nonce'))).size, 3);
});

test('refuses untrusted signer target and does not send upload', async () => {
  const m = fake('bad_sign_url');
  assert.equal((await rehearseSignedUpload({ ...settings, fetchImpl: m.fetchImpl })).stage, 'control_sign_failed');
  assert.equal(m.calls.length, 2);
});

test('denied target signing is not reported as a collision and original is re-read', async () => {
  const m = fake('target_sign_denied');
  const result = await rehearseSignedUpload({ ...settings, fetchImpl: m.fetchImpl });
  assert.equal(result.stage, 'target_sign_unavailable');
  assert.equal(result.afterMatches, true);
  assert.equal(m.calls.length, 6);
});

test('does not retry uncertain writes and rechecks original without leaking errors', async () => {
  const m = fake('uncertain');
  const result = await rehearseSignedUpload({ ...settings, fetchImpl: m.fetchImpl });
  assert.equal(result.stage, 'collision_uncertain');
  assert.equal(result.afterMatches, true);
  assert.equal(m.calls.length, 7);
  assert.doesNotMatch(JSON.stringify(result), /secret-fixture|signed-fixture/);
});

test('denial and post-read mismatch are not a passing collision', async () => {
  for (const [mode, stage] of [['denied', 'unexpected_collision_response'], ['bad_after', 'after_mismatch_or_unavailable']]) {
    const m = fake(mode);
    const result = await rehearseSignedUpload({ ...settings, fetchImpl: m.fetchImpl });
    assert.equal(result.ok, false);
    assert.equal(result.stage, stage);
  }
});

test('stops before signing when original digest changed', async () => {
  const m = fake('bad_before');
  assert.equal((await rehearseSignedUpload({ ...settings, fetchImpl: m.fetchImpl })).stage, 'before_mismatch');
  assert.equal(m.calls.length, 1);
});

test('bounds a transport which does not honor abort', async () => {
  const result = await rehearseSignedUpload({ ...settings, timeoutMs: 10, fetchImpl: () => new Promise(() => {}) });
  assert.equal(result.stage, 'before_read_failed');
});

test('a stalled target PUT remains uncertain after the original readback', async () => {
  const m = fake();
  const fetchImpl = (url, options) => {
    if (options.method === 'PUT' && new URL(url).pathname.endsWith('bmre-test-occupied-9e7a.txt')) {
      m.calls.push({ url, options });
      return new Promise(() => {});
    }
    return m.fetchImpl(url, options);
  };
  const result = await rehearseSignedUpload({ ...settings, timeoutMs: 20, fetchImpl });
  assert.equal(result.stage, 'collision_uncertain');
  assert.equal(result.afterMatches, true);
  assert.equal(m.calls.length, 7);
});
