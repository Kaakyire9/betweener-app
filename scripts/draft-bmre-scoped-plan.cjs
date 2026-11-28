/* global __dirname */
// Review inventory only: prior scope and name heuristics are not an approval.
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { classifyDraftPath } = require('./lib/bmre-draft-scope.cjs');
const { loadPriorOverlay } = require('./lib/bmre-prior-overlay.cjs');

const root = path.resolve(__dirname, '..');
const previous = path.join(root, 'scripts', 'fixtures', 'bmre-prior-overlay-20261125.json');
const expectedPriorFixture = '564d9364dc74b7811cdd6eb26dc315fe86c97f4c72ce0101cb48f453f3db4750';
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const old = loadPriorOverlay(previous, expectedPriorFixture);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
if (old.baseline !== head) throw new Error('Retained candidate and working tree have different baselines');
const oldOverlay = new Map(old.overlay.map((item) => [item.path, item]));
const previousIncluded = new Set(oldOverlay.keys());
const raw = execFileSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], {
  cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
});
const entries = raw.split('\0').filter(Boolean).map((line) => ({ status: line.slice(0, 2), path: line.slice(3) }));
if (entries.some((entry) => ![' M', ' D', '??'].includes(entry.status))) throw new Error('Resolve staged, renamed or conflicted entries first');

const overlay = [], excluded = [];
for (const entry of entries) {
  const prior = oldOverlay.get(entry.path);
  const classification = classifyDraftPath(entry.path, !!prior);
  if (!classification.include) {
    excluded.push({ ...entry, reason: classification.reason });
    continue;
  }
  const file = path.join(root, ...entry.path.split('/'));
  let digest = null;
  if (entry.status !== ' D') {
    if (!fs.lstatSync(file).isFile() || fs.lstatSync(file).isSymbolicLink()) throw new Error('Selected draft path is not a regular file');
    digest = sha(fs.readFileSync(file));
  }
  overlay.push({ ...entry, sha256: digest, draftReason: classification.reason,
    changedSincePriorCandidate: prior ? prior.sha256 !== digest : null });
}
const draft = {
  schema: 'bmre-scoped-overlay-v1', reviewStatus: 'draft-unreviewed', baseHead: head,
  capturedUtc: new Date().toISOString(), previousCandidateManifestSha256: old.sourceManifestSha256,
  priorOverlayFixtureSha256: expectedPriorFixture,
  warning: 'Draft selection only. The prior candidate used a denylist, heuristics may miss dependencies, and file hashes will expire as work continues.',
  overlay, excluded,
  previouslyIncludedNoLongerDirty: [...previousIncluded].filter((name) => !entries.some((entry) => entry.path === name)),
};
const tmp = path.join(root, '.tmp');
if (fs.lstatSync(tmp).isSymbolicLink() || fs.realpathSync(tmp).toLowerCase() !== tmp.toLowerCase()) throw new Error('Invalid temporary directory');
const output = path.join(tmp, `bmre-overlay-review-draft-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.json`);
fs.writeFileSync(output, JSON.stringify(draft, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ output, reviewStatus: draft.reviewStatus, selected: overlay.length, excluded: excluded.length,
  changedSincePriorCandidate: overlay.filter((item) => item.changedSincePriorCandidate).length,
  previouslyIncludedNoLongerDirty: draft.previouslyIncludedNoLongerDirty.length }, null, 2));
