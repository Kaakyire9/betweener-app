const test = require('node:test');
const assert = require('node:assert/strict');
const { chooseCircleSuccessor, resolveCirclePriority } = require('../scripts/lib/circle-succession-order-model.cjs');

test('host and admin both have product priority over ordinary members', () => {
  assert.deepEqual(resolveCirclePriority('host', []), { status: 'modeled', priority: true });
  assert.deepEqual(resolveCirclePriority('admin', ['host']), { status: 'modeled', priority: true });
  assert.deepEqual(resolveCirclePriority('member', []), { status: 'modeled', priority: false });
  const candidates = [
    { id: 'older-member', role: 'member', joined: 1n },
    { id: 'host', role: 'host', joined: 3n },
    { id: 'admin', role: 'admin', joined: 2n },
  ].map(({ id, role, joined }) => ({
    id, eligible: true, admin: resolveCirclePriority(role, []).priority, recordedJoinAt: joined,
  }));
  assert.deepEqual(chooseCircleSuccessor(candidates), { action: 'transfer', successorId: 'admin' });
});

test('conflicting role tables are explicitly ambiguous rather than selecting an owner', () => {
  assert.deepEqual(resolveCirclePriority('member', ['admin']), { status: 'ambiguous' });
  assert.deepEqual(resolveCirclePriority('host', ['moderator']), { status: 'ambiguous' });
  assert.throws(() => resolveCirclePriority('invalid', []));
  assert.throws(() => resolveCirclePriority('host', ['invalid']));
});

test('the eligible admin with earliest recorded join precedes older ordinary members', () => {
  assert.deepEqual(chooseCircleSuccessor([
    { id: 'member', eligible: true, admin: false, recordedJoinAt: 1n },
    { id: 'admin-new', eligible: true, admin: true, recordedJoinAt: 3n },
    { id: 'admin-old', eligible: true, admin: true, recordedJoinAt: 2n },
    { id: 'admin-ineligible', eligible: false, admin: true, recordedJoinAt: 0n },
  ]), { action: 'transfer', successorId: 'admin-old' });
});

test('earliest recorded join wins without an eligible admin', () => {
  assert.deepEqual(chooseCircleSuccessor([
    { id: 'new', eligible: true, admin: false, recordedJoinAt: 3n },
    { id: 'old', eligible: true, admin: false, recordedJoinAt: 2n },
    { id: 'admin', eligible: false, admin: true, recordedJoinAt: 1n },
  ]), { action: 'transfer', successorId: 'old' });
});

test('archive when no eligible member remains', () => {
  assert.deepEqual(chooseCircleSuccessor([]), { action: 'archive' });
  assert.deepEqual(chooseCircleSuccessor([
    { id: 'former', eligible: false, admin: true },
  ]), { action: 'archive' });
});

test('ties have a stable deterministic identity order', () => {
  const one = { id: 'a', eligible: true, admin: true, recordedJoinAt: 5n };
  const two = { id: 'b', eligible: true, admin: true, recordedJoinAt: 5n };
  assert.deepEqual(chooseCircleSuccessor([one, two]), chooseCircleSuccessor([two, one]));
  assert.equal(chooseCircleSuccessor([one, two]).successorId, 'a');
});

test('recorded join ordering preserves sub-millisecond precision', () => {
  assert.equal(chooseCircleSuccessor([
    { id: 'a', eligible: true, admin: false, recordedJoinAt: 1_000_001n },
    { id: 'b', eligible: true, admin: false, recordedJoinAt: 1_000_000n },
  ]).successorId, 'b');
});

test('unknown recorded join date, duplicate identities and ambiguous flags fail closed', () => {
  const candidate = { id: 'a', eligible: true, admin: true, recordedJoinAt: 2n };
  assert.throws(() => chooseCircleSuccessor([{ ...candidate, recordedJoinAt: NaN }]));
  assert.throws(() => chooseCircleSuccessor([{ ...candidate, recordedJoinAt: undefined }]));
  assert.throws(() => chooseCircleSuccessor([candidate, candidate]));
  assert.throws(() => chooseCircleSuccessor([{ ...candidate, eligible: undefined }]));
  assert.throws(() => chooseCircleSuccessor([{ ...candidate, admin: undefined }]));
});
