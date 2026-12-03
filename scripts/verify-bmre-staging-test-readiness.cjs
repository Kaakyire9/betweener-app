'use strict';
/* global __dirname */

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { loadAndVerify: verifyStagingManifest } = require('./verify-bmre-staging-apply-manifest.cjs');

const FILES = Object.freeze({
  publicRead: 'lib/chat/read-state/public-read-replay.ts',
  privateUnread: 'lib/chat/sync/chat-private-unread-list-gate.ts',
  mediaReservation: 'lib/chat/local/chat-media-reservation.ts',
  maintenance: 'lib/chat/chat-maintenance.ts',
  retention: 'supabase/functions/chat-attachment-retention/index.ts',
  eas: 'eas.json',
});

function verifyHardOffGates(read) {
  const publicRead = read(FILES.publicRead);
  const privateUnread = read(FILES.privateUnread);
  const mediaReservation = read(FILES.mediaReservation);
  const maintenance = read(FILES.maintenance);
  const retention = read(FILES.retention);
  const eas = JSON.parse(read(FILES.eas));
  const profile = eas.build?.development120;

  assert.match(publicRead, /configuredValue !== 'true'/,
    'Public-read replay must remain bound to explicit configuration');
  assert.match(publicRead, /publicEnvironment !== 'development' && publicEnvironment !== 'staging'/,
    'Public-read replay must remain confined to non-production staging runtimes');
  assert.match(publicRead, /backend\.host === 'xsgzxadwuxuziubglvps\.supabase\.co'/,
    'Public-read replay must remain bound to the exact staging backend');
  assert.match(privateUnread,
    /export function isVersionedPrivateUnreadListEnabled\(\): boolean \{\s*return false;\s*\}/,
    'Versioned private-unread list must remain hard-off for staging qualification');
  assert.match(mediaReservation, /export const isMediaReservationEnabled = \(\) => false;/,
    'Media reservation must remain hard-off for mixed-version qualification');
  assert.match(maintenance, /EXPO_PUBLIC_STAGING_TEXT_PREFLIGHT_SKIP === 'true'/,
    'The staging maintenance bypass must remain an explicit opt-in');
  assert.match(retention, /headers\.get\('x-cron-secret'\)/,
    'Attachment retention must authenticate its scheduled request in the handler');

  assert.ok(profile, 'Missing development120 staging build profile');
  assert.equal(profile.channel, 'development-120-no-connect-live');
  assert.equal(profile.env?.APP_VARIANT, 'staging');
  assert.equal(profile.env?.EXPO_PUBLIC_CONNECT_PRODUCT_ENABLED, 'false');
  assert.equal(profile.env?.EXPO_PUBLIC_LIVE_PRODUCT_ENABLED, 'false');
  assert.equal(profile.env?.EXPO_PUBLIC_CONNECT_NATIVE_INCOMING, 'false');
  assert.equal(profile.env?.EXPO_PUBLIC_CHAT_PUBLIC_READ_REPLAY_ENABLED, 'true',
    'The development120 staging build must explicitly arm the public-read pilot');
  assert.equal(profile.env?.EXPO_PUBLIC_STAGING_TEXT_PREFLIGHT_SKIP, undefined,
    'The staging build must not arm the temporary text-maintenance bypass');

  return {
    publicReadReplay: 'staging_explicit_opt_in',
    versionedPrivateUnreadList: false,
    mediaReservation: false,
    stagingTextMaintenanceBypass: false,
    connect: false,
    live: false,
    nativeIncomingConnect: false,
    retentionAuthentication: 'x-cron-secret',
  };
}

function verifyReadiness(root = path.resolve(__dirname, '..')) {
  const manifest = verifyStagingManifest(root);
  const read = (relative) => readFileSync(path.join(root, relative), 'utf8');
  return {
    targetProjectRef: manifest.targetProjectRef,
    migrations: manifest.migrations,
    edgeRoutes: manifest.edgeRoutes,
    gates: verifyHardOffGates(read),
    verdict: 'source_ready_for_post_drain_hosted_readback_not_for_reopen',
  };
}

if (require.main === module) {
  try {
    process.stdout.write(`${JSON.stringify(verifyReadiness(), null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { FILES, verifyHardOffGates, verifyReadiness };
