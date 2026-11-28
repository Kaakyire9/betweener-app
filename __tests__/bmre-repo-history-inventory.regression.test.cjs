const test = require('node:test');
const assert = require('node:assert/strict');
const { EXPECTED, verifyHistoryInventory } = require('../scripts/lib/bmre-repo-history-inventory.cjs');

function valid() {
  return { tables: Object.entries(EXPECTED).map(([table, count]) => ({ table, count })),
    socketOnly: true, cronDisabled: true, syntheticUsersOnly: true, nullPushSecret: true };
}

test('accepts exactly the recorded synthetic history inventory', () => {
  assert.equal(verifyHistoryInventory(valid()), true);
});

test('rejects unexpected, missing and duplicated populated tables', () => {
  for (const alter of [
    (v) => v.tables.push({ table: 'public.unexpected', count: 1 }),
    (v) => v.tables.pop(),
    (v) => v.tables.push(v.tables[0]),
    (v) => { v.tables[0].count += 1; },
  ]) {
    const value = valid(); alter(value);
    assert.throws(() => verifyHistoryInventory(value));
  }
});

test('requires all independent isolation and identity checks', () => {
  for (const key of ['socketOnly', 'cronDisabled', 'syntheticUsersOnly', 'nullPushSecret']) {
    const value = valid(); value[key] = false;
    assert.throws(() => verifyHistoryInventory(value));
  }
});
