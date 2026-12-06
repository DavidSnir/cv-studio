import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const script = fileURLToPath(import.meta.url);
const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const stateDirectory = join(root, '.local', 'studio');

export function services(directory = root, stateDir = stateDirectory) {
  return [
    { name: 'preview', cwd: join(directory, 'cv-preview'), entry: join(directory, 'scripts', 'preview.mjs'), stateDir },
    { name: 'telegram', cwd: join(directory, 'telegram'), entry: join(directory, 'telegram', 'src', 'index.js'), stateDir,
      // The entry point awaits startup health checks and any scheduled catch-up digest.
      execArgv: ['--experimental-sqlite'], startupTimeout: 15 * 60_000 },
  ];
}

function paths(service) {
  return {
    state: join(service.stateDir, `${service.name}.json`),
    log: join(service.stateDir, `${service.name}.log`),
  };
}

function readState(service) {
  try { return JSON.parse(readFileSync(paths(service).state, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}

async function request(state, method = 'GET') {
  const response = await fetch(`http://127.0.0.1:${state.port}/`, {
    method,
    headers: { Authorization: `Bearer ${state.token}` },
    signal: AbortSignal.timeout(2000),
    redirect: 'error',
  });
  if (!response.ok) throw new Error('Control request rejected.');
  const result = await response.json();
  if (result.pid !== state.pid) throw new Error('Control process identity changed.');
  return result;
}

export async function status(service) {
  const state = readState(service);
  if (!state || !alive(state.pid)) return { status: 'off' };
  try { return await request(state); }
  catch { return { status: 'unreachable', pid: state.pid }; }
}

export async function start(service, timeout = service.startupTimeout ?? 60_000) {
  const current = await status(service);
  if (current.status !== 'off') {
    if (current.status === 'unreachable') throw new Error(`${service.name}: control is unreachable; refusing to start a duplicate.`);
    return false;
  }
  mkdirSync(service.stateDir, { recursive: true, mode: 0o700 });
  const previous = readState(service);
  if (previous && alive(previous.pid)) throw new Error(`${service.name}: another launcher is starting this service.`);
  if (previous) unlinkSync(paths(service).state);
  // Exclusive reservation prevents two launchers from starting the same service.
  const reservation = openSync(paths(service).state, 'wx', 0o600);
  writeFileSync(reservation, JSON.stringify({ pid: process.pid }));
  closeSync(reservation);
  const log = openSync(paths(service).log, 'a', 0o600);
  let child;
  try {
    child = fork(script, ['--worker', JSON.stringify(service)], {
      cwd: service.cwd,
      execArgv: service.execArgv || [],
      detached: true,
      windowsHide: true,
      stdio: ['ignore', log, log, 'ipc'],
    });
    await new Promise((resolveReady, reject) => {
      const timer = setTimeout(() => reject(new Error(`${service.name}: startup timed out; see ${paths(service).log}`)), timeout);
      const finish = (action, value) => { clearTimeout(timer); action(value); };
      child.once('error', (error) => finish(reject, error));
      child.once('exit', (code) => finish(reject, new Error(`${service.name}: startup exited (${code}); see ${paths(service).log}`)));
      child.on('message', (message) => {
        if (message === 'ready') finish(resolveReady);
      });
    });
    return true;
  } catch (error) {
    // Stop through the private channel, never by PID or process-name matching.
    if (child?.connected) child.send('stop');
    else if (!child || !alive(child.pid)) {
      const state = readState(service);
      if (state?.pid === process.pid) unlinkSync(paths(service).state);
    }
    throw error;
  } finally {
    closeSync(log);
    if (child?.connected) child.disconnect();
    child?.unref();
  }
}

export async function stop(service, timeout = 25_000) {
  const state = readState(service);
  if (!state) return;
  if (!alive(state.pid)) {
    unlinkSync(paths(service).state);
    return;
  }
  try { await request(state, 'POST'); }
  catch { throw new Error(`${service.name}: cannot verify the managed process; no process was killed.`); }
  const deadline = Date.now() + timeout;
  while (alive(state.pid) && readState(service)?.pid === state.pid) {
    if (Date.now() >= deadline) throw new Error(`${service.name}: shutdown timed out; see ${paths(service).log}`);
    await delay(100);
  }
}

// Node cannot launch npm's opencode.cmd shim, so the bot's own "opencode serve" start fails with ENOENT.
// The real executable's folder on PATH lets it start OpenCode itself (same fix as telegram/scripts/start-bot.ps1).
export function putOpenCodeOnPath(env = process.env) {
  if (!env.APPDATA) return false;
  const bin = join(env.APPDATA, 'npm', 'node_modules', '@opencode', 'cli', 'bin');
  if (!existsSync(join(bin, 'opencode.exe'))) return false;
  const key = Object.keys(env).find((name) => name.toLowerCase() === 'path') ?? 'PATH';
  env[key] = `${bin};${env[key] ?? ''}`;
  return true;
}

async function worker(service) {
  const token = randomBytes(32).toString('hex');
  let phase = 'starting';
  let stopping = false;
  function shutdown() {
    if (stopping) return;
    stopping = true;
    phase = 'stopping';
    console.log(`[${new Date().toISOString()}] Stopping ${service.name}.`);
    // Existing application handlers close the browser, Vite server, and store.
    setTimeout(() => process.exit(1), 20_000).unref();
    if (!process.emit('SIGINT')) process.exit(0);
  }
  const control = createServer((req, res) => {
    if (req.url !== '/' || req.headers.authorization !== `Bearer ${token}` || !['GET', 'POST'].includes(req.method)) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify({ pid: process.pid, status: phase }));
    if (req.method === 'POST') setImmediate(shutdown);
  });
  await new Promise((ready, reject) => {
    control.once('error', reject);
    control.listen(0, '127.0.0.1', ready);
  });
  const temporary = `${paths(service).state}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify({ pid: process.pid, port: control.address().port, token }), { mode: 0o600 });
  renameSync(temporary, paths(service).state);
  process.on('exit', () => {
    try { if (readState(service)?.pid === process.pid) unlinkSync(paths(service).state); }
    catch { /* A missing/replaced state file is not ours to remove. */ }
  });
  process.on('message', (message) => { if (message === 'stop') shutdown(); });
  console.log(`\n[${new Date().toISOString()}] Starting ${service.name}.`);
  if (service.name === 'telegram') putOpenCodeOnPath();
  await import(pathToFileURL(service.entry).href);
  if (process.exitCode) process.exit(process.exitCode);
  phase = 'running';
  process.send?.('ready');
}

async function preflight() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 14)) throw new Error('Node.js 22.14+ is required.');
  for (const path of ['cv-preview/node_modules/vite/dist/node/index.js', 'telegram/node_modules/grammy/package.json',
    'telegram/node_modules/@opencode/client/package.json', 'telegram/node_modules/croner/package.json',
    process.platform === 'win32' ? 'job-hub/.venv/Scripts/python.exe' : 'job-hub/.venv/bin/python']) {
    if (!existsSync(join(root, path))) throw new Error(`Missing ${path}. Complete README.md local setup first.`);
  }
  // Validate environment settings without connecting to Telegram or reading the profile.
  const { loadConfig } = await import('../telegram/src/config.js');
  loadConfig();
}

async function main(command) {
  if (!['on', 'off', 'restart', 'status'].includes(command)) throw new Error('Usage: node scripts/studio.mjs on|off|restart|status');
  const all = services();
  if (command === 'off' || command === 'restart') {
    const results = await Promise.allSettled([...all].reverse().map((service) => stop(service)));
    const failures = results.filter((result) => result.status === 'rejected');
    if (failures.length) throw new AggregateError(failures.map((result) => result.reason), failures.map((result) => result.reason.message).join('\n'));
  }
  if (command === 'on' || command === 'restart') {
    await preflight();
    const started = [];
    try {
      for (const service of all) if (await start(service)) started.push(service);
    } catch (error) {
      await Promise.allSettled(started.reverse().map((service) => stop(service)));
      throw error;
    }
  }
  for (const service of all) console.log(`${service.name}: ${(await status(service)).status} | log: ${paths(service).log}`);
  console.log(`CV Preview: http://127.0.0.1:${Number(process.env.CV_STUDIO_PORT) || 5173}/ (when running)`);
  console.log('Job Hub runs on demand inside these services; shared OpenCode is not stopped.');
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  try {
    if (process.argv[2] === '--worker') await worker(JSON.parse(process.argv[3]));
    else await main(process.argv[2]);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
