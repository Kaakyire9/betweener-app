const fs = require('node:fs');
const path = require('node:path');

const PROTECTED_BUCKETS = Object.freeze([
  'chat-media',
  'voice-messages',
  'chat-attachment-staging-v1-2',
  'view-once-moderation',
  'moderation-quarantine',
]);

const GUARDED_ROUTES = new Set([
  'chat-attachment-finalize',
  'chat-attachment-consume',
  'chat-attachment-retention',
  'mark_viewonce_viewed',
  'get_signed_viewonce_url',
  'moderation-evidence-retention',
  'content-moderation-evidence',
]);

const GUARDED_SHARED_ROUTES = new Set([
  'profile-media-guard-v1-2',
  'profile-media-remediation-v1-2',
]);

const GUARDED_SHARED_STORAGE = new Map([
  ['supabase/functions/_shared/profile-guard-handler.ts', [
    ['supabase/functions/profile-guard-update/index.ts', 'profile-guard-update'],
    ['supabase/functions/profile-onboarding-submit/index.ts', 'profile-onboarding-submit'],
    ['supabase/functions/profile-onboarding-submit-v2/index.ts', 'profile-onboarding-submit-v2'],
  ]],
]);

// These sources accept a bucket variable, but their reviewed domains are not
// Chat Storage. Any protected bucket literal added to one fails the audit.
const NON_CHAT_DYNAMIC_STORAGE = new Set([
  'supabase/functions/circle-media-moderation/index.ts',
  'supabase/functions/circle-media-lifecycle/index.ts',
  'supabase/functions/live-music-playback/index.ts',
  'supabase/functions/live-program-audio-publisher/index.ts',
  'supabase/functions/verification-evidence-retention/index.ts',
]);

const REVIEWED_SYNTHETIC_STORAGE_SCRIPTS = new Set([
  'scripts/lib/bmre-container-synthetic-read.cjs',
  'scripts/lib/bmre-container-synthetic-worker.cjs',
  'scripts/lib/bmre-signed-upload-collision.cjs',
  'scripts/lib/bmre-staging-collision-rehearsal.cjs',
  'scripts/lib/bmre-synthetic-capability-scope.cjs',
  'scripts/verify-bmre-staging-synthetic-read.cjs',
]);

const HELD_CHAT_STORAGE_WRITERS = new Set([
  'supabase/functions/delete-account/index.ts',
]);

const INFRASTRUCTURE = new Set([
  'supabase/functions/_shared/chat-maintenance-storage.ts',
]);

const normalize = (value) => value.split(path.sep).join('/');

function walkFiles(directory, accepts) {
  if (!fs.existsSync(directory)) return [];
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walkFiles(absolute, accepts));
    else if (entry.isFile() && accepts(entry.name)) files.push(absolute);
  }
  return files;
}

const walkTypescript = (directory) => walkFiles(directory, (name) => name.endsWith('.ts'));

function hasStorageAccess(source) {
  return /(?:\b[A-Za-z_$][\w$]*\.storage|\bstorage)\s*\.\s*from\s*\(/s.test(source);
}

function hasDynamicStorageBucket(source) {
  return /(?:\b[A-Za-z_$][\w$]*\.storage|\bstorage)\s*\.\s*from\s*\(\s*[A-Za-z_$]/s.test(source);
}

function protectedBucketsIn(source) {
  return PROTECTED_BUCKETS.filter((bucket) => source.includes(`'${bucket}'`) || source.includes(`"${bucket}"`));
}

function routeFor(relative) {
  const match = /^supabase\/functions\/([^/]+)\/index\.ts$/.exec(relative);
  return match?.[1] ?? null;
}

function guardedRouteErrors(route, source) {
  const errors = [];
  if (!source.includes("../_shared/chat-maintenance-storage.ts")) {
    errors.push(`${route}: missing chat-maintenance-storage import`);
  }
  if (!source.includes('createChatMaintenanceStorage')) {
    errors.push(`${route}: missing durable Storage wrapper`);
  }
  const escaped = route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!new RegExp(`createChatMaintenanceStorage\\([\\s\\S]{0,400}['\"]${escaped}['\"]\\s*,?\\s*\\)`).test(source)) {
    errors.push(`${route}: wrapper is not bound to its exact route name`);
  }
  return errors;
}

function guardedSharedErrors(repositoryRoot, relative, source, routes) {
  const errors = [];
  if (!source.includes("./chat-maintenance-storage.ts")
      || !source.includes('createChatMaintenanceStorage')) {
    errors.push(`${relative}: missing durable Storage wrapper`);
  }
  if (!source.includes('options.maintenanceRoute')) {
    errors.push(`${relative}: shared wrapper is not bound to its caller route`);
  }
  for (const [caller, route] of routes) {
    const callerPath = path.join(repositoryRoot, ...caller.split('/'));
    if (!fs.existsSync(callerPath)) {
      errors.push(`${relative}: missing guarded caller ${caller}`);
      continue;
    }
    const callerSource = fs.readFileSync(callerPath, 'utf8');
    const escaped = route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`handleProfileGuardRequest\\([\\s\\S]{0,300}maintenanceRoute:\\s*['"]${escaped}['"]`).test(callerSource)) {
      errors.push(`${caller}: shared Storage wrapper is not bound to ${route}`);
    }
  }
  return errors;
}

