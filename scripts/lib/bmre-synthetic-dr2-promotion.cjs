// Research-only: exercise actual DR2 transitions on the disposable schema clone.
// No hosted project, archive, or real account is accessed.
const assert = require('node:assert/strict');

function runSyntheticPromotion(psql) {
  const query = (statement) => psql(statement, 'supabase_admin').trim().split(/\r?\n/).at(-1);
  const json = (statement) => JSON.parse(query(statement));
  const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const literal = (value) => "'" + String(value).replaceAll("'", "''") + "'";
  const operation = 'd2200000-0000-4000-8000-000000000011';
  const generation = 'd2200000-0000-4000-8000-000000000012';
  const target = 'd2200000-0000-4000-8000-000000000013';
  const evidence = 'd2200000-0000-4000-8000-000000000014';
  const owner = 'e0110000-0000-4000-8000-000000000028';
  const peer = 'e0110000-0000-4000-8000-000000000027';
  const session = 'd2200000-0000-4000-8000-000000000015';
  const other = 'd2200000-0000-4000-8000-000000000016';
  const operator = 'set session authorization bmre_promotion_operator; ';
  const attestor = 'set session authorization bmre_promotion_attestor; ';
  const claims = (sid) => `set role authenticated; set request.jwt.claim.sub = '${owner}';
    set request.jwt.claim.role = 'authenticated'; set request.jwt.claims = ${literal(JSON.stringify({ sub: owner, role: 'authenticated', session_id: sid }))}; `;
  const call = (role, body) => json(role + 'select ' + body + ';');

  query(`do $$ begin if current_database() <> 'chat_m12_fixture' or inet_server_addr() is not null
    or current_setting('listen_addresses') <> '' then raise exception 'synthetic fixture required'; end if; end $$;
    create role bmre_promotion_operator nologin; create role bmre_promotion_attestor nologin;
    grant chat_recovery_operator to bmre_promotion_operator; grant chat_recovery_attestor to bmre_promotion_attestor;
    insert into auth.sessions(id,user_id,created_at,updated_at,not_after) values
      ('${session}','${owner}',now(),now(),now()+interval '1 hour'),
      ('${other}','${owner}',now(),now(),now()+interval '1 hour');
    insert into private.chat_mutation_events(owner_user_id,peer_user_id,message_id)
      select '${owner}','${peer}',id from public.messages where client_message_id='m16-historical-receipts';`);
  const head = json(`select json_build_object('generation',generation_id,'target',target_id,
    'system',(select system_identifier::text from pg_control_system()),
    'count',(select count(*) from private.chat_mutation_events),
    'max',coalesce((select max(event_id) from private.chat_mutation_events),0))
    from private.chat_feed_generations where segment=1;`);
  assert.ok(uuid.test(head.generation) && uuid.test(head.target));
  assert.ok(Number.isSafeInteger(head.count) && head.count > 0 && Number.isSafeInteger(head.max));
  const args = [operation, head.generation, head.target, generation, target, head.system, 'a'.repeat(64), head.count, head.max];
  assert.equal(call(operator, `private.chat_dr2_fence(${args.map(literal).join(',')})`).phase, 'fenced');
  const route = () => call("set role service_role; set request.jwt.claim.role = 'service_role'; ", 'public.rpc_service_chat_dr2_route_state()').state;
  assert.equal(route(), 'hold');
  query(operator + `select private.chat_dr2_isolate_realtime(); select private.chat_dr2_isolate_service_reads('${operation}');`);
  const expires = query("select (statement_timestamp()+interval '40 minutes')::text;");
  const kinds = ['authorization', 'archive', 'first_boot', 'workers', 'client', 'transport'];
  for (let i = 0; i < 4; i += 1) query(attestor + `select private.chat_dr2_attest('${operation}','${kinds[i]}', '${String(i + 1).repeat(64)}', ${literal(expires)});`);
  assert.equal(call(operator, `private.chat_dr2_seal('${operation}')`).phase, 'sealed');
  for (let i = 4; i < kinds.length; i += 1) query(attestor + `select private.chat_dr2_attest('${operation}','${kinds[i]}', '${String(i + 1).repeat(64)}', ${literal(expires)});`);
  assert.equal(call(operator, `private.chat_dr2_prepare('${operation}')`).phase, 'validation');
  assert.equal(route(), 'upgrade_required');
  query(attestor + `select private.chat_dr2_admit_owner('${operation}','${owner}','${evidence}','${'a'.repeat(64)}',${literal(expires)});`);
  let page = call(claims(session), `public.rpc_chat_recovery_step('${generation}','${target}')`);
  let pages = 0;
  while (page.stage !== 'complete') {
    if (++pages > 120 || !uuid.test(page.recoveryId) || !uuid.test(page.pageAck)) throw new Error('Invalid synthetic recovery transcript');
    page = call(claims(session), `public.rpc_chat_recovery_step('${generation}','${target}',${literal(page.recoveryId)},${literal(page.pageAck)})`);
  }
  assert.ok(uuid.test(page.recoveryId) && typeof page.proof === 'string');
  const recoveryArgs = [generation, target, page.recoveryId, page.proof].map(literal).join(',');
  assert.equal(call(claims(session), `public.rpc_chat_recovery_live_step(${recoveryArgs},null)`).stage, 'live_idle');
  let snapshot = call(claims(session), `public.rpc_chat_recovery_snapshot_page(${recoveryArgs},null)`);
  let snapshotPages = 0;
  while (snapshot.stage !== 'promotion_ready') {
    if (++snapshotPages > 120 || !uuid.test(snapshot.pageAck)) throw new Error('Invalid synthetic snapshot transcript');
    snapshot = call(claims(session), `public.rpc_chat_recovery_snapshot_page(${recoveryArgs},${literal(snapshot.pageAck)})`);
  }
  assert.ok(uuid.test(snapshot.permit) && typeof snapshot.cursor === 'string');
  const v2 = `public.rpc_chat_mutation_page_v2(${[generation, target, snapshot.permit, snapshot.cursor].map(literal).join(',')})`;
  assert.ok(Array.isArray(call(claims(session), v2).events));
  assert.throws(() => call(claims(other), v2), /CHAT_RECOVERY|42501/i);
  assert.deepEqual([call(operator, `private.chat_dr2_certify('${operation}',${literal(snapshot.permit)})`).phase,
    call(operator, `private.chat_dr2_hold('${operation}')`).phase], ['ready_held', 'held']);
  assert.equal(route(), 'hold');
  assert.throws(() => call(claims(session), v2), /CHAT_RECOVERY|42501/i);
  console.log('PASS source-generated synthetic recovery promotion, session fence and emergency hold');
}
module.exports = { runSyntheticPromotion };
