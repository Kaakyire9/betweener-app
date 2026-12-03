/* global __dirname */
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createDockerRunner, SQL_TIMEOUT_MS } = require('./lib/connect-test-runtime.cjs');

const { sync: docker } = createDockerRunner();
const root = path.resolve(__dirname, '..');
const migration = readFileSync(path.join(
  root,
  'supabase/migrations/20261203145755_chat_scalable_content_safety_enforcement.sql',
), 'utf8');
const image = 'public.ecr.aws/supabase/postgres:17.6.1.171';
const fixture = `betweener-content-safety-${process.pid}-${randomBytes(6).toString('hex')}`;
const socket = '/tmp/content-safety';
const database = 'content_safety_fixture';
const binaries = '/nix/var/nix/profiles/default/bin';
const psql = (sql, target = database) => docker([
  'exec', '-i', fixture, 'psql', '-h', socket, '-U', 'postgres', '-d', target,
  '-X', '-v', 'ON_ERROR_STOP=1', '-A', '-t',
], { input: sql, timeout: SQL_TIMEOUT_MS });

const baseline = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users(id uuid primary key);
create table public.content_moderation_events (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid not null references auth.users(id),
  target_user_id uuid references auth.users(id),
  content_type text not null,
  content_id uuid,
  client_content_id text,
  storage_bucket text,
  storage_path text,
  decision text not null check (decision in ('ALLOW','BLOCK','REVIEW')),
  status text not null check (status in ('AUTO_CLOSED','PENDING_REVIEW','APPROVED','REJECTED')),
  categories text[] not null default '{}',
  risk_score numeric(5,4) not null default 0,
  extracted_text text,
  evidence_snapshot jsonb not null default '{}'::jsonb,
  provider text not null default 'fixture',
  provider_model text not null default 'fixture',
  provider_request_id text,
  failure_reason text,
  created_at timestamptz not null default timezone('utc', now()),
  reviewed_at timestamptz,
  reviewed_by uuid,
  review_outcome text,
  review_notes text
);
create unique index content_moderation_events_idempotency_idx
  on public.content_moderation_events(actor_user_id, content_type, client_content_id)
  where client_content_id is not null;
create table public.content_safety_actor_state (
  user_id uuid primary key references auth.users(id),
  blocked_attempts integer not null default 0,
  review_attempts integer not null default 0,
  restricted_until timestamptz,
  last_incident_at timestamptz,
  updated_at timestamptz not null default timezone('utc', now()),
  enforcement_points_30d numeric(8,2) not null default 0,
  enforcement_tier text not null default 'CLEAR',
  enforcement_recalculated_at timestamptz
);
create function public.recalculate_content_safety_actor_state(uuid)
returns void language sql as $$ select $$;
create function public.trg_recalculate_content_safety_actor_state()
returns trigger language plpgsql as $$ begin
  perform public.recalculate_content_safety_actor_state(new.actor_user_id);
  return new;
