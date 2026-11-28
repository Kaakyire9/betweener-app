// Disposable archived-fixture rehearsal: real DR1/DR2 SQL plus the BMRE drafts.
// No hosted project, device, or installed client artifact is used.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const harness = path.join(__dirname, 'test-chat-dr2-activation-local.cjs');
let source = readFileSync(harness, 'utf8');
function injectOnce(needle, replacement) {
  if (source.split(needle).length !== 2) throw new Error('DR2 rehearsal hook changed');
  source = source.replace(needle, () => replacement);
}

// Include privileged containment so the rehearsal covers the actual worker and
// transport fixture as well as the normal/recovered generation contracts.
injectOnce('const migrations = verifyContainment ? [...activationMigrations, containmentMigration] : activationMigrations;',
  `const migrations = [...activationMigrations, containmentMigration,
    '20261125234928_chat_read_preference_revision.sql',
    '20261126072200_chat_private_unread_revision.sql',
    '20261126080022_chat_summary_writer_execution.sql',
    '20261126084908_chat_legacy_read_privacy_containment.sql',
    '20261126094724_chat_legacy_summary_private_unread.sql',
    '20261126095449_chat_legacy_canonical_delivery_bridge.sql'];`);

const healthy = "  assert.equal(routeState('healthy-edge-mode'), 'normal');";
injectOnce(healthy, healthy + `
  const normalGeneration = discover('bmre-normal-generation');
  const messageId = 'da221000-0000-4000-8000-000000000001';
  const normalSender = 'e0110000-0000-4000-8000-000000000003';
  const normalOwner = 'e0110000-0000-4000-8000-000000000004';
  const normalSession = 'da221000-0000-4000-8000-000000000002';
  const prefPrefix = claims(normalOwner, normalSession);
  sql('bmre-normal-privacy-and-private-seen', \`begin;
    insert into auth.sessions(id,user_id,created_at,updated_at,not_after)
      values ('\${normalSession}','\${normalOwner}',now(),now(),now()+interval '1 hour');
    insert into public.messages(id,sender_id,receiver_id,text,client_message_id)
      values ('\${messageId}','\${normalSender}','\${normalOwner}','synthetic','bmre-dr2-local-only');
    \${prefPrefix}
    do $bmre$
    declare preference jsonb; outcome jsonb; seen integer; unread_count bigint; generation uuid := '\${normalGeneration.generationId}';
      target_id uuid := '\${normalGeneration.targetId}';
    begin
      perform public.rpc_set_chat_read_receipt_preference(false);
      preference := public.rpc_get_chat_read_preference_snapshot();
      begin
        perform public.rpc_set_chat_read_receipt_preference(true);
        raise exception 'legacy opt-in unexpectedly succeeded';
      exception when feature_not_supported then null; end;
      seen := public.rpc_mark_message_read('\${messageId}');
      if seen <> 1 then raise exception 'legacy private seen failed'; end if;
      outcome := public.rpc_chat_private_unread_snapshot(array['\${normalSender}'::uuid],generation,target_id);
      select p.unread_count into unread_count from public.rpc_chat_private_unread(array['\${normalSender}'::uuid]) p;
      if (outcome->'rows'->0->>'unread')::bigint is distinct from unread_count then
        raise exception 'generation-bound private unread differs from private seen: %',outcome;
      end if;
      if exists (select 1 from public.messages where id='\${messageId}'
        and (is_read or read_at is not null or recipient_read_at is not null)) then
        raise exception 'legacy read disclosed public read';
      end if;
      outcome := public.rpc_ack_chat_read_if_preference_unchanged('\${normalSender}',array['\${messageId}'::uuid],preference->>'revision',generation,target_id);
      if outcome->>'kind' <> 'privacy_suppressed' then raise exception 'opt-out was not respected: %',outcome; end if;
      outcome := public.rpc_set_chat_read_preference_if_revision(true,preference->>'revision',generation,target_id);
      if outcome->>'kind' <> 'applied' then raise exception 'versioned opt-in failed: %',outcome; end if;
      outcome := public.rpc_ack_chat_read_if_preference_unchanged('\${normalSender}',array['\${messageId}'::uuid],preference->>'revision',generation,target_id);
      if outcome->>'kind' <> 'withheld' then raise exception 'old read revision was accepted: %',outcome; end if;
    end; $bmre$;
    rollback;\`);
  receipt.cases.push('Actual DR2 normal generation: legacy private seen, opt-out, stale opt-in and versioned read fence');
`);

const fenced = "  const fenced = json('explicit-fence', ownerOperation + fence());";
injectOnce(fenced, fenced + `
  sql('bmre-fenced-unread-rejected', claims(owner, session) + \`select public.rpc_chat_private_unread_snapshot(array['\${sender}'::uuid],'\${generation}','\${target}');\`,
    { expected: /PT426: CHAT_CLIENT_UPGRADE_REQUIRED/ });
  sql('bmre-fenced-legacy-read-rejected', claims(owner, session) + \`select public.rpc_mark_chat_thread_read('\${sender}');\`,
    { expected: /PT426: CHAT_CLIENT_UPGRADE_REQUIRED/ });
  receipt.cases.push('Actual DR2 fence closes BMRE unread and legacy read surfaces');
`);

const ready = "  if (context.runTransports) await context.runTransports({ ...context, permit, cursor, operation,";
injectOnce(ready, `
  const recoveredMessage = sql('bmre-select-recovered-incoming', \`select id from public.messages
    where receiver_id='\${owner}' and sender_id='\${sender}' and deleted_for_all is false and deleted_at is null
    order by created_at,id limit 1;\`);
  const recoveredArgs = [generation,target,permit,sender].map(safeSql).join(',');
  sql('bmre-recovered-legacy-ack-private', \`begin;
    create temporary table bmre_read_before as
      select is_read, read_at, recipient_read_at from public.messages where id='\${recoveredMessage}';
    \${claims(owner, session)}
    select public.rpc_chat_recovered_ack_receipts(\${recoveredArgs},array['\${recoveredMessage}'::uuid],true);
    reset role;
    do $bmre$ begin
      if not exists (select 1 from public.messages where id='\${recoveredMessage}') then
        raise exception 'recovered fixture message missing';
      end if;
      if exists (select 1 from public.messages m cross join bmre_read_before old where m.id='\${recoveredMessage}'
        and (m.is_read,m.read_at,m.recipient_read_at) is distinct from (old.is_read,old.read_at,old.recipient_read_at)) then
        raise exception 'recovered legacy read changed public read evidence';
      end if;
    end; $bmre$;
    rollback;\`);
  sql('bmre-recovered-guarded-normal-read-held', claims(owner, session) +
    \`select public.rpc_ack_chat_read_if_preference_unchanged('\${sender}',array['\${recoveredMessage}'::uuid],'0','\${generation}','\${target}');\`,
    { expected: /PT426: CHAT_CLIENT_UPGRADE_REQUIRED/ });
  receipt.cases.push('Actual promoted DR2 permit allows legacy delivery only; ordinary guarded public read remains closed');
` + ready);

if (!process.argv.includes('--containment')) process.argv.push('--containment');
if (!process.argv.includes('--transport')) process.argv.push('--transport');
if (!process.argv.includes('--renewal')) process.argv.push('--renewal');
const testModule = new Module(harness, module);
testModule.filename = harness;
testModule.paths = Module._nodeModulePaths(__dirname);
testModule._compile(source, harness);
