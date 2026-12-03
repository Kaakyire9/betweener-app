import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const root = process.cwd();
const migration = readFileSync(join(
  root,
  'supabase/migrations/20261203145755_chat_scalable_content_safety_enforcement.sql',
), 'utf8');
const finalizer = readFileSync(join(
  root,
  'supabase/functions/chat-attachment-finalize/index.ts',
), 'utf8');
const safety = readFileSync(join(
  root,
  'supabase/functions/_shared/content-safety.ts',
), 'utf8');

test('pending reviews and provider failures carry no actor enforcement points', () => {
  assert.match(migration, /when p_decision = 'REVIEW' and p_status = 'REJECTED' then 1/);
  assert.match(migration, /when p_decision = 'REVIEW' then 0/);
  assert.match(migration, /p_failure_reason[\s\S]*then 0/);
});

test('album attachments collapse to one client-message incident', () => {
  assert.match(migration, /p_content_type in \('chat_image', 'chat_caption'\)/);
  assert.match(migration, /split_part\(p_client_content_id, ':', 1\)/);
  assert.match(migration, /group by incident_key/);
  assert.match(migration, /max\(weight\) as weight/);
});

test('ordinary media escalation remains separate from account-wide messaging', () => {
  assert.match(migration, /media_restricted_until timestamptz/);
  assert.match(migration, /v_critical_incidents > 0/);
  assert.match(finalizer, /MEDIA_TEMPORARILY_RESTRICTED/);
  assert.match(finalizer, /restricted_until,media_restricted_until/);
});

test('non-critical blocks receive a separate automated adjudication', () => {
  assert.match(safety, /CONTENT_SAFETY_REVIEW_MODEL/);
  assert.match(safety, /resolveAutomatedImageReview/);
  assert.match(finalizer, /reviewMode: true/);
  assert.match(finalizer, /requiresImmediateAccountSafetyBlock/);
});

test('automated reviews no longer create an admin notification per attachment', () => {
  const replacement = migration.slice(
    migration.indexOf('create or replace function public.rpc_service_record_content_moderation_event'),
  );
  assert.doesNotMatch(replacement, /admin_queue_item/);
  assert.doesNotMatch(replacement, /insert into public\.system_messages/);
});
