/* global __dirname */
// Schema-only local fixture; all Cron jobs and preference data are synthetic.
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

const harness = path.join(__dirname, 'test-chat-read-preference-local.cjs');
let source = fs.readFileSync(harness, 'utf8');
const anchor = "let source = readFileSync(harness, 'utf8');";
if (source.split(anchor).length !== 2) throw new Error('Preference fixture hook changed');
source = source.replace(anchor, `${anchor}
const startup = '-c unix_socket_directories=\${fixtureSocket} -c shared_preload_libraries=pg_net,pg_stat_statements';
if (source.split(startup).length !== 2) throw new Error('Postgres startup hook changed');
source = source.replace(startup, startup.replace('pg_net,pg_stat_statements', 'pg_cron,pg_net,pg_stat_statements') + ' -c cron.database_name=chat_m12_fixture -c cron.launch_active_jobs=off');
const catalogHook = "    psql(catalog, 'supabase_admin');";
if (source.split(catalogHook).length !== 2) throw new Error('Catalog hook changed');
source = source.replace(catalogHook, catalogHook + "\\n    psql('create extension pg_cron;', 'supabase_admin');");
const migrationHook = "      psql(read(\`supabase/migrations/\${name}.sql\`), owner);";
if (source.split(migrationHook).length !== 2) throw new Error('Migration hook changed');
source = source.replace(migrationHook, \`
      const bytes = read(\\\`supabase/migrations/\\\${name}.sql\\\`);
      let baseline;
      const query = (statement) => psql(statement, 'supabase_admin').trim();
      const jobs = () => JSON.parse(query("select coalesce(json_agg(row_to_json(j) order by jobid),'[]'::json) from cron.job j;"));
      if (name === '20261125234928_chat_read_preference_revision') {
        assert.equal(query("select to_regprocedure('cron.schedule(text,text,text)') is not null;"), 't');
        query("select cron.schedule('bmre-test-active','5 4 * * *','select 1'); select cron.schedule('bmre-test-inactive','10 4 * * *','select 2'); select cron.alter_job(jobid, active := false) from cron.job where jobname='bmre-test-inactive'; select cron.schedule('bmre-chat-preference-cleanup-v1','15 4 * * *','select 3');");
        for (const active of [true, false]) {
          if (!active) query("select cron.alter_job(jobid, active := false) from cron.job where jobname='bmre-chat-preference-cleanup-v1';");
          const before = jobs();
          assert.throws(() => psql('begin;\\\\n' + bytes + '\\\\ncommit;', owner), /chat_preference_cleanup_cron_name_conflict/);
          assert.deepEqual(jobs(), before);
          assert.equal(query("select to_regclass('private.chat_read_preference_revision_ledger') is null;"), 't');
        }
        query("select cron.unschedule(jobid) from cron.job where jobname='bmre-chat-preference-cleanup-v1';");
        baseline = jobs();
        assert.ok(baseline.some((job) => job.jobname === 'bmre-test-active' && job.active));
        assert.ok(baseline.some((job) => job.jobname === 'bmre-test-inactive' && !job.active));
      }
      psql(bytes, owner);
      if (baseline) {
        assert.deepEqual(jobs(), baseline);
        const grants = JSON.parse(query("select json_build_object('anon',has_function_privilege('anon','public.rpc_retry_chat_preference_cleanup_jobs()','EXECUTE'),'authenticated',has_function_privilege('authenticated','public.rpc_retry_chat_preference_cleanup_jobs()','EXECUTE'),'service',has_function_privilege('service_role','public.rpc_retry_chat_preference_cleanup_jobs()','EXECUTE'),'privateService',has_function_privilege('service_role','private.retry_chat_preference_cleanup_jobs()','EXECUTE'));"));
        assert.deepEqual(grants, {anon:false, authenticated:false, service:true, privateService:false});
        assert.equal(query("set role service_role; select set_config('request.jwt.claims',json_build_object('role','service_role')::text,false); select public.rpc_retry_chat_preference_cleanup_jobs();").split(/\\\\r?\\\\n/).at(-1), '0');
        assert.throws(() => query("set role service_role; select set_config('request.jwt.claims','{}',false); select public.rpc_retry_chat_preference_cleanup_jobs();"), /ACCOUNT_DELETION_SERVICE_REQUIRED/);
        console.log('PASS actual preference migration: real Cron, conflicts, job preservation and service-only manual retry');
      }
\`);
`);
const testModule = new Module(harness, module);
testModule.filename = harness;
testModule.paths = Module._nodeModulePaths(__dirname);
testModule._compile(source, harness);
