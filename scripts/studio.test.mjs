import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { services, start, status, stop } from './studio.mjs';

async function fixture(t, source = `
  import { writeFileSync } from 'node:fs';
  process.on('SIGINT', () => {
    writeFileSync('closed.txt', 'graceful shutdown');
    process.exit(0);
  });
`) {
  const base = process.platform === 'win32' ? join(process.env.LOCALAPPDATA, 'Temp', 'opencode') : tmpdir();
  const directory = await mkdtemp(join(base, 'cv-studio-launcher-'));
  const service = { name: 'synthetic', cwd: directory, entry: join(directory, 'entry.mjs'), stateDir: join(directory, 'state') };
  await writeFile(service.entry, source);
  t.after(async () => {
    await stop(service);
    await rm(directory, { recursive: true, force: true });
  });
  return service;
}

test('service definitions cover UI and Telegram, not a separate Python or shared OpenCode daemon', () => {
  const definitions = services('synthetic-root', 'synthetic-state');
  assert.deepEqual(definitions.map(({ name }) => name), ['preview', 'telegram']);
  assert.deepEqual(definitions[1].execArgv, ['--experimental-sqlite']);
});

test('background startup, repeated on/off, authenticated control, and graceful shutdown', async (t) => {
  const service = await fixture(t);
  assert.equal((await status(service)).status, 'off');
  assert.equal(await start(service), true);
  const first = await status(service);
  assert.equal(first.status, 'running');
  assert.equal(await start(service), false);
  assert.equal((await status(service)).pid, first.pid);

  const state = JSON.parse(await readFile(join(service.stateDir, 'synthetic.json'), 'utf8'));
  const unauthenticated = await fetch(`http://127.0.0.1:${state.port}/`, { method: 'POST' });
  assert.equal(unauthenticated.status, 403);
  assert.equal((await status(service)).status, 'running');

  await stop(service);
  assert.equal((await status(service)).status, 'off');
  assert.equal(await readFile(join(service.cwd, 'closed.txt'), 'utf8'), 'graceful shutdown');
  await stop(service);
  assert.equal(await start(service), true);
  assert.notEqual((await status(service)).pid, first.pid);
});

test('startup errors are reported and leave logs, not a running service', async (t) => {
  const service = await fixture(t, `throw new Error('synthetic startup failure');`);
  await assert.rejects(start(service), /startup exited/);
  assert.equal((await status(service)).status, 'off');
  assert.match(await readFile(join(service.stateDir, 'synthetic.log'), 'utf8'), /synthetic startup failure/);
});

test('startup timeout stops an initializing service without killing by PID', async (t) => {
  const service = await fixture(t, `await new Promise(() => {});`);
  await assert.rejects(start(service, 500), /startup timed out/);
  for (let i = 0; i < 50 && (await status(service)).status !== 'off'; i++) await delay(100);
  assert.equal((await status(service)).status, 'off');
});

test('stale PID records are cleaned without deleting unrelated files', async (t) => {
  const service = await fixture(t);
  await mkdir(service.stateDir);
  await writeFile(join(service.stateDir, 'synthetic.json'), JSON.stringify({ pid: 2147483647 }));
  await writeFile(join(service.stateDir, 'keep.txt'), 'saved data');
  await stop(service);
  assert.equal(existsSync(join(service.stateDir, 'synthetic.json')), false);
  assert.equal(await readFile(join(service.stateDir, 'keep.txt'), 'utf8'), 'saved data');
  assert.equal(await start(service), true);
});

test('an unreachable live PID is neither killed nor duplicated', async (t) => {
  const service = await fixture(t);
  await mkdir(service.stateDir);
  const stateFile = join(service.stateDir, 'synthetic.json');
  await writeFile(stateFile, JSON.stringify({ pid: process.pid, port: 0, token: 'not-a-real-control-token' }));
  // Cleanup removes only this synthetic record, never the live process it names.
  try {
    assert.equal((await status(service)).status, 'unreachable');
    await assert.rejects(start(service), /refusing to start a duplicate/);
    await assert.rejects(stop(service), /no process was killed/);
    assert.equal(existsSync(stateFile), true);
  } finally {
    await rm(stateFile);
  }
});

test('simultaneous startup attempts never create two workers', async (t) => {
  const service = await fixture(t);
  const results = await Promise.allSettled([start(service), start(service)]);
  assert.equal(results.filter((result) => result.status === 'fulfilled' && result.value === true).length, 1);
  assert.equal((await status(service)).status, 'running');
});

test('real Preview entry refuses an occupied port without disturbing its owner', async (t) => {
  const occupied = createServer((req, res) => res.end('unrelated server'));
  const listening = await new Promise((resolve) => {
    occupied.once('error', () => resolve(false));
    occupied.listen(5173, '127.0.0.1', () => resolve(true));
  });
  if (!listening) return t.skip('Port 5173 is already used; do not touch its owner.');
  t.after(() => new Promise((resolve) => occupied.close(resolve)));
  const service = await fixture(t);
  service.entry = fileURLToPath(new URL('./preview.mjs', import.meta.url));
  await assert.rejects(start(service), /startup exited/);
  assert.equal((await status(service)).status, 'off');
  assert.equal(await (await fetch('http://127.0.0.1:5173/')).text(), 'unrelated server');
});
