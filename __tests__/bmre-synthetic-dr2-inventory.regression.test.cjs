const assert = require('node:assert/strict');
const { test } = require('node:test');
const { evaluateInventory, EXPECTED } = require('../scripts/lib/bmre-synthetic-dr2-inventory.cjs');

const valid = () => ({ tables: Object.entries(EXPECTED).map(([table, count]) => ({ table, count })),
  authCredentialRows: 0, unexpectedAuthIds: 0, networkDisabled: true });
test('accepts a complete, bounded synthetic fixture inventory', () => assert.equal(evaluateInventory(valid()), true));
test('rejects unknown or duplicate populated tables', () => {
  for (const extra of [{ table: 'public.message_attachment_secrets', count: 1 }, { table: 'auth.users', count: 1 }]) {
    const item = valid(); item.tables.push(extra); assert.throws(() => evaluateInventory(item), /Unexpected populated table/);
  }
});
test('rejects credentials, unknown identities, network access and missing seed rows', () => {
  for (const value of [{ authCredentialRows: 1 }, { unexpectedAuthIds: 1 }, { networkDisabled: false }, { tables: [] }]) {
    assert.throws(() => evaluateInventory({ ...valid(), ...value }));
  }
});
