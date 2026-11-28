// Synthetic-only Storage API rehearsal. Creates and removes only uniquely named
// disposable Docker resources; never connects to the Betweener local stack.
const { randomBytes, createHmac, createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');

const suffix = randomBytes(8).toString('hex');
const network = `bmre-api-${suffix}`;
const db = `${network}-db`;
const storage = `${network}-storage`;
const password = randomBytes(24).toString('hex');
const secret = randomBytes(48).toString('hex');
const roles = { admin: 'service_role', worker: 'bmre_drill_writer' };
const original = Buffer.from('synthetic original for storage collision\n');
const replacement = Buffer.from('synthetic replacement must not overwrite\n');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const jwt = role => {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const msg = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ role, exp: Math.floor(Date.now() / 1000) + 300 })}`;
  return `${msg}.${createHmac('sha256', secret).update(msg).digest('base64url')}`;
};
const adminToken = jwt(roles.admin);
const workerToken = jwt(roles.worker);
const anonToken = jwt('anon');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function docker(args, input) {
  try { return execFileSync('docker', args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 45000, windowsHide: true }).trim(); }
  catch (error) {
    const detail = String(error.stderr || '').replaceAll(secret, '[secret]').replaceAll(password, '[password]').replaceAll(adminToken, '[token]').replaceAll(workerToken, '[token]').replaceAll(anonToken, '[token]').replace(/postgres(?:ql)?:\/\/\S+/g, '[database URI]').replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[token]').slice(0, 800);
    throw new Error(`Docker operation failed${detail ? `: ${detail}` : ''}`);
  }
}
function sql(query) {
  return docker(['exec', '-i', '-e', `PGPASSWORD=${password}`, db, 'psql', '-h', '127.0.0.1', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-v', 'ON_ERROR_STOP=1', '-tA'], query);
}
async function main() {
  const created = [];
  let stage = 'preflight';
  try {
    const endpoint = docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
    if (!/^(?:npipe:\/\/\/\/\.\/pipe\/docker(?:DesktopLinuxEngine|_engine)|unix:\/\/\/var\/run\/docker\.sock)$/.test(endpoint)) throw new Error('Unexpected Docker host');
    docker(['network', 'create', '--internal', network]); created.push(['network', network]);
    stage = 'postgres-start';
    docker(['run','-d','--pull=never','--rm','--network',network,'--name',db,'--tmpfs','/var/lib/postgresql/data','-e',`POSTGRES_PASSWORD=${password}`,'-e','POSTGRES_DB=postgres','public.ecr.aws/supabase/postgres:17.6.1.003','postgres','-D','/etc/postgresql','-c','log_connections=on','-c','log_statement=all','-c','log_line_prefix=%m [%p] user=%u,db=%d,app=%a ']);
    created.push(['container', db]);
    let ready = false;
    // The image temporarily starts PostgreSQL while its initialization scripts
    // continue to alter schemas, roles, and passwords. Wait for completion,
    // not the temporary server's first successful connection.
    for (let i=0;i<180;i++) {
      try {
        if (docker(['logs', db]).includes('PostgreSQL init process complete; ready for start up.')) {
          sql('select 1;'); ready=true; break;
        }
      } catch {}
      await delay(1000);
    }
    if (!ready) throw new Error('Database readiness timeout');
    stage = 'postgres-bootstrap';
    // The disposable database logs connection identities and failed SQL without
    // disclosing any generated password or token. This identifies the actual
    // principal used by Storage migrations rather than assuming DATABASE_URL's
    // role remains effective after connection setup.
    sql(`DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF; IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF; IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF; IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='authenticator') THEN CREATE ROLE authenticator LOGIN NOINHERIT; END IF; END $$; CREATE ROLE bmre_drill_writer NOLOGIN NOINHERIT; GRANT bmre_drill_writer TO authenticator;`);
    console.log(`Synthetic database preflight: ${sql("SELECT session_user, current_user, current_setting('role'), has_schema_privilege(current_user, 'storage', 'CREATE'), has_schema_privilege(current_user, 'storage', 'USAGE');")}`);
    console.log(`Synthetic migration tables: ${sql("SELECT n.nspname, c.relname, c.relkind, pg_get_userbyid(c.relowner) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relname='migrations';")}`);
    stage = 'storage-start';
    docker(['run','-d','--pull=never','--network',network,'--name',storage,'--tmpfs','/mnt','-e','SERVER_PORT=5000','-e',`AUTH_JWT_SECRET=${secret}`,'-e','AUTH_JWT_ALGORITHM=HS256','-e',`ANON_KEY=${anonToken}`,'-e',`SERVICE_KEY=${adminToken}`,'-e',`DATABASE_URL=postgres://supabase_admin:${password}@${db}:5432/postgres`,'-e','STORAGE_BACKEND=file','-e','FILE_STORAGE_BACKEND_PATH=/mnt','-e','GLOBAL_S3_BUCKET=synthetic','-e','STORAGE_S3_REGION=us-east-1','-e','TENANT_ID=synthetic','-e','UPLOAD_FILE_SIZE_LIMIT=1048576','-e','FILE_SIZE_LIMIT=1048576','-e','IMAGE_TRANSFORMATION_ENABLED=false','public.ecr.aws/supabase/storage-api:v1.69.0']);
    created.push(['container', storage]);
    // No host port or outbound connection: this subprocess can reach only its
    // own container's loopback endpoint. Synthetic tokens travel via stdin.
    const client = `let s='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>s+=c);process.stdin.on('end',async()=>{try{const q=JSON.parse(s);const r=await fetch('http://127.0.0.1:5000'+q.path,{method:q.method,headers:q.headers,body:q.body?Buffer.from(q.body,'base64'):undefined,signal:AbortSignal.timeout(10000)});const b=Buffer.from(await r.arrayBuffer());if(b.length>8192)throw Error('response too large');process.stdout.write(JSON.stringify({status:r.status,body:b.toString('base64')}))}catch{process.exitCode=1}})`;
    const request = async (path, token, options={}) => {
      const payload = JSON.stringify({path,method:options.method || 'GET',headers:{...(token ? {authorization:`Bearer ${token}`} : {}),...options.headers},body: options.body ? Buffer.from(options.body).toString('base64') : null});
      const data = JSON.parse(docker(['exec','-i',storage,'node','-e',client],payload));
      return { status:data.status, ok:data.status>=200&&data.status<300, arrayBuffer:async()=>Buffer.from(data.body,'base64') };
    };
    stage = 'storage-readiness';
    ready = false;
    // Docker Desktop can take several minutes to load this image on a busy host.
    // Bound elapsed time as well as each probe; all resources remain isolated.
    const readinessDeadline = Date.now() + 180000;
    while (Date.now() < readinessDeadline) {
      try { const r=await request('/status'); if(r.status===200){ready=true;break;} } catch {}
      if (docker(['inspect', '--format', '{{.State.Running}}', storage]) !== 'true') break;
      await delay(1000);
    }
    if (!ready) {
      const postFailureProbe = sql("SELECT session_user, current_user, current_database(), current_setting('role'), has_schema_privilege(current_user, 'storage', 'CREATE'), has_schema_privilege(current_user, 'storage', 'USAGE'), COALESCE((SELECT c.relkind::text FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='storage' AND c.relname='migrations'), 'missing');");
      const dbLogResult = spawnSync('docker', ['logs', '--tail', '100', db], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
      const databaseEvidence = `${dbLogResult.stdout || ''}\n${dbLogResult.stderr || ''}`.split(/\r?\n/)
        .filter(line => /connection authenticated|permission denied for schema storage|statement:.*(?:role|schema)|STATEMENT:/i.test(line))
        .map(line => line.replaceAll(password, '[password]').replaceAll(secret, '[secret]'))
        .slice(-12).join('\n');
      const result = spawnSync('docker', ['logs', '--tail', '25', storage], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
      const logs = `${result.stdout || ''}\n${result.stderr || ''}`.replaceAll(secret, '[secret]').replaceAll(password, '[password]').replaceAll(adminToken, '[token]').replaceAll(workerToken, '[token]').replaceAll(anonToken, '[token]').replace(/postgres(?:ql)?:\/\/\S+/g, '[database URI]').replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[token]').slice(-1800);
      throw new Error(`Storage readiness timeout; post-failure probe: ${postFailureProbe}; synthetic container logs: ${logs || '(empty)'}; database identity evidence: ${databaseEvidence || '(none)'}`);
    }
    stage = 'policies';
    sql(`GRANT USAGE ON SCHEMA storage TO bmre_drill_writer; GRANT SELECT, INSERT ON storage.objects TO bmre_drill_writer; CREATE POLICY bmre_allow ON storage.objects FOR ALL TO bmre_drill_writer USING (bucket_id='synthetic-drill' AND name IN ('occupied.txt','control.txt')) WITH CHECK (bucket_id='synthetic-drill' AND name IN ('occupied.txt','control.txt')); CREATE POLICY bmre_fence ON storage.objects AS RESTRICTIVE FOR ALL TO bmre_drill_writer USING (bucket_id='synthetic-drill' AND name IN ('occupied.txt','control.txt')) WITH CHECK (bucket_id='synthetic-drill' AND name IN ('occupied.txt','control.txt'));`);
    stage = 'fixtures';
    let r = await request('/bucket',adminToken,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:'synthetic-drill',name:'synthetic-drill',public:false})});
    if(!r.ok) throw new Error(`bucket status ${r.status}`);
    const upload=(name,token,data)=>request(`/object/synthetic-drill/${name}`,token,{method:'POST',headers:{'content-type':'text/plain','x-upsert':'false'},body:data});
    r=await upload('occupied.txt',adminToken,original); if(!r.ok)throw new Error(`fixture status ${r.status}`);
    r=await upload('outside.txt',adminToken,original); if(!r.ok)throw new Error(`outside fixture status ${r.status}`);
    r=await request('/bucket',adminToken,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:'synthetic-other',name:'synthetic-other',public:false})});
    if(!r.ok) throw new Error(`other bucket status ${r.status}`);
    r=await request('/object/synthetic-other/occupied.txt',adminToken,{method:'POST',headers:{'content-type':'text/plain','x-upsert':'false'},body:original});
    if(!r.ok) throw new Error(`other fixture status ${r.status}`);
    const read = (bucket,name,token) => request(`/object/authenticated/${bucket}/${name}`,token);
    stage='original-before';
    r=await read('synthetic-drill','occupied.txt',workerToken); if(!r.ok || hash(Buffer.from(await r.arrayBuffer()))!==hash(original)) throw new Error('Initial readback mismatch');
    stage='control-upload';
    r=await upload('control.txt',workerToken,replacement); if(!r.ok)throw new Error(`control status ${r.status}`);
    r=await read('synthetic-drill','control.txt',workerToken); if(!r.ok || hash(Buffer.from(await r.arrayBuffer()))!==hash(replacement)) throw new Error('Control readback mismatch');
    stage='collision';
    r=await upload('occupied.txt',workerToken,replacement);
    const collisionBody=JSON.parse(Buffer.from(await r.arrayBuffer()).toString('utf8'));
    if (![400,409].includes(r.status) || !/already exists|duplicate|resource exists/i.test(`${collisionBody.error || ''} ${collisionBody.message || ''}`)) throw new Error(`collision was not an identifiable duplicate rejection (status ${r.status})`);
    stage='forbidden-update';
    r=await request('/object/synthetic-drill/occupied.txt',workerToken,{method:'POST',headers:{'content-type':'text/plain','x-upsert':'true'},body:replacement});
    if(r.ok)throw new Error('Upsert unexpectedly succeeded');
    r=await request('/object/synthetic-drill',workerToken,{method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({prefixes:['occupied.txt']})});
    if(r.ok)throw new Error('Delete unexpectedly succeeded');
    stage='readback';
    r=await read('synthetic-drill','occupied.txt',workerToken); if(!r.ok || hash(Buffer.from(await r.arrayBuffer()))!==hash(original)) throw new Error('Readback mismatch');
    stage='negative-scope';
    r=await upload('outside.txt',workerToken,replacement); if(r.ok)throw new Error('Outside upload unexpectedly succeeded');
    r=await read('synthetic-drill','outside.txt',workerToken); if(r.ok)throw new Error('Outside read unexpectedly succeeded');
    r=await read('synthetic-other','occupied.txt',workerToken); if(r.ok)throw new Error('Other bucket read unexpectedly succeeded');
    r=await request('/object/synthetic-other/new.txt',workerToken,{method:'POST',headers:{'content-type':'text/plain','x-upsert':'false'},body:replacement}); if(r.ok)throw new Error('Other bucket upload unexpectedly succeeded');
    r=await read('synthetic-drill','occupied.txt',anonToken); if(r.ok)throw new Error('Anonymous read unexpectedly succeeded');
    console.log('PASS: scoped synthetic create and read, duplicate rejection, original byte readback, and outside-path, other-bucket, anonymous, upsert and delete denials');
  } catch(error) { console.error(`FAIL stage=${stage}: ${error.message}`); process.exitCode=1; }
  finally {
    for (const [kind,name] of created.reverse()) {
      try { docker(kind==='container'?['rm','-f',name]:['network','rm',name]); }
      catch { console.error(`CLEANUP FAILED: ${kind} ${name}`); process.exitCode=1; }
    }
  }
}
main();
