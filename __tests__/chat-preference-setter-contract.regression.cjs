const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');

test('the only literal client preference setter goes through the owner-scoped seam', () => {
  const roots = ['app', 'components', 'lib', 'hooks', 'constants', 'supabase/functions'];
  const matches = [];
  const legacyMatches = [];
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (/\.[jt]sx?$/.test(entry.name)) {
        const source = readFileSync(file, 'utf8');
        if (/rpc_set_chat_read_preference_if_revision/.test(source)) matches.push(file.replaceAll('\\', '/'));
        if (/rpc_set_chat_read_receipt_preference/.test(source)) legacyMatches.push(file.replaceAll('\\', '/'));
      }
    }
  };
  roots.forEach(visit);
  assert.deepEqual(matches, ['lib/chat/read-state/set-read-preference.ts']);
  assert.deepEqual(legacyMatches, [], 'new client code must not call the unconditional legacy setter');
});
