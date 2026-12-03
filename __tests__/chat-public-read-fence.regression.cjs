const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

test('runtime call sites cannot submit legacy reads or enable the unfenced guarded endpoint', () => {
  const roots = ['app', 'components', 'lib', 'hooks', 'constants', 'supabase/functions'];
  const violations = [];
  const inspect = (file) => {
    const relative = file.replaceAll('\\', '/');
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true,
      /\.tsx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const unwrap = (node) => {
      while (node && (ts.isAsExpression(node) || ts.isParenthesizedExpression(node) || ts.isTypeAssertionExpression(node))) node = node.expression;
      return node;
    };
    const walk = (node) => {
      if (ts.isCallExpression(node)) {
        const expression = unwrap(node.expression);
        if (ts.isIdentifier(expression)) {
          const name = expression.text;
          const internalWrapper = relative === 'lib/chat/delivery-receipts.ts' && name === 'submitChatReceipts' &&
            node.arguments[3]?.getText(source) === 'read';
          if ((name === 'submitChatReceipts' || name === 'acknowledgeChatReceipts') && !internalWrapper &&
            node.arguments.length >= 4 && unwrap(node.arguments[3]).kind !== ts.SyntaxKind.FalseKeyword) {
            violations.push(`${relative}: legacy read argument`);
          }
          if (name === 'submitGuardedOfflineRead' && relative !== 'components/ChatRealtimeHydrator.tsx') {
            violations.push(`${relative}: unexpected guarded public read caller`);
          }
          if (name === 'createPublicReadReplay' && relative !== 'lib/chat/read-state/public-read-replay.ts') {
            violations.push(`${relative}: public read gate bypass`);
          }
        }
        if (ts.isPropertyAccessExpression(expression) && expression.name.text === 'rpc') {
          const first = unwrap(node.arguments[0]);
          if (first && ts.isStringLiteral(first) &&
            ['rpc_ack_chat_receipts', 'rpc_chat_recovered_ack_receipts'].includes(first.text) &&
            relative !== 'lib/chat/delivery-receipts.ts') violations.push(`${relative}: direct legacy receipt RPC`);
        }
      }
      ts.forEachChild(node, walk);
    };
    walk(source);
  };
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (/\.[jt]sx?$/.test(entry.name)) inspect(file);
    }
  };
  roots.forEach(visit);
  assert.deepEqual(violations, []);
  const worker = readFileSync('lib/chat/read-state/public-read-replay.ts', 'utf8');
  assert.match(worker, /configuredValue !== 'true'/);
  assert.match(worker, /publicEnvironment !== 'development' && publicEnvironment !== 'staging'/);
  assert.match(worker, /backend\.host === 'xsgzxadwuxuziubglvps\.supabase\.co'/);
  assert.match(worker, /export const CHAT_PUBLIC_READ_REPLAY_ENABLED = isChatPublicReadReplayEnabled\(\)/);
  assert.match(worker, /createPublicReadReplay\(deps, CHAT_PUBLIC_READ_REPLAY_ENABLED\)/);
});

test('public read activation is explicit and staging-only', async () => {
  const source = readFileSync('lib/chat/read-state/public-read-replay.ts', 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = { exports: {} };
  const load = new Function('require', 'module', 'exports', transpiled);
  load(() => { throw new Error('unexpected module'); }, module, module.exports);
  const { isChatPublicReadReplayEnabled } = module.exports;

  const staging = 'https://xsgzxadwuxuziubglvps.supabase.co';
  const production = 'https://jbyblhithbqwojhwlenv.supabase.co';
  assert.equal(isChatPublicReadReplayEnabled('development', 'true', staging), true);
  assert.equal(isChatPublicReadReplayEnabled('staging', 'true', staging), true);
  assert.equal(isChatPublicReadReplayEnabled('development', 'false', staging), false);
  assert.equal(isChatPublicReadReplayEnabled('preview', 'true', staging), false);
  assert.equal(isChatPublicReadReplayEnabled('production', 'true', staging), false);
  assert.equal(isChatPublicReadReplayEnabled('development', 'true', production), false);
  assert.equal(isChatPublicReadReplayEnabled('development', 'true', 'not-a-url'), false);
  assert.equal(isChatPublicReadReplayEnabled('production', undefined, staging), false);
});
