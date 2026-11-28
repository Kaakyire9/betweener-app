// Generates an isolated local synthetic test project and reviewable commands.
// It does not call Docker, the Supabase CLI, or any network service.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { randomBytes } = require('node:crypto');

const PORTS = ['api', 'db', 'shadow', 'pooler', 'studio', 'smtp', 'analytics'];
const EXCLUDE = 'realtime,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor';

function makePlan(root, suffix, ports) {
  if (!/^[a-f0-9]{16}$/.test(suffix)) throw new Error('Invalid generated project suffix');
  if (!Array.isArray(ports) || ports.length !== PORTS.length || new Set(ports).size !== PORTS.length || ports.some(p => !Number.isInteger(p) || p < 1024 || p > 65535)) throw new Error('Invalid port allocation');
  const id = `bmrestorage${suffix}`;
  const dir = path.join(root, id);
  const network = `${id}-network`;
  const port = Object.fromEntries(PORTS.map((name, i) => [name, ports[i]]));
  return {
    projectId: id, workdir: dir, network, ports: port,
    note: 'Plan only. Ports are released after probing; recheck before starting. No network or containers are created.',
    commands: {
      networkCreate: ['docker', 'network', 'create', '--opt', 'com.docker.network.bridge.host_binding_ipv4=127.0.0.1', network],
      start: ['supabase', 'start', '--workdir', dir, '--network-id', network, '--exclude', EXCLUDE],
      stop: ['supabase', 'stop', '--workdir', dir, '--project-id', id, '--no-backup'],
      networkRemove: ['docker', 'network', 'rm', network],
    },
  };
}

function renderConfig(p) {
  const v = p.ports;
  return `project_id = "${p.projectId}"\n\n[api]\nenabled = true\nport = ${v.api}\n\n[db]\nport = ${v.db}\nshadow_port = ${v.shadow}\nmajor_version = 17\n\n[db.pooler]\nenabled = false\nport = ${v.pooler}\n\n[db.seed]\nenabled = false\n\n[realtime]\nenabled = false\n\n[studio]\nenabled = false\nport = ${v.studio}\n\n[local_smtp]\nenabled = false\nport = ${v.smtp}\n\n[storage]\nenabled = true\nfile_size_limit = "1MiB"\n\n[storage.vector]\nenabled = false\n\n[auth]\nenabled = true\nsite_url = "http://127.0.0.1:3000"\n\n[analytics]\nenabled = false\nport = ${v.analytics}\n\n[edge_runtime]\nenabled = false\n`;
}

// Hold all listeners at once so the returned ports are distinct; once closed,
// other processes may claim them. This is not a reservation for a future run.
async function availablePorts() {
  const servers = [];
  try {
    for (let index = 0; index < PORTS.length; index += 1) {
      const server = net.createServer();
      servers.push(server);
      await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    }
    return servers.map(server => server.address().port);
  } finally {
    await Promise.all(servers.filter(server => server.listening).map(server => new Promise(resolve => server.close(resolve))));
  }
}

async function preparePlan() {
  const root = path.resolve(__dirname, '..', '.tmp', 'bmre-isolated-cli');
  const plan = makePlan(root, randomBytes(8).toString('hex'), await availablePorts());
  fs.mkdirSync(root, { recursive: true });
  // Refuse a preexisting path; the directory and every child belong to this plan.
  fs.mkdirSync(plan.workdir);
  fs.mkdirSync(path.join(plan.workdir, 'supabase'));
  fs.mkdirSync(path.join(plan.workdir, 'supabase', 'migrations'));
  fs.writeFileSync(path.join(plan.workdir, 'supabase', 'config.toml'), renderConfig(plan), { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(path.join(plan.workdir, 'plan.json'), JSON.stringify(plan, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return plan;
}

if (require.main === module) preparePlan().then(plan => process.stdout.write(JSON.stringify(plan, null, 2) + '\n')).catch(() => { console.error('Unable to prepare isolated plan'); process.exitCode = 1; });
module.exports = { makePlan, renderConfig, availablePorts, preparePlan };
