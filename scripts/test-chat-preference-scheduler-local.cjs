/* global __dirname */
// Network-disabled end-to-end synthetic history rehearsal using the actual
// preference migration and an enabled pg_cron installation. This wrapper
// adds synthetic job assertions; it does not access or mutate hosted state.
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

const harness = path.join(__dirname, 'test-bmre-repo-baseline-feasibility.cjs');
let source = fs.readFileSync(harness, 'utf8');
const target = `          const migration = read(\`supabase/migrations/\${name}\`);
          command(args, { input: migration, timeout: SQL_TIMEOUT_MS });
          receipt.record.chain.push`;
if (source.split(target).length !== 2) throw new Error('Synthetic chain insertion point changed');
source = source.replace(target, `          const migration = read(\`supabase/migrations/\${name}\`);
          let bmreJobsBefore;
          if (name === '20261125234928_chat_read_preference_revision.sql') {
            const sql = (input) => command([...args, '-A', '-t'], { input, timeout: SQL_TIMEOUT_MS }).trim();
            const jobs = () => JSON.parse(sql(\`select coalesce(json_agg(json_build_object(
              'id',jobid,'name',jobname,'schedule',schedule,'command',command,
              'database',database,'user',username,'active',active) order by jobid),'[]'::json) from cron.job;\`));
            assert.equal(sql(\"select to_regprocedure('cron.schedule(text,text,text)') is not null;\"), 't');
            sql(\"select cron.schedule('bmre-test-unrelated-active','5 4 * * *','select 1');\");
            sql(\"select cron.schedule('bmre-test-unrelated-inactive','10 4 * * *','select 2');\");
            sql(\"select cron.alter_job(job_id := jobid, active := false) from cron.job where jobname='bmre-test-unrelated-inactive';\");
            assert.ok(jobs().some((job) => job.name === 'bmre-test-unrelated-active' && job.active));
            assert.ok(jobs().some((job) => job.name === 'bmre-test-unrelated-inactive' && !job.active));
            sql(\"select cron.schedule('bmre-chat-preference-cleanup-v1','15 4 * * *','select 3');\");
            for (const active of [true, false]) {
              if (!active) sql(\"select cron.alter_job(job_id := jobid, active := false) from cron.job where jobname='bmre-chat-preference-cleanup-v1';\");
              const beforeConflict = jobs();
              assert.throws(() => command(args, { input: 'begin;\\n' + migration + '\\ncommit;', timeout: SQL_TIMEOUT_MS }),
                /chat_preference_cleanup_cron_name_conflict/);
              assert.deepEqual(jobs(), beforeConflict, 'conflict must not modify any cron job');
              assert.equal(sql(\"select to_regclass('private.chat_read_preference_revision_ledger') is null;\"), 't',
                'a conflict must not leave preference migration objects');
            }
            sql(\"select cron.unschedule(jobid) from cron.job where jobname='bmre-chat-preference-cleanup-v1';\");
            bmreJobsBefore = jobs();
          }
          command(args, { input: migration, timeout: SQL_TIMEOUT_MS });
          if (bmreJobsBefore) {
            const sql = (input) => command([...args, '-A', '-t'], { input, timeout: SQL_TIMEOUT_MS }).trim();
            const after = JSON.parse(sql(\`select coalesce(json_agg(json_build_object(
              'id',jobid,'name',jobname,'schedule',schedule,'command',command,
              'database',database,'user',username,'active',active) order by jobid),'[]'::json) from cron.job;\`));
            assert.deepEqual(after, bmreJobsBefore, 'actual migration must leave all cron jobs unchanged');
            const grants = JSON.parse(sql(\`select json_build_object(
              'anon',has_function_privilege('anon','public.rpc_retry_chat_preference_cleanup_jobs()','EXECUTE'),
              'authenticated',has_function_privilege('authenticated','public.rpc_retry_chat_preference_cleanup_jobs()','EXECUTE'),
              'service',has_function_privilege('service_role','public.rpc_retry_chat_preference_cleanup_jobs()','EXECUTE'),
              'privateService',has_function_privilege('service_role','private.retry_chat_preference_cleanup_jobs()','EXECUTE'));\`));
            assert.deepEqual(grants, { anon: false, authenticated: false, service: true, privateService: false });
            assert.equal(sql(\`set role service_role; select set_config('request.jwt.claims','{"role":"service_role"}',false);
              select public.rpc_retry_chat_preference_cleanup_jobs();\`).split(/\\r?\\n/).at(-1), '0',
              'the authorized service retry must execute without an owner session');
            assert.throws(() => sql(\`set role service_role; select set_config('request.jwt.claims','{}',false);
              select public.rpc_retry_chat_preference_cleanup_jobs();\`), /ACCOUNT_DELETION_SERVICE_REQUIRED/);
            console.log('PASS actual preference migration: cron available, unrelated active/inactive jobs unchanged, active/inactive name conflicts refuse without mutation, service-only manual retry works');
          }
          receipt.record.chain.push`);

if (!process.argv.includes('--history-chat')) process.argv.push('--history-chat');
const testModule = new Module(harness, module);
testModule.filename = harness;
testModule.paths = Module._nodeModulePaths(__dirname);
testModule._compile(source, harness);
