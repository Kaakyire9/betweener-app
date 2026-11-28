// Synthetic local database rehearsal only. Never target staging or production.
// Requires push_coexistence_writer_experiment.sql in the named disposable fixture.
const { execFile } = require('node:child_process');
const { randomUUID, randomBytes } = require('node:crypto');
const { promisify } = require('node:util');
const assert = require('node:assert/strict');

const execFileAsync = promisify(execFile);
const psql = 'C:\\Program Files\\PostgreSQL\\16\\bin\\psql.exe';
const base = ['-h', '127.0.0.1', '-p', '55439', '-U', 'fixture_admin', '-d', 'postgres', '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'];
const guard = `do $$ begin if current_setting('data_directory') <> 'C:/Projects/betweener-app/.tmp/push-transition-fixture-20261125/data' or current_user <> 'fixture_admin' then raise exception 'wrong_fixture'; end if; end $$;`;
const userA = 'f0a90000-0000-4000-8000-000000000001';
const userB = 'f0a90000-0000-4000-8000-000000000002';
const sessionA = 'f0a90000-0000-4000-8000-000000000011';
const suffix = randomBytes(8).toString('hex');
const appA = `coexist_wait_${suffix}`;
const token = label => `ExpoPushToken[coexist_${label}_${suffix}]`;
const claims = user => `set role authenticated; set request.jwt.claim.sub = '${user}'; set request.jwt.claims = '${JSON.stringify({ role: 'authenticated', sub: user, session_id: sessionA, iss: 'https://jbyblhithbqwojhwlenv.supabase.co/auth/v1' })}';`;
const legacy = (user, value, device = 'synthetic-device') => `${claims(user)} select public.upsert_push_token('${user}', '${value}', 'ios', '${device}', '1.1.1');`;
const v2 = (value, installation) => `${claims(userA)} select public.upsert_push_token_v2('${userA}', '${value}', 'ios', '${installation}', '1.2.0', 'production', 'com.aduboffour.betweener', '7de6cdc4-8616-446f-99de-82764af3a7e6', '${installation}');`;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function sql(query, application = `coexist_query_${suffix}`) {
  return execFileAsync(psql, [...base, '-c', `${guard}\n${query}`], {
    env: { ...process.env, PGAPPNAME: application }, timeout: 15000, windowsHide: true,
  });
}
async function denied(query, message) {
  try { await sql(query); } catch (err) {
    assert.match(err.stderr, message);
    return;
  }
  throw new Error(`Expected denial: ${message}`);
}
async function scalar(query) { return (await sql(query)).stdout.trim(); }
async function awaitCondition(query, expected, timeout = 2500) {
  const end = Date.now() + timeout;
  do {
    if ((await scalar(query)) === expected) return;
    await delay(100);
  } while (Date.now() < end);
  throw new Error(`Timed out waiting for ${expected}`);
}
async function race(firstSql, secondSql, secondError, checkSql, expected) {
  const holdName = `coexist_hold_${suffix}`;
  const first = execFileAsync(psql, [...base, '-c', `${guard}\nbegin; ${firstSql} select pg_sleep(4); commit;`], {
    env: { ...process.env, PGAPPNAME: holdName }, timeout: 15000, windowsHide: true,
  });
  await awaitCondition(`select count(*) from pg_stat_activity where application_name = '${holdName}' and wait_event = 'PgSleep'`, '1');
  const second = sql(secondSql, appA).then(() => ({ ok: true }), err => ({ ok: false, err }));
  await awaitCondition(`select count(*) from pg_stat_activity where application_name = '${appA}' and wait_event_type = 'Lock'`, '1');
  await first;
  const result = await second;
  assert.equal(result.ok, false, 'competing operation should be rejected');
  assert.match(result.err.stderr, secondError);
  assert.equal(await scalar(checkSql), expected);
}

async function main() {
  const legacyToken = token('legacy');
  const rotated = token('rotation');
  await sql(legacy(userA, legacyToken));
  await sql(legacy(userA, legacyToken));
  await denied(legacy(userB, legacyToken), /legacy_token_not_eligible/);
  await sql(legacy(userA, rotated));
  assert.equal(await scalar(`select count(*) from public.push_tokens where user_id = '${userA}' and token in ('${legacyToken}', '${rotated}') and provenance_status = 'quarantined' and installation_id is null`), '2');
  console.log('PASS: legacy create and refresh stay quarantined; other owner denied; rotation leaves two unbound rows');

  const installation = randomUUID();
  await sql(v2(legacyToken, installation));
  await denied(legacy(userA, legacyToken), /legacy_token_not_eligible/);
  await denied(legacy(userB, legacyToken), /legacy_token_not_eligible/);
  assert.equal(await scalar(`select provenance_status || ':' || user_id::text from public.push_tokens where token = '${legacyToken}'`), `verified:${userA}`);
  console.log('PASS: same-owner upgrade succeeds; old RPC cannot rewrite the v2 row');

  const twoLegacy = token('twolegacy');
  await race(legacy(userA, twoLegacy), legacy(userB, twoLegacy), /legacy_token_not_eligible/,
    `select provenance_status || ':' || user_id::text from public.push_tokens where token = '${twoLegacy}'`, `quarantined:${userA}`);
  console.log('PASS: two legacy users race for a token; only the first owner is retained');

  const v2First = token('v2first');
  await race(v2(v2First, randomUUID()), legacy(userB, v2First), /legacy_token_not_eligible/,
    `select provenance_status || ':' || user_id::text from public.push_tokens where token = '${v2First}'`, `verified:${userA}`);
  console.log('PASS: v2-first race blocks legacy then preserves v2 ownership');

  const legacyFirst = token('legacyfirst');
  const legacyFirstInstallation = randomUUID();
  await race(legacy(userB, legacyFirst), v2(legacyFirst, legacyFirstInstallation), /push_token_ownership_conflict/,
    `select provenance_status || ':' || user_id::text from public.push_tokens where token = '${legacyFirst}'`, `quarantined:${userB}`);
  console.log('PASS: legacy-first race blocks v2 then preserves legacy ownership');

  const sameFirst = token('samefirst');
  const sameInstallation = randomUUID();
  await race(legacy(userA, sameFirst), v2(sameFirst, sameInstallation), /push_token_ownership_conflict/,
    `select provenance_status || ':' || user_id::text from public.push_tokens where token = '${sameFirst}'`, `quarantined:${userA}`);
  await sql(v2(sameFirst, sameInstallation));
  assert.equal(await scalar(`select provenance_status from public.push_tokens where token = '${sameFirst}'`), 'verified');
  console.log('PASS: same-owner race needs a retry; the retry can rebind the legacy row');
  console.log('LIMIT: quarantined legacy rows remain undeliverable and have no independently verified issuer.');
}

main().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
