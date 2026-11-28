// Metadata-only assertions for a disposable, schema-only DR2 fixture. The
// allowlist is exact: unknown populated tables are never treated as safe.
const EXPECTED = Object.freeze({
  'auth.users': 28, 'public.chat_conversation_summaries': 2, 'public.match_celebration_events': 6,
  'public.matches': 5, 'public.messages': 1, 'public.notification_prefs': 28,
  'public.profile_visibility_entitlements': 28, 'public.profiles': 28,
  'public.spatial_ref_sys': 8500, 'public.vibes_v4_metric_refresh_queue': 10,
  'public.vibes_v5_taste_refresh_queue': 10,
});

function evaluateInventory(inventory) {
  if (!inventory || !Array.isArray(inventory.tables) || inventory.authCredentialRows !== 0
    || inventory.unexpectedAuthIds !== 0 || inventory.networkDisabled !== true) {
    throw new Error('Synthetic fixture identity, credentials or network checks failed');
  }
  const seen = new Set();
  for (const entry of inventory.tables) {
    if (!entry || typeof entry.table !== 'string' || !Number.isSafeInteger(entry.count) || entry.count <= 0
      || seen.has(entry.table) || EXPECTED[entry.table] !== entry.count) {
      throw new Error('Unexpected populated table in synthetic fixture');
    }
    seen.add(entry.table);
  }
  if (seen.size !== Object.keys(EXPECTED).length) throw new Error('Synthetic fixture is incomplete');
  return true;
}

module.exports = { evaluateInventory, EXPECTED };
