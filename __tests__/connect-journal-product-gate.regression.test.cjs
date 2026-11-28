const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function runProvider(productEnabled, journalEnabled) {
  const source = fs.readFileSync('features/connect/journal/ConnectionJournalProvider.tsx', 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  let services = 0, stores = 0;
  const owner = { subscribe: () => () => {}, snapshot: () => ({ userId: 'u', generation: 1 }) };
  const mocks = {
    react: { useSyncExternalStore: (_subscribe, snapshot) => snapshot(), useMemo: (fn) => fn(), useEffect: () => {} },
    'react/jsx-runtime': { jsx: () => null },
    '@/lib/auth-context': { useAuth: () => ({ user: { id: 'u' }, profile: { id: 'p' }, nativeSessionOwner: owner }) },
    '@/lib/supabase': { supabase: {} }, '../data/authenticated-connect-services': { invokePinnedConnectRpc: () => {} },
    '@/lib/realtime/user-chat-broadcast': { subscribeUserConnectJournal: () => {} },
    './journal-service': { createJournalService: () => { services++; return {}; } },
    './journal-store': { JournalStore: class { constructor() { stores++; } } },
    '@/config/app-identity': { APP_IDENTITY: { variant: 'staging' } },
    './journal-runtime': { journalReadRuntime: ({ enabled }) => enabled },
    './journal-context': { JournalContext: { Provider: () => null } }, './JournalPulse': { JournalMotionProvider: () => null },
  };
  const context = { exports: {}, require: (name) => { if (!(name in mocks)) throw new Error(`Unexpected dependency: ${name}`); return mocks[name]; },
    process: { env: { EXPO_PUBLIC_CONNECT_PRODUCT_ENABLED: productEnabled, EXPO_PUBLIC_CONNECT_JOURNAL_READS: journalEnabled } },
    __DEV__: true, queueMicrotask };
  vm.runInNewContext(js, context);
  context.exports.ConnectionJournalProvider({ children: null });
  return { services, stores };
}

test('disabled Connect does not construct journal service even if journal reads are enabled', () => {
  assert.deepEqual(runProvider('false', 'true'), { services: 0, stores: 0 });
  assert.deepEqual(runProvider('true', 'true'), { services: 1, stores: 1 });
  assert.deepEqual(runProvider('true', 'false'), { services: 0, stores: 0 });
});
