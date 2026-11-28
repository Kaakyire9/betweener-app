// Synthetic-only CLI startup probe. No hosted project or existing local stack.
// Deliberately suppress CLI output, which can include local development keys.
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { preparePlan } = require('./prepare-bmre-isolated-storage-stack.cjs');

const cli = path.resolve(__dirname, '..', 'node_modules', '@supabase', 'cli-windows-x64', 'bin', 'supabase.exe');
function run(file, args, timeout = 45000) {
  return new Promise(resolve => {
    let done = false;
    let timedOut = false;
    let terminationUnconfirmed = false;
    let output = '';
    const phases = new Set();
    const child = spawn(file, args, { windowsHide: true, stdio: ['ignore','pipe','pipe'] });
    let killWatchdog;
    const timer = setTimeout(() => {
      timedOut = true;
      // Kill the exact process tree, then wait for close before any cleanup.
      // If the OS does not confirm termination, deliberately skip cleanup.
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
        killer.on('error', () => child.kill());
        killer.on('close', code => { if (code !== 0) child.kill(); });
      } else child.kill('SIGKILL');
      killWatchdog = setTimeout(() => { terminationUnconfirmed = true; finish(false); }, 15000);
    }, timeout);
    function finish(ok) { if (done) return; done = true; clearTimeout(timer); clearTimeout(killWatchdog); resolve({ ok, timedOut, terminationUnconfirmed, output, phases: [...phases] }); }
    function observe(x, isStdout) {
      const chunk = x.toString();
      // Never print CLI output: it can contain generated keys and database URLs.
      if (/pulling|downloading|extracting/i.test(chunk)) phases.add('image download or extraction');
      if (/starting database|initiali[sz]ing database|applying migration/i.test(chunk)) phases.add('database initialization');
      if (/starting containers/i.test(chunk)) phases.add('container startup');
      if (/waiting for health|health check|healthcheck/i.test(chunk)) phases.add('health checks');
      if (/error|failed|fatal/i.test(chunk)) phases.add('error reported (details suppressed)');
      if (isStdout && file === 'docker' && output.length < 16384) output += chunk.slice(0, 16384-output.length);
    }
    child.stdout.on('data', x => observe(x, true));
    child.stderr.on('data', x => observe(x, false));
    child.on('error', () => { if (!timedOut) finish(false); });
    child.on('close', code => finish(!timedOut && code === 0));
  });
}

async function main() {
  let plan;
  let networkCreated = false;
  let mayHaveStarted = false;
  let cleanupSafe = true;
  try {
    plan = await preparePlan();
    if (!/^bmrestorage[a-f0-9]{16}$/.test(plan.projectId) || path.basename(plan.workdir) !== plan.projectId || plan.network !== `${plan.projectId}-network`) throw Error('scope');
    const existing = await run('docker',['ps','-a','--filter',`name=${plan.projectId}`,'--format','{{.Names}}']);
    if (existing.terminationUnconfirmed) { cleanupSafe = false; throw Error('preflight termination unconfirmed'); }
    if (!existing.ok || existing.output.trim()) throw Error('project preflight');
    const network = await run('docker',plan.commands.networkCreate.slice(1));
    if (network.terminationUnconfirmed) { cleanupSafe = false; throw Error('network creation termination unconfirmed'); }
    if (!network.ok) throw Error('isolated network');
    networkCreated = true;
    console.log('Isolated loopback network created; starting synthetic local project.');
    mayHaveStarted = true;
    const start = await run(cli,plan.commands.start.slice(1),180000);
    if (start.phases.length) console.log(`Sanitized progress: ${start.phases.join('; ')}.`);
    if (start.terminationUnconfirmed) { cleanupSafe = false; throw Error('CLI termination unconfirmed; cleanup withheld to avoid a startup race'); }
    if (!start.ok) throw Error(start.timedOut ? 'CLI start timed out' : 'CLI start failed (output suppressed)');
    console.log('PASS: isolated local CLI stack started; no Storage API identity or collision test yet.');
  } catch (error) { console.error(`FAIL: ${error.message}`); process.exitCode = 1; }
  finally {
    if (cleanupSafe && mayHaveStarted && plan) {
      const stop = await run(cli,plan.commands.stop.slice(1),90000);
      if (stop.terminationUnconfirmed) cleanupSafe = false;
      if (!stop.ok) { cleanupSafe = false; console.error(`CLEANUP FAILED: isolated project ${plan.projectId}`); process.exitCode = 1; }
      else console.log('Isolated local project stopped and its test volumes removed.');
    }
    if (cleanupSafe && networkCreated && plan) {
      const remove = await run('docker',plan.commands.networkRemove.slice(1));
      if (remove.terminationUnconfirmed) cleanupSafe = false;
      if (!remove.ok) { cleanupSafe = false; console.error(`CLEANUP FAILED: isolated network ${plan.network}`); process.exitCode = 1; }
      else console.log('Isolated network removed.');
    }
    if (cleanupSafe && plan) {
      // Only remove the newly-created, self-owned workdir, after verifying its
      // exact generated parent and name; never target the repository itself.
      const expectedRoot = path.resolve(__dirname, '..', '.tmp', 'bmre-isolated-cli');
      if (path.dirname(plan.workdir) === expectedRoot && path.basename(plan.workdir) === plan.projectId) {
        try { fs.rmSync(plan.workdir, { recursive: true }); }
        catch { console.error(`CLEANUP FAILED: isolated workdir ${plan.workdir}`); process.exitCode = 1; }
      } else { console.error('CLEANUP FAILED: unsafe workdir'); process.exitCode = 1; }
    }
    if (!cleanupSafe && plan) console.error(`MANUAL CLEANUP REQUIRED after checking process termination: ${plan.projectId}, ${plan.network}, ${plan.workdir}`);
  }
}
if (require.main === module) main();
module.exports = { run };
