'use strict';
/* global Buffer, __dirname */

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { localSpecifiers } = require('./bmre-import-scope-audit.cjs');
const { auditPrivilegedStorageWriters } = require('./bmre-privileged-storage-writer-inventory.cjs');

const HELD_ROUTES = Object.freeze([
  'private-message-guard-send',
  'chat-attachment-finalize',
  'chat-attachment-consume',
]);

const CANDIDATE_ROUTES = Object.freeze([
  'private-message-guard-send',
  'chat-attachment-finalize',
  'chat-attachment-consume',
  'push-notifications',
  'chat-attachment-retention',
  'mark_viewonce_viewed',
  'get_signed_viewonce_url',
  'moderation-evidence-retention',
  'content-moderation-evidence',
  'profile-media-guard-v1-2',
  'profile-media-remediation-v1-2',
  'profile-guard-update',
  'profile-onboarding-submit',
  'profile-onboarding-submit-v2',
]);

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const normalize = (value) => value.split(path.sep).join('/');

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

function resolveLocalImport(rootDir, fromRelative, specifier) {
  assert.ok(specifier.startsWith('.'), `Not a local import: ${specifier}`);
  const functionRoot = path.resolve(rootDir, 'supabase/functions');
  const base = path.resolve(rootDir, path.dirname(fromRelative), specifier);
  assert.ok(base === functionRoot || base.startsWith(`${functionRoot}${path.sep}`),
    `Edge import escapes the functions root: ${fromRelative} -> ${specifier}`);
  const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.json`,
    path.join(base, 'index.ts'), path.join(base, 'index.tsx'), path.join(base, 'index.js')];
  const resolved = candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
  assert.ok(resolved, `Unresolved Edge import: ${fromRelative} -> ${specifier}`);
  return normalize(path.relative(rootDir, resolved));
}

function verifyJwtFor(config, route) {
  const escaped = route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const section = new RegExp(`\\[functions\\.${escaped}\\]([\\s\\S]*?)(?=\\n\\[|$)`).exec(config)?.[1] ?? '';
  const value = /^\s*verify_jwt\s*=\s*(true|false)\s*$/im.exec(section)?.[1];
  return value === undefined ? true : value === 'true';
}

function sourceGraph(rootDir, route, read) {
  const entry = `supabase/functions/${route}/index.ts`;
  const pending = [entry];
  const visited = new Set();
  const external = new Set();
  const files = [];
  while (pending.length) {
    const relative = pending.pop();
    if (visited.has(relative)) continue;
    visited.add(relative);
    const bytes = Buffer.from(read(relative), 'utf8');
    files.push({ path: relative, bytes: bytes.length, sha256: sha256(bytes) });
    for (const specifier of localSpecifiers(bytes.toString('utf8'), relative)) {
      if (specifier.startsWith('.')) pending.push(resolveLocalImport(rootDir, relative, specifier));
      else external.add(specifier);
    }
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { entry, files, externalImports: [...external].sort() };
}

function loadDisposableCutoverArtifacts({
  rootDir = path.resolve(__dirname, '../..'),
  read = (relative) => fs.readFileSync(path.join(rootDir, relative), 'utf8'),
} = {}) {
  const audit = auditPrivilegedStorageWriters(rootDir);
  assert.deepEqual(audit.errors, [], `Privileged Storage writer audit failed:\n${audit.errors.join('\n')}`);
  const configPath = 'supabase/config.toml';
  const config = read(configPath);
  const configSha256 = sha256(Buffer.from(config, 'utf8'));
  const routes = CANDIDATE_ROUTES.map((route) => {
    const graph = sourceGraph(rootDir, route, read);
    const descriptor = {
      route,
      verifyJwt: verifyJwtFor(config, route),
      config: { path: configPath, sha256: configSha256 },
      ...graph,
    };
    return {
      ...descriptor,
      sourceGraphSha256: sha256(Buffer.from(`${JSON.stringify(canonical(descriptor))}\n`)),
    };
  });
  const heldPath = 'supabase/operations/chat-maintenance-edge-hold/index.ts';
  const heldBytes = Buffer.from(read(heldPath), 'utf8');
  const held = {
    path: heldPath,
    bytes: heldBytes.length,
    sha256: sha256(heldBytes),
    routes: [...HELD_ROUTES],
    verifyJwt: true,
  };
  const candidateSetSha256 = sha256(Buffer.from(`${JSON.stringify(canonical(routes.map((item) => ({
    route: item.route,
    verifyJwt: item.verifyJwt,
    sourceGraphSha256: item.sourceGraphSha256,
  }))))}\n`));
  return { held, routes, candidateSetSha256 };
}

module.exports = {
  CANDIDATE_ROUTES,
  HELD_ROUTES,
  loadDisposableCutoverArtifacts,
  resolveLocalImport,
  verifyJwtFor,
};
