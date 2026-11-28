// Exact populated-table counts in the network-none repository history fixture.
// All rows originate from checked-in SQL or the explicitly synthetic seed.
// This inventory is not evidence about a hosted catalog or data values.
const EXPECTED = Object.freeze({
  'auth.users': 28, 'cron.job': 13,
  'private.adaptive_stage_v2_flags': 1, 'private.connect_config': 1,
  'private.database_capacity_monitor_state': 1, 'private.live_scene_manifest_v2': 21,
  'private.push_application_config': 1, 'private.push_config': 1,
  'public.chat_conversation_summaries': 2, 'public.circle_invitations': 1,
  'public.circle_members': 28, 'public.circle_prompts': 2, 'public.circle_pulse_comments': 1,
  'public.circle_pulse_items': 26, 'public.circle_pulse_welcome_members': 25, 'public.circles': 3,
  'public.content_guard_media_policies': 3, 'public.economy_action_rules': 15,
  'public.economy_feature_flags': 20, 'public.gatherings': 1, 'public.interests': 28,
  'public.internal_admins': 1, 'public.live_audience_poll_templates': 4,
  'public.live_discovery_updates': 1, 'public.live_odo_always_on_configuration': 1,
  'public.live_odo_configuration': 1, 'public.match_celebration_events': 6,
  'public.matches': 5, 'public.media_hash_provider_capabilities': 1, 'public.messages': 1,
  'public.notification_prefs': 28, 'public.profile_guard_configuration': 1,
  'public.profile_handle_reservations': 60, 'public.profile_visibility_entitlements': 28,
  'public.profiles': 28, 'public.relationship_gist_ai_environment_policies': 1,
  'public.relationship_gist_editions': 4, 'public.relationship_gist_revision_variants': 4,
  'public.relationship_gist_revisions': 4, 'public.relationship_gists': 4,
  'public.spatial_ref_sys': 8500, 'public.vibes_v4_metric_refresh_queue': 10,
  'public.vibes_v5_taste_refresh_queue': 10, 'storage.buckets': 12,
});

function verifyHistoryInventory(value) {
  if (!value || value.socketOnly !== true || value.cronDisabled !== true
      || value.syntheticUsersOnly !== true || value.nullPushSecret !== true || !Array.isArray(value.tables)) {
    throw new Error('Synthetic history isolation or identity assertion failed');
  }
  const seen = new Set();
  for (const row of value.tables) {
    if (!row || typeof row.table !== 'string' || !Number.isSafeInteger(row.count)
        || seen.has(row.table) || EXPECTED[row.table] !== row.count) {
      throw new Error('Unexpected populated synthetic history table');
    }
    seen.add(row.table);
  }
  if (seen.size !== Object.keys(EXPECTED).length) throw new Error('Synthetic history inventory incomplete');
  return true;
}

module.exports = { EXPECTED, verifyHistoryInventory };
