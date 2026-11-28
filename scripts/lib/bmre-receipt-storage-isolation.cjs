// Source-only diagnostic experiment. This is not a release database migration.
// The caller must still establish that older app processes and requests are drained.
const SCHEMA_FILE = 'lib/chat/local/chat-schema.ts';
const ORIGINAL = "export const CHAT_DB_NAME = 'betweener_chat.db';";

function makeDiagnosticStorageIsolation(source) {
  const index = source.indexOf(ORIGINAL);
  if (index < 0 || source.indexOf(ORIGINAL, index + ORIGINAL.length) !== -1) {
    throw new Error('Diagnostic database anchor missing or duplicated');
  }
  const replacement = `// Diagnostic-only database; invalid configuration fails before opening any database.
const bmreRunId = process.env.EXPO_PUBLIC_BMRE_RECEIPT_RUN_ID;
const bmreIsolatedStorageEnabled = typeof __DEV__ !== 'undefined' && __DEV__ === true &&
  process.env.EXPO_PUBLIC_SUPABASE_URL?.trim().replace(/\\/$/, '') === 'https://xsgzxadwuxuziubglvps.supabase.co' &&
  process.env.EXPO_PUBLIC_STAGING_RECEIPT_DIAGNOSTIC === 'true' &&
  process.env.EXPO_PUBLIC_STAGING_RECEIPT_ONE_TEXT_ONLY === 'true' &&
  typeof bmreRunId === 'string' && /^[a-f0-9]{32}$/.test(bmreRunId);
if (!bmreIsolatedStorageEnabled) throw new Error('Diagnostic isolated storage configuration invalid');
export const CHAT_DB_NAME = 'betweener_bmre_receipt_' + bmreRunId + '.db';`;
  return source.slice(0, index) + replacement + source.slice(index + ORIGINAL.length);
}

module.exports = { SCHEMA_FILE, makeDiagnosticStorageIsolation };
