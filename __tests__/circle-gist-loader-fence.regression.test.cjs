const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { compileFunction } = require('node:vm');
const ts = require('typescript');

// Execute the actual callback; this does not mount the Explore screen.
function makeLoader({ result, revision }) {
  const file = readFileSync('app/(tabs)/explore.tsx', 'utf8');
  const tree = ts.createSourceFile('explore.tsx', file, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let declaration;
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'loadGlobalGists') declaration = node;
    ts.forEachChild(node, visit);
  };
  visit(tree);
  assert.ok(declaration?.initializer, 'Explore gist loader not found');
  const source = `const loadGlobalGists = ${declaration.initializer.getText(tree)}; return loadGlobalGists;`;
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const published = [];
  const loader = compileFunction(js, [
    'useCallback', 'user', 'getLiveGistRevision', 'loadRelationshipGistCatalog', 'db', 'publishGists', 'logger',
  ])((fn) => fn, { id: 'synthetic-owner' }, () => revision.value,
    async () => result, {}, (items, source) => published.push({ items, source }), { warn() {} });
  return { loader, published };
}

test('online network failure cannot replace a prior live result with cached gists', async () => {
  const fixture = makeLoader({ result: { source: 'cache', items: [{ id: 'old' }], networkError: Error('offline') }, revision: { value: 1 } });
  assert.equal(await fixture.loader(true, () => true), null);
  assert.deepEqual(fixture.published, []);
});

test('an empty live result publishes and a retired callback does not', async () => {
  const fixture = makeLoader({ result: { source: 'network', items: [], networkError: null }, revision: { value: 0 } });
  assert.deepEqual(await fixture.loader(true, () => true), []);
  assert.deepEqual(fixture.published, [{ items: [], source: 'network' }]);
  assert.equal(await fixture.loader(true, () => false), null);
  assert.equal(fixture.published.length, 1);
});
