const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const ts = require('typescript');
const { getBase } = require('../scripts/prepare-bmre-receipt-observation.cjs');
const { EVENTS, FILES, makeObservationOverlay } = require('../scripts/lib/bmre-receipt-observation-overlay.cjs');

const { overlay } = getBase();

function diagnosticLogger(dev, origin, optIn) {
  const outputs = [];
  const exports = {};
  const compiled = ts.transpileModule(overlay[FILES.diagnostic], {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  });
  vm.runInNewContext(compiled.outputText, { exports, __DEV__: dev,
    process: { env: { EXPO_PUBLIC_SUPABASE_URL: origin, EXPO_PUBLIC_STAGING_RECEIPT_DIAGNOSTIC: optIn } },
    console: { log: (...args) => outputs.push(args) } });
  return { outputs, log: exports.logReceiptDiagnostic };
}

test('observation is limited to development staging and explicit opt-in', () => {
  const stage = 'https://xsgzxadwuxuziubglvps.supabase.co';
  for (const args of [[false, stage, 'true'], [true, stage, 'false'], [true, 'https://example.com', 'true']]) {
    const { outputs, log } = diagnosticLogger(...args);
    for (const event of EVENTS) log(event, 1);
    assert.equal(outputs.length, 0);
  }
  const { outputs, log } = diagnosticLogger(true, stage, 'true');
  for (const event of EVENTS) log(event, 1);
  assert.equal(outputs.length, 3);
});

test('diagnostic emits only fixed event names and bounded numeric counts', () => {
  const { outputs, log } = diagnosticLogger(true, 'https://xsgzxadwuxuziubglvps.supabase.co', 'true');
  log('not-allowed-private-id', 1);
  log('sender_readback_read', 'private-message-text');
  log('sender_projection_read_input', 1001);
  log('sender_text_gold_commit', 2);
  assert.deepEqual(outputs.map((entry) => JSON.parse(entry[1])), [
    { event: 'sender_readback_read' }, { event: 'sender_projection_read_input' },
    { event: 'sender_text_gold_commit', count: 2 },
  ]);
  assert.ok(!JSON.stringify(outputs).includes('private-'));
});

test('overlay requires exact unique source anchors', () => {
  assert.throws(() => makeObservationOverlay({ ...overlay, [FILES.sync]: '' }), /anchor/);
  assert.throws(() => makeObservationOverlay(overlay), /anchor/);
});

test('sender observations remain scoped to existing fetch, committed input, and same-row transition', () => {
  const sync = overlay[FILES.sync];
  const row = overlay[FILES.row];
  assert.match(sync, /row\.sender_id === owner/);
  assert.match(sync, /row\.message_type === 'text'/);
  assert.ok(sync.indexOf("logReceiptDiagnostic('sender_projection_read_input'") > sync.indexOf('const applied = await ChatRepository.applyMutationPage'));
  assert.match(row, /previous\.id === item\.id && previous\.status !== 'read'/);
  assert.match(row, /receiptIcon\?\.name === 'check-all'/);
  assert.match(row, /inlineReceiptIconColor === getReadReceiptColor\(isDark\)/);
  for (const name of Object.values(FILES)) {
    const diagnostics = ts.transpileModule(overlay[name], { reportDiagnostics: true,
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).diagnostics;
    assert.deepEqual(diagnostics?.filter((d) => d.category === ts.DiagnosticCategory.Error), []);
  }
});
