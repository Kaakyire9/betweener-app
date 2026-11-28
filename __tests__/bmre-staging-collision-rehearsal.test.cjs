'use strict';
require('../test/offline-network-guard.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { rehearseCollision } = require('../scripts/lib/bmre-staging-collision-rehearsal.cjs');
const original = Buffer.from('77u/U3ludGhldGljIHN0YWdpbmcgcmVzdG9yZSBvcmlnaW5hbCA5ZTdh', 'base64');
const payload = Buffer.from('Synthetic collision rehearsal; no user media.\n');
const controlName = `bmre-collision-control-${'a'.repeat(32)}.txt`;
const settings = { apiKey: 'fixture-api-key', token: 'fixture-token', controlName, random: () => Buffer.alloc(16, 7) };

function mock(mode = 'success') {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    assert.match(url, /^https:\/\/xsgzxadwuxuziubglvps\.supabase\.co\/storage\/v1\/object\//);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers.authorization, 'Bearer fixture-token');
    const target = new URL(url).pathname.endsWith('/bmre-test-occupied-9e7a.txt');
    if (options.method === 'GET') {
      if (mode === 'changed_before' && calls.length === 1) return new Response('changed');
      if (mode === 'changed_after' && calls.length === 5) return new Response('changed');
      return new Response(target ? original : payload);
    }
    assert.equal(options.headers['x-upsert'], 'false');
    assert.deepEqual(options.body, payload);
    if (!target) return new Response('{}', { status: mode === 'control_denied' ? 403 : 200 });
    if (mode === 'ambiguous') throw Error('fixture-token');
    if (mode === 'denied') return new Response('{"error":"Unauthorized"}', { status: 403 });
    return new Response('{"error":"Duplicate","message":"The resource already exists"}', { status: 400 });
  };
  return { calls, fetchImpl };
}

test('proves pre-read, successful new create, duplicate rejection, and matching post-read', async () => {
  const m = mock();
  const result = await rehearseCollision({ ...settings, fetchImpl: m.fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.stage, 'collision_rejected');
  assert.equal(result.afterMatches, true);
  assert.equal(result.control, controlName);
  assert.equal(m.calls.length, 5);
  assert.deepEqual(m.calls.map(x => x.options.method), ['GET', 'POST', 'GET', 'POST', 'GET']);
  const nonces = m.calls.filter(x => x.options.method === 'GET').map(x => new URL(x.url).searchParams.get('bmre_nonce'));
  assert.equal(new Set(nonces).size, 3);
  assert.ok(nonces.every(Boolean));
  assert.doesNotMatch(JSON.stringify(result), /fixture-token|fixture-api-key/);
});

test('rejects an absent or unsafe control name without making a request', async () => {
  for (const name of [undefined, 'elsewhere.txt', '../bmre-collision-control-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.txt']) {
    const m = mock();
    const result = await rehearseCollision({ ...settings, controlName: name, fetchImpl: m.fetchImpl });
    assert.equal(result.stage, 'invalid_input');
    assert.equal(m.calls.length, 0);
  }
});

test('enforces a deadline if the transport does not settle or honor abort', async () => {
  const result = await rehearseCollision({ ...settings, timeoutMs: 15, fetchImpl: () => new Promise(() => {}) });
  assert.equal(result.stage, 'before_read_failed');
});

test('stops before writes if original digest changed', async () => {
  const m = mock('changed_before');
  assert.equal((await rehearseCollision({ ...settings, fetchImpl: m.fetchImpl })).stage, 'before_mismatch');
  assert.equal(m.calls.length, 1);
});

test('a forbidden control upload cannot be mistaken for a meaningful collision', async () => {
  const m = mock('control_denied');
  assert.equal((await rehearseCollision({ ...settings, fetchImpl: m.fetchImpl })).stage, 'control_create_failed');
  assert.equal(m.calls.length, 2);
});

test('always reads original after an uncertain upload and does not retry or leak error', async () => {
  const m = mock('ambiguous');
  const result = await rehearseCollision({ ...settings, fetchImpl: m.fetchImpl });
  assert.equal(result.stage, 'collision_uncertain');
  assert.equal(result.afterMatches, true);
  assert.equal(m.calls.length, 5);
  assert.doesNotMatch(JSON.stringify(result), /fixture-token/);
});

test('a stalled collision is uncertain even when the following read matches', async () => {
  const m = mock();
  const fetchImpl = (url, options) => {
    if (options.method === 'POST' && new URL(url).pathname.endsWith('/bmre-test-occupied-9e7a.txt')) {
      m.calls.push({ url, options });
      return new Promise(() => {});
    }
    return m.fetchImpl(url, options);
  };
  const result = await rehearseCollision({ ...settings, timeoutMs: 20, fetchImpl });
  assert.equal(result.ok, false);
  assert.equal(result.stage, 'collision_uncertain');
  assert.equal(result.afterMatches, true);
  assert.equal(m.calls.length, 5);
});

test('does not interpret an authorization error or changed bytes as success', async () => {
  for (const [mode, stage] of [['denied', 'unexpected_collision_response'], ['changed_after', 'after_mismatch_or_unavailable']]) {
    const m = mock(mode);
    const result = await rehearseCollision({ ...settings, fetchImpl: m.fetchImpl });
    assert.equal(result.ok, false);
    assert.equal(result.stage, stage);
    assert.equal(m.calls.length, 5);
  }
});
