// Offline, mocked transport experiment. This demonstrates a possible stale
// message handoff; it is not a real reservation, provider call or delivery.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const ts = require('typescript');

const source = fs.readFileSync('supabase/functions/push-notifications/index.ts', 'utf8');
const start = source.indexOf('const sendExpoBatches = async (');
const end = source.indexOf('\nconst sendLiveNotificationCampaign = async (', start);
assert.ok(start >= 0 && end > start, 'Exact worker function boundaries required');
const sourceFragment = source.slice(start, end);
const js = ts.transpileModule(sourceFragment, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
let handedOff = [];
const sendExpoBatches = new Function('EXPO_BATCH_SIZE', 'EXPO_BATCH_CONCURRENCY', 'postExpoMessages', 'countAcceptedExpoTickets',
  `${js}\nreturn sendExpoBatches;`)(100, 1,
  async messages => {
    handedOff.push(structuredClone(messages));
    return { ok: true, json: async () => ({ data: [{ status: 'ok' }] }) };
  },
  result => result.data.length);

async function run(scenario) {
  handedOff = [];
  const stored = { id: 'synthetic-id', token: 'ExpoPushToken[synthetic_old]', status: 'verified' };
  const previouslySelected = [{ tokenId: stored.id, message: { to: stored.token, title: 'Synthetic' } }];
  const service = { rpc: async (name, args) => {
    assert.equal(name, 'rpc_service_reserve_push_notification_deliveries_v1');
    assert.deepEqual(args.p_token_ids, [stored.id]);
    if (scenario === 'retirement') stored.status = 'quarantined';
    else stored.token = 'ExpoPushToken[synthetic_rotated]';
    // Model the pre-Connect reservation's token-ID and owner check. The
    // production RPC/schema and timing are not exercised by this mock.
    return { data: [{ reserved_token_id: stored.id }], error: null };
  } };
  const result = await sendExpoBatches(service, 'synthetic-event', previouslySelected, async () => {});
  assert.equal(result.reservedTokens, 1);
  assert.equal(handedOff.length, 1);
  assert.equal(handedOff[0][0].to, 'ExpoPushToken[synthetic_old]');
  if (scenario === 'retirement') assert.equal(stored.status, 'quarantined');
  else assert.equal(stored.token, 'ExpoPushToken[synthetic_rotated]');
  console.log(`OBSERVED: ${scenario} between selection and mocked reservation still hands off the old snapshot`);
}

(async () => {
  await run('retirement');
  await run('rotation');
  console.log('RELEASE CRITERION NOT MET: this local mock does not suppress stale messages. No real send occurred.');
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
