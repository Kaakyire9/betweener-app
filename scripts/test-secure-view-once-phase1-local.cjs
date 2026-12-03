/* global __dirname */
// Network-disabled catalog and behavior rehearsal for Secure View Once Phase 1.
// This fixture uses synthetic identities and never contacts a hosted project.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { createDockerRunner, SQL_TIMEOUT_MS } = require('./lib/connect-test-runtime.cjs');

const runner = createDockerRunner();
const docker = (args, options) => runner.sync(['--context', 'desktop-linux', ...args], options);
const name = `secure-view-once-phase1-${randomBytes(6).toString('hex')}`;
const image = 'sha256:4a4ed8cb814876a1726eb389ddfe2b1c3459e998e0468f0ac6b58aef45e8ebd9';
const migration = readFileSync(path.join(__dirname, '..', 'supabase', 'migrations',
  '20261203060221_secure_view_once_phase1.sql'), 'utf8');
const startup = `unset PGHOST PGHOSTADDR PGPORT PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD PGPASSFILE
export PATH="/nix/var/nix/profiles/default/bin:$PATH"
initdb -D /pbr/data -U supabase_admin --auth-local=trust --auth-host=reject --no-sync --locale=C -E UTF8 >/dev/null
exec postgres -D /pbr/data -c listen_addresses= -c unix_socket_directories=/pbr -c shared_buffers=32MB`;
const psqlArgs = (user = 'supabase_admin') => ['exec', '-i', name, 'psql', '-h', '/pbr', '-U', user,
  '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
const psql = (sql, user) => docker(psqlArgs(user), { input: sql, timeout: SQL_TIMEOUT_MS }).trim();

const sender = '10000000-0000-4000-8000-000000000001';
const viewer = '10000000-0000-4000-8000-000000000002';
const outsider = '10000000-0000-4000-8000-000000000003';
const senderProfile = '20000000-0000-4000-8000-000000000001';
const viewerProfile = '20000000-0000-4000-8000-000000000002';
const message = '30000000-0000-4000-8000-000000000001';
const attachment = '40000000-0000-4000-8000-000000000001';
const clientMessage = '50000000-0000-4000-8000-000000000001';
const attempt = '60000000-0000-4000-8000-000000000001';
const secondAttempt = '60000000-0000-4000-8000-000000000002';

const callAs = (userId, attemptId = attempt) => psql(`begin;
set local role authenticated;
set local request.jwt.claim.sub='${userId}';
select attachment_id::text || '|' || bucket_id || '|' || storage_path || '|' || attempt_resume
from (
  select claim.*, claim.resume_until::text as attempt_resume
  from public.rpc_claim_view_once_attachment_v2('${message}', '${attemptId}') claim
) result;
commit;`);

async function main() {
  let id;
  try {
    id = docker(['run', '-d', '--pull=never', '--network=none', '--name', name,
      '--cpus=1', '--memory=512m', '--pids-limit=100', '--read-only', '--no-healthcheck',
      '--tmpfs', '/pbr:rw,nosuid,nodev,size=512m,mode=1777', '--user', 'postgres',
      '--entrypoint', '/bin/sh', image, '-ec', startup], { timeout: 45000 }).trim();
    assert.match(id, /^[a-f0-9]{64}$/);
    assert.equal(JSON.parse(docker(['inspect', '--format', '{{json .HostConfig.NetworkMode}}', id])), 'none');
    docker(['exec', id, '/bin/sh', '-ec',
      'export PATH="/nix/var/nix/profiles/default/bin:$PATH"; for i in $(seq 1 90); do pg_isready -h /pbr -U supabase_admin -d postgres >/dev/null 2>&1 && exit 0; sleep 1; done; exit 1'],
    { timeout: 100000 });

    psql(`create role postgres login bypassrls;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth authorization postgres;
create schema private authorization postgres;
grant create on schema public to postgres;
set role postgres;
create function auth.uid() returns uuid language sql stable set search_path=pg_catalog as
$$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create table auth.users(id uuid primary key);
create table public.messages(
  id uuid primary key, sender_id uuid not null, receiver_id uuid not null,
  deleted_for_all boolean not null default false, deleted_at timestamptz,
  attachment_state text not null, is_view_once boolean not null,
  encrypted_media boolean not null, client_message_id uuid not null
);
create table public.message_hides(user_id uuid not null, message_id uuid not null);
create table public.message_attachments(
  id uuid primary key, message_id uuid not null references public.messages(id),
  attachment_index integer not null, is_view_once boolean not null,
  lifecycle_status text not null, deleted_at timestamptz,
  sender_id uuid not null, receiver_id uuid not null, client_message_id uuid not null,
  validation_status text not null, expires_at timestamptz, bucket_id text not null,
  storage_path text not null, attachment_type text not null, mime_type text not null,
  byte_size bigint not null
);
create table public.message_attachment_secrets(
  attachment_id uuid primary key references public.message_attachments(id),
  encrypted_key_receiver text not null, encrypted_key_nonce text not null,
  encrypted_media_nonce text not null, encrypted_media_alg text not null,
  sender_public_key text not null
);
create table public.profiles(id uuid primary key, user_id uuid not null unique);
create table private.fixture_chat_allowed(allowed boolean not null);
insert into private.fixture_chat_allowed values (true);
create table private.fixture_claim_calls(message_id uuid not null, viewer_id uuid not null);
create function private.relationship_lock_pair(uuid, uuid) returns void language plpgsql as
$$ begin perform pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0)); end $$;
create function public.can_users_chat(uuid, uuid) returns boolean language sql stable security definer
set search_path=pg_catalog as $$ select allowed from private.fixture_chat_allowed $$;
create function private.rpc_claim_view_once_attachment(p_message_id uuid)
returns table(
  attachment_id uuid, bucket_id text, storage_path text, attachment_type text,
  mime_type text, byte_size bigint, encrypted_key_receiver text,
  encrypted_key_nonce text, encrypted_media_nonce text, encrypted_media_alg text,
  sender_public_key text
) language plpgsql security definer set search_path=pg_catalog as $$
begin
  insert into private.fixture_claim_calls values (p_message_id, auth.uid());
  return query select a.id, a.bucket_id, a.storage_path, a.attachment_type, a.mime_type,
    a.byte_size, s.encrypted_key_receiver, s.encrypted_key_nonce,
    s.encrypted_media_nonce, s.encrypted_media_alg, s.sender_public_key
  from public.message_attachments a
  join public.message_attachment_secrets s on s.attachment_id=a.id
  where a.message_id=p_message_id;
end $$;
revoke all on function private.rpc_claim_view_once_attachment(uuid) from public, anon, authenticated, service_role;
insert into auth.users values ('${sender}'),('${viewer}'),('${outsider}');
insert into public.profiles values ('${senderProfile}','${sender}'),('${viewerProfile}','${viewer}');
insert into public.messages values (
  '${message}','${sender}','${viewer}',false,null,'ready',true,true,'${clientMessage}'
);
insert into public.message_attachments values (
  '${attachment}','${message}',0,true,'ready',null,'${sender}','${viewer}','${clientMessage}',
  'not_applicable',now()+interval '1 day','chat-media','view-once/test.enc','image','application/octet-stream',42
);
insert into public.message_attachment_secrets values (
  '${attachment}','receiver-key','key-nonce','media-nonce','nacl-secretbox','sender-public-key'
);
reset role;`);

    psql(`set role postgres; ${migration} reset role;`);
    assert.equal(psql("select to_regclass('private.chat_view_once_open_attempts') is not null;"), 't');
    assert.equal(psql("select has_table_privilege('anon','private.chat_view_once_open_attempts','SELECT');"), 'f');
    assert.equal(psql("select has_table_privilege('authenticated','private.chat_view_once_open_attempts','SELECT');"), 'f');
    assert.equal(psql("select has_table_privilege('service_role','private.chat_view_once_open_attempts','SELECT');"), 'f');
    assert.equal(psql("select has_function_privilege('authenticated','public.rpc_claim_view_once_attachment_v2(uuid,uuid)','EXECUTE');"), 't');
    assert.equal(psql("select has_function_privilege('anon','public.rpc_claim_view_once_attachment_v2(uuid,uuid)','EXECUTE');"), 'f');
    assert.equal(psql("select has_function_privilege('service_role','public.rpc_claim_view_once_attachment_v2(uuid,uuid)','EXECUTE');"), 'f');

    const first = callAs(viewer);
    assert.match(first, new RegExp(`^${attachment}\\|chat-media\\|view-once/test\\.enc\\|`));
    const replay = callAs(viewer);
    assert.match(replay, new RegExp(`^${attachment}\\|chat-media\\|view-once/test\\.enc\\|`));
    assert.equal(psql('select count(*) from private.fixture_claim_calls;'), '1');
    assert.throws(() => callAs(viewer, secondAttempt), /view_once_already_consumed/);
    assert.throws(() => callAs(outsider), /view_once_access_denied/);

    psql('update private.fixture_chat_allowed set allowed=false;', 'postgres');
    assert.throws(() => callAs(viewer), /view_once_access_denied/);
    psql('update private.fixture_chat_allowed set allowed=true;', 'postgres');
    psql("update private.chat_view_once_open_attempts set resume_until=now()-interval '1 second';", 'postgres');
    assert.throws(() => callAs(viewer), /view_once_already_consumed/);
    assert.equal(psql('select count(*) from private.fixture_claim_calls;'), '1');

    console.log('PASS: Secure View Once Phase 1 migration, ACLs, same-attempt replay, relationship recheck, outsider denial and expiry denial.');
    console.log('Scope: synthetic network-disabled PostgreSQL fixture; no hosted rows, Storage objects or Edge runtime.');
  } finally {
    if (id) {
      docker(['rm', '-f', id], { timeout: 45000 });
      console.log('Disposable network-disabled fixture removed.');
    }
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