function heldWriterErrors(relative, source) {
  const errors = [];
  const excludedBlock = /CHAT_STORAGE_EXCLUDED_FROM_ACCOUNT_PREFIX_CLEANUP\s*=\s*new Set(?:<[^>]+>)?\s*\(\s*\[([\s\S]*?)\]\s*\)/.exec(source)?.[1] ?? '';
  for (const bucket of PROTECTED_BUCKETS.filter((value) => value !== 'moderation-quarantine')) {
    if (!excludedBlock.includes(`"${bucket}"`) && !excludedBlock.includes(`'${bucket}'`)) {
      errors.push(`${relative}: account cleanup no longer excludes ${bucket}`);
    }
  }
  if (!/ACCOUNT_ERASURE_OWNERSHIP_QUALIFIED\s*=\s*false/.test(source)) {
    errors.push(`${relative}: account-deletion hold is not statically visible`);
  }
  return errors;
}

function auditPrivilegedStorageWriters(repositoryRoot) {
  const functionsRoot = path.join(repositoryRoot, 'supabase', 'functions');
  const inventory = [];
  const errors = [];
  const dynamicSources = new Set();

  for (const absolute of walkTypescript(functionsRoot)) {
    const relative = normalize(path.relative(repositoryRoot, absolute));
    const source = fs.readFileSync(absolute, 'utf8');
    if (!hasStorageAccess(source)) continue;
    const route = routeFor(relative);
    const protectedBuckets = protectedBucketsIn(source);
    const dynamicBucket = hasDynamicStorageBucket(source);
    if (dynamicBucket) dynamicSources.add(relative);

    let classification = 'fixed-non-chat-storage';
    if (INFRASTRUCTURE.has(relative)) classification = 'maintenance-infrastructure';
    else if (route && GUARDED_ROUTES.has(route)) {
      classification = 'guarded-chat-storage';
      errors.push(...guardedRouteErrors(route, source));
    } else if (route && GUARDED_SHARED_ROUTES.has(route)) {
      classification = 'guarded-shared-storage';
      errors.push(...guardedRouteErrors(route, source));
    } else if (GUARDED_SHARED_STORAGE.has(relative)) {
      classification = 'guarded-shared-storage';
      const unexpected = protectedBuckets.filter((bucket) => bucket !== 'moderation-quarantine');
      if (unexpected.length) errors.push(`${relative}: shared writer references ${unexpected.join(', ')}`);
      errors.push(...guardedSharedErrors(
        repositoryRoot,
        relative,
        source,
        GUARDED_SHARED_STORAGE.get(relative),
      ));
    } else if (HELD_CHAT_STORAGE_WRITERS.has(relative)) {
      classification = 'held-chat-storage-writer';
      errors.push(...heldWriterErrors(relative, source));
    } else if (NON_CHAT_DYNAMIC_STORAGE.has(relative)) {
      classification = 'dynamic-non-chat-storage';
      if (protectedBuckets.length) errors.push(`${relative}: non-Chat dynamic writer references ${protectedBuckets.join(', ')}`);
    } else if (protectedBuckets.length) {
      errors.push(`${relative}: protected Storage access is not inventoried`);
    }

    inventory.push({ path: relative, route, classification, dynamicBucket, protectedBuckets });
  }

  const allowedDynamic = new Set([
    ...NON_CHAT_DYNAMIC_STORAGE,
    ...GUARDED_SHARED_STORAGE.keys(),
    ...HELD_CHAT_STORAGE_WRITERS,
    ...INFRASTRUCTURE,
    ...[...GUARDED_ROUTES].map((route) => `supabase/functions/${route}/index.ts`),
    ...[...GUARDED_SHARED_ROUTES].map((route) => `supabase/functions/${route}/index.ts`),
  ]);
  for (const relative of dynamicSources) {
    if (!allowedDynamic.has(relative)) errors.push(`${relative}: dynamic Storage bucket source is not explicitly classified`);
  }

  const routeClassifications = new Map(inventory
    .filter((item) => item.route)
    .map((item) => [item.route, item.classification]));
  for (const routes of GUARDED_SHARED_STORAGE.values()) {
    for (const [, route] of routes) routeClassifications.set(route, 'guarded-shared-storage');
  }

  const scheduledWorkers = [];
  const routeInventory = new Map(inventory
    .filter((item) => item.route)
    .map((item) => [item.route, item]));
  for (const directory of ['migrations', 'operations']) {
    const root = path.join(repositoryRoot, 'supabase', directory);
    for (const absolute of walkFiles(root, (name) => name.endsWith('.sql'))) {
      const source = fs.readFileSync(absolute, 'utf8');
      if (!/cron\.schedule\s*\(/i.test(source)) continue;
      const relative = normalize(path.relative(repositoryRoot, absolute));
      const routes = [...source.matchAll(/\/functions\/v1\/([a-z0-9][a-z0-9-]{0,62})/gi)]
        .map((match) => match[1]);
      for (const route of [...new Set(routes)]) {
        const classification = routeClassifications.get(route) ?? 'non-storage-route';
        scheduledWorkers.push({ path: relative, route, classification });
        const writer = routeInventory.get(route);
        if (writer?.protectedBuckets.length
            && !classification.startsWith('guarded-')) {
          errors.push(`${relative}: scheduled protected-bucket route ${route} is not guarded`);
        }
      }
      if (/(?:insert\s+into|update|delete\s+from)\s+storage\.objects/i.test(source)
          && protectedBucketsIn(source).length) {
        errors.push(`${relative}: scheduled SQL mutates protected Storage objects directly`);
      }
    }
  }

  const storageScripts = [];
  const scriptsRoot = path.join(repositoryRoot, 'scripts');
  const scriptExtensions = new Set(['.cjs', '.mjs', '.js', '.ts', '.ps1', '.sh']);
  for (const absolute of walkFiles(scriptsRoot, (name) => scriptExtensions.has(path.extname(name)))) {
    const source = fs.readFileSync(absolute, 'utf8');
    if (!/(?:\.storage\s*\.\s*from\s*\(|\/storage\/v1\/object)/s.test(source)) continue;
    const relative = normalize(path.relative(repositoryRoot, absolute));
    const protectedBuckets = protectedBucketsIn(source);
    const reviewedSynthetic = REVIEWED_SYNTHETIC_STORAGE_SCRIPTS.has(relative);
    storageScripts.push({ path: relative, classification: reviewedSynthetic ? 'synthetic-storage-drill' : 'unclassified', protectedBuckets });
    if (!reviewedSynthetic) errors.push(`${relative}: Storage API script is not explicitly classified`);
    if (protectedBuckets.length) errors.push(`${relative}: script accesses protected Storage bucket ${protectedBuckets.join(', ')}`);
  }
  return {
    protectedBuckets: [...PROTECTED_BUCKETS],
    inventory,
    scheduledWorkers,
    storageScripts,
    errors: [...new Set(errors)].sort(),
  };
}

module.exports = {
  PROTECTED_BUCKETS,
  auditPrivilegedStorageWriters,
};
