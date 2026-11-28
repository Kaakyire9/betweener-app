-- Seed one legacy row before installing any of the Chat milestone changes.
-- An independent pair keeps history from affecting earlier milestone suites.
-- This file runs only in the network-disabled Chat test runner.
select set_config('request.jwt.claim.role', 'service_role', false);
select set_config('app.profile_guard_write', 'on', false);
insert into auth.users (id) values
  ('e0110000-0000-4000-8000-000000000027'), ('e0110000-0000-4000-8000-000000000028');
insert into public.notification_prefs (user_id, push_enabled, matches) values
  ('e0110000-0000-4000-8000-000000000027', false, false), ('e0110000-0000-4000-8000-000000000028', false, false)
on conflict (user_id) do update set push_enabled = false, matches = false;
insert into public.profiles (id, user_id, full_name, age, gender, profile_completed,
  verification_level, min_age_interest, max_age_interest, age_preference_confirmed_at,
  phone_verified, phone_number, identity_status, region) values
  ('e0120000-0000-4000-8000-000000000027', 'e0110000-0000-4000-8000-000000000027',
    'Historical sender', 30, 'MALE', true, 1, 18, 99, now(), true, '+447500000027', 'active', 'London'),
  ('e0120000-0000-4000-8000-000000000028', 'e0110000-0000-4000-8000-000000000028',
    'Historical recipient', 30, 'FEMALE', true, 1, 18, 99, now(), true, '+447500000028', 'active', 'London');
select set_config('app.profile_guard_write', 'off', false);
insert into public.matches (id, user1_id, user2_id, status) values ('e0130000-0000-4000-8000-000000000027',
  'e0120000-0000-4000-8000-000000000027', 'e0120000-0000-4000-8000-000000000028', 'ACCEPTED');
insert into public.messages (
  sender_id, receiver_id, text, client_message_id, is_read, created_at, delivered_at, read_at
) values (
  'e0110000-0000-4000-8000-000000000027',
  'e0110000-0000-4000-8000-000000000028',
  'Historical synthetic legacy message',
  'm16-historical-receipts',
  true, '2026-11-18 08:00:00+00', '2026-11-18 08:01:00+00', '2026-11-18 08:02:00+00'
);
select set_config('request.jwt.claim.role', '', false);
