/* global __dirname */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { loadPriorOverlay } = require('../scripts/lib/bmre-prior-overlay.cjs');
const digest = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

test('review fixture pins a portable historical selection, not a release approval', () => {
  const file = path.join(__dirname, '..', 'scripts', 'fixtures', 'bmre-prior-overlay-20261125.json');
  const prior = loadPriorOverlay(file, '564d9364dc74b7811cdd6eb26dc315fe86c97f4c72ce0101cb48f453f3db4750');
  assert.equal(prior.baseline, 'efc49b4d058de10e49955975fb8dfa9b871858a3');
  assert.equal(prior.overlay.length, 305);
  assert.equal(prior.sourceManifestSha256, '0c56a929e5647af2cb10480970f21635a2f4b0d1347550bbd22be79abdfee628');
  assert.match(prior.warning, /not candidate approval/);
});

test('rejects drift, duplicate paths and restricted historical selections', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bmre-prior-overlay-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'prior.json');
  const prior = { schema: 'bmre-prior-overlay-review-v1', baseline: 'a'.repeat(40), sourceManifestSha256: 'b'.repeat(64),
    overlay: [{ path: 'app/index.js', sha256: 'c'.repeat(64) }] };
  const write = () => { const value = JSON.stringify(prior); fs.writeFileSync(file, value); return digest(value); };
  const first = write();
  assert.equal(loadPriorOverlay(file, first).overlay.length, 1);
  prior.overlay.push({ path: 'app/INDEX.js' });
  const duplicate = write();
  assert.throws(() => loadPriorOverlay(file, first), /pinned digest/);
  assert.throws(() => loadPriorOverlay(file, duplicate), /Invalid prior overlay/);
  prior.overlay = [{ path: '.env.local' }];
  assert.throws(() => loadPriorOverlay(file, write()), /Invalid prior overlay/);
});
