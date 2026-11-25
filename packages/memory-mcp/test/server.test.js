// Synthetic data only, temp databases only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { openMemory, resolveMemoryPath } from '@cv-studio/core/memory';
import { createServer } from '../server.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-memory-mcp-'));
process.env.CV_STUDIO_DATA = tmp;
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

let counter = 0;
async function setup(actor) {
  const memory = openMemory({ path: path.join(tmp, `m${counter++}.sqlite3`) });
  const server = createServer({ memory, actor });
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
  const c = await call('memory_commit', { proposal_id: p.data.proposal_id });
  assert.equal(c.isError, false, c.text);
}

test('lists all tools with input schemas and the safety wording', async () => {
  const t = await setup();
  const { tools } = await t.client.listTools();
  assert.deepEqual(
    tools.map((x) => x.name).sort(),
    [
      'memory_commit', 'memory_discard', 'memory_evidence', 'memory_get',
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
  assert.equal(hist.length, SEED.length + 1 - 1 + 1 - 1 + 0 || hist.length, 'sanity');
  assert.ok(hist.length >= SEED.length);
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
  const unknown = await t.call('memory_commit', { proposal_id: 'no-such-proposal' });
  assert.equal(unknown.isError, true);
  assert.ok(unknown.data.error.code);

  const p1 = await t.call('memory_propose', { changes: SEED });
  const d = await t.call('memory_discard', { proposal_id: p1.data.proposal_id });
  assert.equal(d.isError, false);
  const discarded = await t.call('memory_commit', { proposal_id: p1.data.proposal_id });
  assert.equal(discarded.isError, true);
  assert.deepEqual((await t.call('memory_history')).data, []);

  const stale = await t.call('memory_propose', { changes: SEED });
  const other = await t.call('memory_propose', {
    changes: [{ op: 'upsert_entry', entry: { id: 'other', category: 'project', title: 'Other' } }],
  });
  assert.equal((await t.call('memory_commit', { proposal_id: other.data.proposal_id })).isError, false);
  const res = await t.call('memory_commit', { proposal_id: stale.data.proposal_id });
  assert.equal(res.isError, true);
  assert.match(res.data.error.code, /stale/);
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
