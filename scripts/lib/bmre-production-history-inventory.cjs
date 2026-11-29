const assert = require('node:assert/strict');

const EXPECTED = Object.freeze({
  'cron.job': 9,
  'public.content_guard_media_policies': 3,
  'public.interests': 28,
  'public.live_audience_poll_templates': 4,
  'public.live_discovery_updates': 1,
  'public.live_odo_always_on_configuration': 1,
  'public.live_odo_configuration': 1,
  'public.profile_guard_configuration': 1,
  'public.profile_handle_reservations': 60,
  'public.spatial_ref_sys': 8500,
  'storage.buckets': 7,
});

function verifyProductionHistoryInventory(inventory) {
  assert.equal(inventory?.socketOnly, true);
  assert.equal(inventory?.cronDisabled, true);
  assert.equal(inventory?.syntheticUsersOnly, true);
  assert.equal(inventory?.nullPushSecret, true);
  assert.deepEqual(
    Object.fromEntries((inventory?.tables || []).map(({ table, count }) => [table, count])),
    EXPECTED,
  );
  return true;
}

module.exports = { EXPECTED, verifyProductionHistoryInventory };
