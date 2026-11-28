/* global __dirname */
// Local research only: model selected managed owners and run the suffix as a
// non-superuser. A pass does not establish hosted executor or provider behavior.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

function replaceOnce(source, before, after, label) {
  if (source.split(before).length !== 2) throw new Error(`${label} anchor changed`);
  return source.replace(before, () => after);
}

function replaceRange(source, start, end, transform, label) {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  if (startIndex < 0 || endIndex < 0 || source.indexOf(start, startIndex + 1) >= 0) {
    throw new Error(`${label} anchor changed`);
  }
  const rangeEnd = endIndex + end.length;
  return source.slice(0, startIndex) + transform(source.slice(startIndex, rangeEnd))
    + source.slice(rangeEnd);
}

function adapt(source) {
  const startup = '-c cron.database_name=chat_m12_fixture -c cron.launch_active_jobs=off';
  source = replaceOnce(source, startup, `${startup} -c session_preload_libraries=supautils `
    + '-c supautils.privileged_role=supabase_privileged_role '
    + '-c supautils.privileged_role_allowed_configs=session_replication_role '
    + `-c 'supautils.policy_grants={"postgres":["storage.objects","realtime.messages"]}'`, 'Startup');
  source = replaceOnce(source, 'create role postgres superuser login;',
    'create role supabase_privileged_role nologin;\ncreate role postgres superuser login;', 'Roles');
  const chainHeader = [
    "          if (Date.now() > historyDeadline) throw new Error('Synthetic history replay exceeded its 25-minute admission deadline');",
    '          const migration = read(`supabase/migrations/${name}`);',
  ].join('\n');
  const modeled = [
    "          if (name === '20261121090000_chat_dr1_recovered_projection.sql') {",
    "            step = 'synthetic managed role ownership model';",
    "            read('scripts/test-bmre-target-executor-probe-local.cjs');",
    '            command(args, { input: `grant supabase_privileged_role to postgres;',
    '              alter schema private owner to postgres;',
    '              alter schema extensions owner to postgres;',
    '              grant usage on schema auth,cron,net,vault to postgres;',
    '              do $owners$ declare item record; begin',
    "                for item in select c.oid::regclass as object_name, c.relkind from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('private','public') and c.relkind in ('r','p','v','m') and not exists (select 1 from pg_depend d where d.classid='pg_class'::regclass and d.objid=c.oid and d.deptype='e') loop",
    "                  execute format('alter %s %s owner to postgres', case item.relkind when 'v' then 'view' when 'm' then 'materialized view' else 'table' end,item.object_name);",
    '                end loop;',
    "                for item in select p.oid::regprocedure as object_name from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('private','public') and pg_get_userbyid(p.proowner) <> 'chat_receipt_writer' and p.prokind='f' and not exists (select 1 from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e') loop",
    "                  execute format('alter function %s owner to postgres',item.object_name);",
    '                end loop;',
    '              end $owners$;',
    '              alter table storage.objects owner to supabase_storage_admin;',
    '              alter table realtime.messages owner to supabase_realtime_admin;',
    '              grant usage on schema storage,realtime to postgres;',
    '              grant all on auth.users,auth.sessions,storage.buckets,storage.objects,realtime.messages to postgres;`, timeout: SQL_TIMEOUT_MS });',
    "            receipt.record.scope = 'local-nonsuperuser-managed-role-model-not-hosted';",
    '          }',
    '          step = name;',
    "          if (Date.now() > historyDeadline) throw new Error('Synthetic history replay exceeded its 25-minute admission deadline');",
    '          const migration = read(`supabase/migrations/${name}`);',
    "          const executionArgs = name >= '20261121090000' ? args.map((arg) => arg === 'supabase_admin' ? 'postgres' : arg) : args;",
  ].join('\n');
  return replaceRange(source, '        for (const name of chain) {',
    '          receipt.record.chain.push({ name, sha256: createHash(\'sha256\').update(migration).digest(\'hex\') });',
    (chain) => {
      let adapted = replaceOnce(chain, chainHeader, modeled, 'Chain header');
      adapted = adapted.replace(/command\(args, \{ input: (rollbackSql|transaction|migration), timeout: SQL_TIMEOUT_MS \}\);/g,
        'command(executionArgs, { input: $1, timeout: SQL_TIMEOUT_MS });');
      if ((adapted.match(/command\(executionArgs,/g) || []).length !== 3) {
        throw new Error('Chain anchor changed');
      }
      return adapted;
    }, 'Chain range');
}

module.exports = { adapt };

if (require.main === module) {
  const wrapper = path.join(__dirname, 'test-bmre-repaired-staging-baseline-local.cjs');
  let source = fs.readFileSync(wrapper, 'utf8');
  source = replaceOnce(source, 'compiled._compile(source, harness);',
    "source = require('./test-bmre-target-executor-probe-local.cjs').adapt(source);\ncompiled._compile(source, harness);", 'Wrapper');
  const compiled = new Module(wrapper, module);
  compiled.filename = wrapper;
  compiled.paths = Module._nodeModulePaths(__dirname);
  compiled._compile(source, wrapper);
}
