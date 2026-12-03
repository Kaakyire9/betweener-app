'use strict';
/* global __dirname */

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  FILES,
  verifyHardOffGates,
  verifyReadiness,
} = require('../scripts/verify-bmre-staging-test-readiness.cjs');

const root = path.resolve(__dirname, '..');
const source = Object.fromEntries(Object.values(FILES)
  .map((relative) => [relative, readFileSync(path.join(root, relative), 'utf8')]));
const read = (overrides = {}) => (relative) => overrides[relative] ?? source[relative];

test('BMRE staging source is ready only for the post-drain readback', () => {
  const result = verifyReadiness(root);
  assert.deepEqual(result, {
    targetProjectRef: 'xsgzxadwuxuziubglvps',
    migrations: 12,
    edgeRoutes: 14,
    gates: {
      publicReadReplay: 'staging_explicit_opt_in',
      versionedPrivateUnreadList: false,
      mediaReservation: false,
      stagingTextMaintenanceBypass: false,
      connect: false,
      live: false,
      nativeIncomingConnect: false,
      retentionAuthentication: 'x-cron-secret',
    },
    verdict: 'source_ready_for_post_drain_hosted_readback_not_for_reopen',
  });
});

test('readiness rejects a widened public-read gate or staging-bypass enablement', () => {
  assert.throws(() => verifyHardOffGates(read({
    [FILES.publicRead]: source[FILES.publicRead].replace(
      'xsgzxadwuxuziubglvps.supabase.co',
      'jbyblhithbqwojhwlenv.supabase.co',
    ),
  })), /Public-read replay/);

  const easWithoutPublicRead = JSON.parse(source[FILES.eas]);
  delete easWithoutPublicRead.build.development120.env.EXPO_PUBLIC_CHAT_PUBLIC_READ_REPLAY_ENABLED;
  assert.throws(() => verifyHardOffGates(read({
    [FILES.eas]: JSON.stringify(easWithoutPublicRead),
  })), /public-read pilot/);

  assert.throws(() => verifyHardOffGates(read({
    [FILES.privateUnread]: source[FILES.privateUnread].replace('return false;', 'return true;'),
  })), /private-unread/);

  assert.throws(() => verifyHardOffGates(read({
    [FILES.mediaReservation]: source[FILES.mediaReservation].replace('=> false;', '=> true;'),
  })), /Media reservation/);

  const eas = JSON.parse(source[FILES.eas]);
  eas.build.development120.env.EXPO_PUBLIC_STAGING_TEXT_PREFLIGHT_SKIP = 'true';
  assert.throws(() => verifyHardOffGates(read({
    [FILES.eas]: JSON.stringify(eas),
  })), /must not arm/);
});