end $$;
create trigger recalculate_content_safety_actor_state_on_event
after insert or update of decision, status, categories, failure_reason, actor_user_id
on public.content_moderation_events
for each row execute function public.trg_recalculate_content_safety_actor_state();
`;

const sender = '10000000-0000-4000-8000-000000000001';
const recipient = '10000000-0000-4000-8000-000000000002';
const event = ({ id, message, attachment, decision = 'BLOCK', status = 'AUTO_CLOSED', categories = ['sexual'] }) => `
insert into public.content_moderation_events(
  id, actor_user_id, target_user_id, content_type, client_content_id,
  decision, status, categories, risk_score, provider, provider_model
) values (
  '${id}', '${sender}', '${recipient}', 'chat_image', '${message}:${attachment}',
  '${decision}', '${status}', array[${categories.map((value) => `'${value}'`).join(',')}],
  0.99, 'fixture', 'fixture'
);`;

const actorState = () => JSON.parse(psql(`select row_to_json(state_row) from (
  select blocked_attempts, review_attempts, enforcement_points_30d,
    enforcement_tier, restricted_until, media_enforcement_points_30d,
    media_enforcement_tier, media_restricted_until
  from public.content_safety_actor_state where user_id='${sender}'
) state_row;`).trim());

(async () => {
  let started = false;
  try {
    docker([
      'run', '-d', '--pull=never', '--network', 'none', '--name', fixture,
      '--user', 'postgres', '--tmpfs', `${socket}:mode=1777`, '--entrypoint', '/bin/sh',
      image, '-ec', `${binaries}/initdb -D ${socket}/data -U postgres -A trust --no-sync --locale=C -E UTF8 && `
        + `exec ${binaries}/postgres -D ${socket}/data -c listen_addresses= -c unix_socket_directories=${socket}`,
    ]);
    started = true;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      try {
        if (psql('select 1;', 'postgres').trim() === '1') break;
      } catch {
        if (attempt === 59) throw new Error('Disposable PostgreSQL did not start.');
      }
      await delay(250);
    }
    docker(['exec', fixture, 'createdb', '-h', socket, '-U', 'postgres', database]);
    psql(baseline);
    psql(migration);
    psql(`insert into auth.users(id) values ('${sender}'),('${recipient}');`);

    psql([
      event({ id: '20000000-0000-4000-8000-000000000001', message: 'album-a', attachment: 'a1' }),
      event({ id: '20000000-0000-4000-8000-000000000002', message: 'album-a', attachment: 'a2' }),
      event({ id: '20000000-0000-4000-8000-000000000003', message: 'album-a', attachment: 'a3',
        decision: 'REVIEW', status: 'PENDING_REVIEW', categories: ['commercial_solicitation'] }),
    ].join('\n'));
    let state = actorState();
    assert.equal(Number(state.enforcement_points_30d), 1);
    assert.equal(Number(state.media_enforcement_points_30d), 1);
    assert.equal(state.blocked_attempts, 1);
    assert.equal(state.review_attempts, 1);
    assert.equal(state.restricted_until, null);
    assert.equal(state.media_restricted_until, null);

    psql([
      event({ id: '20000000-0000-4000-8000-000000000004', message: 'album-b', attachment: 'b1' }),
      event({ id: '20000000-0000-4000-8000-000000000005', message: 'album-c', attachment: 'c1' }),
      event({ id: '20000000-0000-4000-8000-000000000006', message: 'album-d', attachment: 'd1' }),
    ].join('\n'));
    state = actorState();
    assert.equal(Number(state.media_enforcement_points_30d), 4);
    assert.equal(state.media_enforcement_tier, 'RESTRICT_24H');
    assert.ok(Date.parse(state.media_restricted_until) > Date.now());
    assert.equal(state.restricted_until, null);

    psql(event({
      id: '20000000-0000-4000-8000-000000000007',
      message: 'album-critical', attachment: 'critical', categories: ['known_illegal_media'],
    }));
    state = actorState();
    assert.equal(state.enforcement_tier, 'RESTRICT_30D');
    assert.ok(Date.parse(state.restricted_until) > Date.now());

    psql(`update public.content_moderation_events set status='APPROVED'
      where id='20000000-0000-4000-8000-000000000007';`);
    state = actorState();
    assert.equal(state.restricted_until, null);
    assert.equal(state.enforcement_tier, 'CLEAR');
    assert.equal(Number(state.media_enforcement_points_30d), 4);

    const acl = psql(`select
      has_function_privilege('service_role',
        'public.rpc_service_record_content_moderation_event(uuid,uuid,text,uuid,text,text,text,text,text[],numeric,text,jsonb,text,text,text,text)', 'EXECUTE')
      and not has_function_privilege('authenticated',
        'public.rpc_service_record_content_moderation_event(uuid,uuid,text,uuid,text,text,text,text,text[],numeric,text,jsonb,text,text,text,text)', 'EXECUTE')
      and not has_function_privilege('anon',
        'public.rpc_service_record_content_moderation_event(uuid,uuid,text,uuid,text,text,text,text,text[],numeric,text,jsonb,text,text,text,text)', 'EXECUTE');`).trim();
    assert.equal(acl, 't');

    console.log('PASS scalable content safety: album grouping, zero-point review, media-only escalation, critical restriction and reversal (18 assertions)');
  } finally {
    if (started) docker(['rm', '-f', fixture], { timeout: SQL_TIMEOUT_MS });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
