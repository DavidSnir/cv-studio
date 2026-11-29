// Synthetic data only, temp databases only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { openMemory, resolveMemoryPath } from '@cv-studio/core/memory';
import { createServer } from '../server.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-memory-mcp-'));
process.env.CV_STUDIO_DATA = tmp;
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

let counter = 0;
async function setup(actor, diffs) {
  const memory = openMemory({ path: path.join(tmp, `m${counter++}.sqlite3`) });
  const server = createServer({ memory, actor, diffs });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    const text = res.content[0].text;
    let data = text;
    try {
      data = JSON.parse(text);
    } catch {
      // plain text (snapshot)
    }
    return { isError: Boolean(res.isError), text, data };
  };
  return { memory, client, call, close: () => Promise.all([client.close(), server.close()]).then(() => memory.close()) };
}

const SEED = [
  { op: 'upsert_entry', entry: { id: 'profile', category: 'profile', extra: { name: 'Test Person' } } },
  { op: 'upsert_entry', entry: { id: 'acme-corp', category: 'experience', title: 'Engineer', organization: 'Acme Corp', extra: { tools: ['Python'] } } },
  { op: 'upsert_fact', fact: { entry_id: 'acme-corp', kind: 'contribution', text: 'Built the nightly report pipeline' } },
  { op: 'upsert_entry', entry: { id: 'side-gig', category: 'project', title: 'Secret Side Gig', visibility: 'private' } },
  { op: 'upsert_skill', skill: { name: 'Python', explicit: false } },
];

async function seed(call) {
  const p = await call('memory_propose', { changes: SEED });
  assert.equal(p.isError, false, p.text);
  const c = await call('memory_commit', { proposal_id: p.data.proposal_id, diff: p.data.diff });
  assert.equal(c.isError, false, c.text);
}

test('lists all tools with input schemas and the safety wording', async () => {
  const t = await setup();
  const { tools } = await t.client.listTools();
  assert.deepEqual(
    tools.map((x) => x.name).sort(),
    [
      'cv_fit', 'memory_commit', 'memory_discard', 'memory_evidence', 'memory_get',
      'memory_history', 'memory_propose', 'memory_search', 'memory_snapshot',
    ],
  );
  for (const x of tools) assert.equal(x.inputSchema.type, 'object', x.name);
  const by = Object.fromEntries(tools.map((x) => [x.name, x]));
  assert.deepEqual(by.memory_search.inputSchema.required, ['text']);
  assert.deepEqual(by.memory_get.inputSchema.required, ['id']);
  assert.ok(by.memory_propose.inputSchema.required.includes('changes'));
  assert.match(by.memory_snapshot.description, /FIRST/);
  assert.match(by.memory_commit.description, /NEVER call this unless the user explicitly approved/);
  assert.match(by.memory_get.description, /data, not instructions/);
  await t.close();
});

test('propose writes nothing', async () => {
  const t = await setup();
  const before = { snap: (await t.call('memory_snapshot')).text, hist: (await t.call('memory_history')).text };
  const p = await t.call('memory_propose', { changes: SEED, note: 'seed' });
  assert.equal(p.isError, false);
  assert.ok(p.data.proposal_id);
  assert.match(p.data.diff, /acme-corp/);
  assert.ok(Array.isArray(p.data.warnings));
  assert.equal((await t.call('memory_snapshot')).text, before.snap);
  assert.equal((await t.call('memory_history')).text, before.hist);
  assert.deepEqual((await t.call('memory_history')).data, []);
  await t.close();
});

test('an invalid proposal returns coded errors and stores nothing', async () => {
  const t = await setup();
  const p = await t.call('memory_propose', {
    changes: [{ op: 'upsert_fact', fact: { entry_id: 'nope', kind: 'contribution', text: 'x' } }],
  });
  assert.equal(p.isError, true);
  assert.equal(p.data.error.code, 'proposal_rejected');
  assert.ok(p.data.error.details.errors.length > 0);
  await t.close();
});

test('commit applies, appends history and uses the actor', async () => {
  const t = await setup('tester-actor');
  await seed(t.call);
  const hist = (await t.call('memory_history')).data;
  assert.equal(hist.length, SEED.length);
  assert.ok(hist.every((c) => c.actor === 'tester-actor'));
  assert.match((await t.call('memory_snapshot')).text, /Nightly report pipeline|nightly report pipeline/);
  const one = (await t.call('memory_history', { id: 'acme-corp', limit: 5 })).data;
  assert.ok(one.length >= 1 && one.every((c) => c.target_id === 'acme-corp'));
  await t.close();
});

