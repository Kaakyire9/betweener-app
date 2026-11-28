/* global __dirname */
// Read-only review aid. Static imports cannot prove a complete runtime dependency graph.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { auditImports } = require('./lib/bmre-import-scope-audit.cjs');

const root = path.resolve(__dirname, '..');
const planPath = process.argv[2];
if (!planPath) throw new Error('Provide the path of a draft plan');
const plan = JSON.parse(fs.readFileSync(path.resolve(root, planPath), 'utf8'));
if (plan.schema !== 'bmre-scoped-overlay-v1' || plan.reviewStatus !== 'draft-unreviewed') throw new Error('Expected an unreviewed draft');
const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
if (head !== plan.baseHead) throw new Error('Draft baseline no longer matches HEAD');
const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\0').filter(Boolean));
const sources = plan.overlay.filter((entry) => entry.status !== ' D' &&
  /^(?:app|components|lib|features|supabase\/functions|__tests__|scripts)\//.test(entry.path) && /\.[cm]?[jt]sx?$/.test(entry.path));
const crypto = require('node:crypto');
const contents = new Map();
const selected = new Map(plan.overlay.map((entry) => [entry.path, entry]));
function readSource(name) {
  if (contents.has(name)) return contents.get(name);
  const entry = selected.get(name);
  if (!entry) {
    if (!tracked.has(name)) throw new Error(`Untracked helper absent from draft: ${name}`);
    const data = execFileSync('git', ['show', `${head}:${name}`], { cwd: root, maxBuffer: 32 * 1024 * 1024 });
    const value = data.toString('utf8');
    contents.set(name, value);
    return value;
  }
  if (entry.status === ' D') throw new Error(`Deleted draft source: ${name}`);
  const file = path.resolve(root, name);
  if (!file.startsWith(root + path.sep) || fs.lstatSync(file).isSymbolicLink() ||
      !fs.realpathSync(file).toLowerCase().startsWith((root + path.sep).toLowerCase())) throw new Error('Invalid draft source path');
  const data = fs.readFileSync(file);
  if (crypto.createHash('sha256').update(data).digest('hex') !== entry.sha256) throw new Error(`Draft source changed: ${entry.path}`);
  const value = data.toString('utf8');
  contents.set(name, value);
  return value;
}
for (const entry of sources) readSource(entry.path);
const scanned = [];
const results = auditImports({ selectedSources: sources.map((entry) => entry.path), selected: plan.overlay,
  excluded: plan.excluded, tracked, read: readSource, onScanned: (file) => scanned.push(file),
  follow: (_from, target) => /^(?:__tests__|scripts)\//.test(target) && /\.[cm]?[jt]sx?$/.test(target),
});
console.log(JSON.stringify({ baseline: head, selectedSourcesScanned: sources.length, helperSourcesScanned: scanned.length - sources.length,
  flaggedImports: results.length,
  warning: 'Review aid only. Literal imports include selected tests and scripts and reachable test/script helpers, not computed paths, all baseline dependencies, native, SQL or runtime configuration; resolution may differ from Metro, Node or Deno.', results }, null, 2));
