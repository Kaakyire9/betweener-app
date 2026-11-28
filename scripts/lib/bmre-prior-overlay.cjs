const crypto = require('node:crypto');
const fs = require('node:fs');
const { restricted } = require('../prepare-bmre-scoped-candidate.cjs');

// This fixture is a historical selection hint, never an approval to release.
function loadPriorOverlay(file, expectedSha256) {
  const bytes = fs.readFileSync(file);
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== expectedSha256) throw new Error('Prior overlay fixture does not match its pinned digest');
  const prior = JSON.parse(bytes.toString('utf8'));
  if (prior.schema !== 'bmre-prior-overlay-review-v1' || !/^[a-f0-9]{40}$/.test(prior.baseline || '') ||
      !/^[a-f0-9]{64}$/.test(prior.sourceManifestSha256 || '') || !Array.isArray(prior.overlay) || !prior.overlay.length) {
    throw new Error('Invalid prior overlay fixture');
  }
  const seen = new Set();
  for (const item of prior.overlay) {
    if (!item || restricted(item.path) || seen.has(item.path.toLowerCase()) ||
        (item.sha256 !== undefined && !/^[a-f0-9]{64}$/.test(item.sha256))) throw new Error('Invalid prior overlay entry');
    seen.add(item.path.toLowerCase());
  }
  return prior;
}

module.exports = { loadPriorOverlay };
