const test = require('node:test');
const assert = require('node:assert/strict');
const { createInputRecorder, digest, inspectBaseline, normalizeCatalog, parseExpected } =
  require('../scripts/lib/bmre-synthetic-dr2-provenance.cjs');

const id = `sha256:${'1'.repeat(64)}`;
test('normalizes pg_dump restrictions and verifies both baseline fingerprints', () => {
  const first = '\\restrict token1\nCREATE TABLE sample (id int);\n\\unrestrict token1\n';
  const second = first.replaceAll('token1', 'token2');
  assert.equal(normalizeCatalog(first), normalizeCatalog(second));
  const actual = inspectBaseline(first, 'roles', id, parseExpected([]));
  const expected = parseExpected([`--expected-catalog-sha256=${actual.catalog}`,
    `--expected-roles-sha256=${actual.roles}`, `--expected-image-sha256=${id.slice(7)}`]);
  assert.deepEqual(inspectBaseline(second, 'roles', id, expected), actual);
  assert.throws(() => inspectBaseline(second, 'changed', id, expected), /baseline changed/);
  assert.throws(() => inspectBaseline(second + 'x', 'roles', id, expected), /baseline changed/);
  assert.throws(() => inspectBaseline(second, 'roles', `sha256:${'2'.repeat(64)}`, expected), /baseline changed/);
});

test('rejects incomplete, malformed and duplicate pins and invalid image ids', () => {
  assert.throws(() => parseExpected([`--expected-catalog-sha256=${'a'.repeat(64)}`]), /required together/);
  assert.throws(() => parseExpected(['--expected-roles-sha256']), /Invalid/);
  assert.throws(() => parseExpected(['--expected-roles-sha256=x']), /Invalid/);
  assert.throws(() => parseExpected(['--expected-roles-sha256=x', '--expected-roles-sha256=y']), /Duplicate/);
  assert.throws(() => inspectBaseline('schema', 'roles', 'latest', parseExpected([])), /Invalid/);
});

test('fingerprints actual fixture input and fails closed when bytes change', () => {
  let value = 'first';
  const recorded = [];
  const read = createInputRecorder(() => value, (...entry) => recorded.push(entry));
  assert.equal(read('one.sql'), 'first');
  assert.equal(read('one.sql'), 'first');
  assert.deepEqual(recorded, [['one.sql', digest('first')]]);
  value = 'changed';
  assert.throws(() => read('one.sql'), /input changed/);
});