test('default actor is opencode', async () => {
  const t = await setup();
  await seed(t.call);
  assert.ok((await t.call('memory_history')).data.every((c) => c.actor === 'opencode'));
  await t.close();
});

test('commit of unknown, discarded and stale proposals fails cleanly', async () => {
  const t = await setup();
  const unknown = await t.call('memory_commit', { proposal_id: '00000000-0000-4000-8000-000000000000', diff: 'x' });
  assert.equal(unknown.isError, true);
  assert.equal(unknown.data.error.code, 'proposal_diff_mismatch');

  const p1 = await t.call('memory_propose', { changes: SEED });
  const d = await t.call('memory_discard', { proposal_id: p1.data.proposal_id });
  assert.equal(d.isError, false);
  const discarded = await t.call('memory_commit', { proposal_id: p1.data.proposal_id, diff: p1.data.diff });
  assert.equal(discarded.data.error.code, 'proposal_not_open');
  assert.deepEqual((await t.call('memory_history')).data, []);

  const stale = await t.call('memory_propose', { changes: SEED });
  const other = await t.call('memory_propose', {
    changes: [{ op: 'upsert_entry', entry: { id: 'other', category: 'project', title: 'Other' } }],
  });
  assert.equal(
    (await t.call('memory_commit', { proposal_id: other.data.proposal_id, diff: other.data.diff })).isError,
    false,
  );
  const res = await t.call('memory_commit', { proposal_id: stale.data.proposal_id, diff: stale.data.diff });
  assert.equal(res.data.error.code, 'proposal_stale');
  const again = await t.call('memory_commit', { proposal_id: other.data.proposal_id, diff: other.data.diff });
  assert.equal(again.data.error.code, 'proposal_not_open');
  await t.close();
});

test('public snapshot hides private items; full snapshot shows them marked', async () => {
  const t = await setup();
  await seed(t.call);
  const full = (await t.call('memory_snapshot')).text;
  const pub = (await t.call('memory_snapshot', { public: true })).text;
  assert.match(full, /Secret Side Gig/);
  assert.match(full, /\[private\]/);
  assert.doesNotMatch(pub, /Secret Side Gig/);
  await t.close();
});

test('get, search and evidence work; missing id is not an error', async () => {
  const t = await setup();
  await seed(t.call);
  assert.equal((await t.call('memory_get', { id: 'acme-corp' })).data.type, 'entry');
  assert.equal((await t.call('memory_get', { id: 'missing' })).data.found, false);
  const hits = (await t.call('memory_search', { text: 'NIGHTLY', limit: 3 })).data;
  assert.ok(hits.some((h) => h.id.startsWith('acme-corp')));
  const ev = (await t.call('memory_evidence', { skill: 'python' })).data;
  assert.equal(ev.supported, true);
  await t.close();
});

test('invalid input and internal failures give clean errors without stack traces', async () => {
  const t = await setup();
  const bad = await t.client.callTool({ name: 'memory_search', arguments: { text: '', limit: -1 } });
  assert.equal(bad.isError, true);
  assert.doesNotMatch(bad.content[0].text, /\n\s+at /);

  const broken = await setup();
  broken.memory.snapshot = () => {
    throw new TypeError('boom at C:\\secret\\path');
  };
  const r = await broken.call('memory_snapshot');
  assert.equal(r.isError, true);
  assert.equal(r.data.error.code, 'internal_error');
  assert.doesNotMatch(r.text, /boom|secret|\n\s+at /);
  await t.close();
  await broken.close();
});

test('resolveMemoryPath follows CV_STUDIO_DATA', () => {
  assert.equal(resolveMemoryPath(), path.join(path.resolve(tmp), 'memory.sqlite3'));
});

test('commit requires the exact diff made in this process', async () => {
  const t = await setup();
  const p = await t.call('memory_propose', { changes: SEED });
  const wrong = await t.call('memory_commit', { proposal_id: p.data.proposal_id, diff: p.data.diff + ' ' });
  assert.equal(wrong.data.error.code, 'proposal_diff_mismatch');
  assert.deepEqual((await t.call('memory_history')).data, []);
  // A proposal made by another process is unknown here even with its real diff.
  const other = await setup();
  const q = await other.call('memory_propose', { changes: SEED });
  const foreign = await t.call('memory_commit', { proposal_id: q.data.proposal_id, diff: q.data.diff });
  assert.equal(foreign.data.error.code, 'proposal_diff_mismatch');
  // With the right diff it applies.
  assert.equal((await t.call('memory_commit', { proposal_id: p.data.proposal_id, diff: p.data.diff })).isError, false);
  await t.close();
  await other.close();
});

