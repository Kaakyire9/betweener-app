-- Seed only the disposable, pre-M1.10A catalog. No client-supplied decision clocks.
insert into auth.users(id) values
  ('da110000-0000-4000-8000-000000000001'),
  ('da110000-0000-4000-8000-000000000002'),
  ('da110000-0000-4000-8000-000000000003');

insert into public.internal_admins(user_id) values ('da110000-0000-4000-8000-000000000003');

insert into public.content_moderation_events (
  id, actor_user_id, target_user_id, content_type, client_content_id, decision, status,
  provider, provider_model, created_at, reviewed_at, reviewed_by, review_outcome
)
select id::uuid, 'da110000-0000-4000-8000-000000000001', 'da110000-0000-4000-8000-000000000002',
  'chat_image', operation || ':da110200-0000-4000-8000-000000000001', 'REVIEW', 'REJECTED',
  'local-fixture', 'local-fixture', statement_timestamp() - submission_age, statement_timestamp() - decision_age,
  'da110000-0000-4000-8000-000000000003', 'REJECT'
from (values
  ('da110100-0000-4000-8000-000000000001', 'legacy-delayed', interval '169 hours', interval '1 hour'),
  ('da110100-0000-4000-8000-000000000002', 'legacy-within', interval '240 hours', interval '167 hours 45 minutes'),
  ('da110100-0000-4000-8000-000000000003', 'legacy-expired', interval '240 hours', interval '168 hours 15 minutes'),
  ('da110100-0000-4000-8000-000000000004', 'legacy-unreliable', interval '160 hours', interval '169 hours')
) as fixture(id, operation, submission_age, decision_age);