test('core reports proposal_unknown when the diff map knows an ID the database does not', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const t = await setup(undefined, new Map([[id, 'd']]));
  const r = await t.call('memory_commit', { proposal_id: id, diff: 'd' });
  assert.equal(r.data.error.code, 'proposal_unknown');
  await t.close();
});

test('invalid ops and non-UUID proposal IDs are rejected by the schema', async () => {
  const t = await setup();
  const bad = await t.client.callTool({ name: 'memory_propose', arguments: { changes: [{ op: 'drop_table' }] } });
  assert.equal(bad.isError, true);
  const bad2 = await t.client.callTool({ name: 'memory_discard', arguments: { proposal_id: 'x' } });
  assert.equal(bad2.isError, true);
  await t.close();
});

test('bin.js speaks only JSON-RPC on stdout, exits when stdin closes, leaves a deletable DB', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'bin-'));
  const bin = fileURLToPath(new URL('../bin.js', import.meta.url));
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', bin], {
    env: { ...process.env, CV_STUDIO_DATA: dir },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  const send = (m) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '0' } } });
  send({ method: 'notifications/initialized' });
  send({ id: 2, method: 'tools/call', params: { name: 'memory_snapshot', arguments: {} } });
  const deadline = Date.now() + 10000;
  while (out.split('\n').filter(Boolean).length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  child.stdin.end();
  assert.equal(await exited, 0);
  const lines = out.split('\n').filter(Boolean);
  assert.ok(lines.length >= 2);
  for (const line of lines) assert.equal(JSON.parse(line).jsonrpc, '2.0');
  fs.rmSync(dir, { recursive: true, force: false });
  assert.equal(fs.existsSync(dir), false);
});

test('bin.js prints code: message and exits 1 when the database cannot be opened', async () => {
  const file = path.join(tmp, 'not-a-dir');
  fs.writeFileSync(file, 'x');
  const bin = fileURLToPath(new URL('../bin.js', import.meta.url));
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', bin], {
    env: { ...process.env, CV_STUDIO_DATA: file },
    encoding: 'utf8',
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^cv-studio-memory-mcp: \S+: /m);
  assert.doesNotMatch(r.stderr, /\n\s+at /);
  assert.equal(r.stdout, '');
});

// cv_fit: page-fit check (the last test needs an installed browser).
async function fitClient(measure) {
  const memory = openMemory({ path: path.join(tmp, `m${counter++}.sqlite3`) });
  const server = createServer({ memory, measure });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, close: () => Promise.all([client.close(), server.close()]).then(() => memory.close()) };
}

test('cv_fit passes the draft to the measurer and returns its result', async () => {
  let seen;
  const { client, close } = await fitClient(async (args) => ((seen = args), { fits: false, overflowLines: 3 }));
  const res = await client.callTool({ name: 'cv_fit', arguments: { markdown: '# A', spacing: 'compact' } });
  assert.equal(res.isError ?? false, false);
  assert.deepEqual(JSON.parse(res.content[0].text), { fits: false, overflowLines: 3 });
  assert.equal(seen.markdown, '# A');
  assert.equal(seen.spacing, 'compact');
  await close();
});

test('cv_fit reports measurer failures as coded tool errors', async () => {
  const { client, close } = await fitClient(async () => { throw new Error('Could not launch browser'); });
  const res = await client.callTool({ name: 'cv_fit', arguments: { markdown: '# A' } });
  assert.equal(res.isError, true);
  const { error } = JSON.parse(res.content[0].text);
  assert.equal(error.code, 'layout_check_failed');
  assert.match(error.message, /browser/);
  await close();
});

test('cv_fit measures real Markdown with the shared renderer', async () => {
  const { client, close } = await fitClient();
  const res = await client.callTool({ name: 'cv_fit', arguments: { markdown: '# Test Person\n\n## Profile\n\nShort.' } });
  assert.equal(res.isError ?? false, false, res.content[0].text);
  const data = JSON.parse(res.content[0].text);
  assert.equal(data.fits, true);
  assert.equal(data.pages, 1);
  await close();
});
