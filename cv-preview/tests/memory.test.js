import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, rm, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openMemory } from '@cv-studio/core/memory';
import { createInventoryLibrary } from '../server/inventory-library.js';
import { createMemoryGraphReader, createMemoryLibrary } from '../server/memory-library.js';
import { seedMemory } from './memory-fixture.js';

const headers = { 'X-CV-Studio': 'memory', 'Content-Type': 'application/json' };

async function fixture(context, { seed = true } = {}) {
  const temp = await mkdtemp(join(tmpdir(), 'cv-memory-test-'));
  const inventory = join(temp, 'inventory');
  await mkdir(inventory);
  await writeFile(join(inventory, 'projects.yaml'), '- id: yaml-example\n  title: From YAML\n');
  const path = join(temp, 'data', 'memory.sqlite3');
  if (seed) seedMemory(path);
  const memory = createMemoryLibrary(() => path);
  const inventoryLibrary = createInventoryLibrary(inventory, { memoryGraph: createMemoryGraphReader(() => path) });
  const next = (_request, response) => { response.writeHead(404); response.end(); };
  const server = createServer((request, response) => memory(request, response, () => inventoryLibrary(request, response, next)));
  context.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (route, options = {}) => fetch(`${base}/__cv-preview/memory${route}`, { headers, ...options });
  const post = (route, body) => call(route, { method: 'POST', headers: { ...headers, Origin: base }, body: JSON.stringify(body) });
  return {
    temp, path, base, call, post,
    inventory: (options = { headers: { 'X-CV-Studio': 'memory' } }) => fetch(`${base}/__cv-preview/inventory`, options),
    read: (work) => { const m = openMemory({ path }); try { return work(m); } finally { m.close(); } },
  };
}

test('graph comes from memory: typed links, skills, preferences; profile never included', async (context) => {
  const { inventory } = await fixture(context);
  const response = await inventory();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const graph = await response.json();
  assert.equal(graph.source, 'memory');
  assert.deepEqual(graph.nodes.map((node) => node.id), ['acme-corp', 'secret-project', 'widget-tool', 'python']);
  assert.equal(graph.nodes.find((node) => node.id === 'python').kind, 'skill');
  assert.equal(graph.nodes.find((node) => node.id === 'acme-corp').factCount, 2);
  assert.equal(graph.nodes.find((node) => node.id === 'secret-project').entry.visibility, 'private');
  assert.deepEqual(graph.edges.sort((a, b) => a.kind.localeCompare(b.kind)), [
    { source: 'widget-tool', target: 'acme-corp', kind: 'done_during' },
    { source: 'python', target: 'widget-tool', kind: 'demonstrates' },
  ].sort((a, b) => a.kind.localeCompare(b.kind)));
  assert.deepEqual(graph.preferences.map((preference) => preference.id), ['plain-wording']);
  assert(!JSON.stringify(graph).includes('Test Person'));
  assert(!JSON.stringify(graph).includes('profile'));
});

test('without a memory database the YAML reader answers and nothing is created', async (context) => {
  const { inventory, path, temp, post, call } = await fixture(context, { seed: false });
  const graph = await (await inventory()).json();
  assert.equal(graph.source, undefined);
  assert.deepEqual(graph.nodes.map((node) => node.id), ['yaml-example']);
  assert.equal(existsSync(path), false);
  assert.equal(existsSync(join(temp, 'data')), false);
  assert.equal((await post('/propose', { changes: [{ op: 'delete_fact', id: 'x.f1' }] })).status, 409);
  assert.equal((await call('/entry?id=acme-corp')).status, 409);
  assert.equal(existsSync(path), false);
  assert.deepEqual(await readdir(temp), ['inventory']);
});

test('entry details include facts and links but never source references', async (context) => {
  const { call } = await fixture(context);
  const response = await call('/entry?id=acme-corp');
  assert.equal(response.status, 200);
  const text = await response.text();
  assert(!text.includes('must-not-leave'));
  const detail = JSON.parse(text);
  assert.equal(detail.type, 'entry');
  assert.deepEqual(detail.facts.map((fact) => fact.id), ['acme-corp.f1', 'acme-corp.f2']);
  assert.equal(detail.links.in[0].type, 'done_during');
  assert.equal((await call('/entry?id=python')).status, 200);
  assert.equal((await call('/entry?id=profile')).status, 400);
  assert.equal((await call('/entry?id=missing-entry')).status, 404);
  assert.equal((await call('/entry?id=Bad_ID')).status, 400);
  assert.equal((await call('/entry?id=acme-corp&path=..')).status, 400);
  assert.equal((await call('/other')).status, 404);
});

test('propose changes nothing; commit applies it as cv-preview; discard drops it', async (context) => {
  const { post, read } = await fixture(context);
  const edit = { op: 'upsert_fact', fact: { id: 'acme-corp.f2', entry_id: 'acme-corp', kind: 'outcome', text: 'Cut report time sharply', personal: false, position: 1 } };
  const proposed = await post('/propose', { changes: [edit], note: 'Tighten wording' });
  assert.equal(proposed.status, 200);
  const proposal = await proposed.json();
  assert.equal(proposal.ok, true);
  assert(proposal.diff.includes('Cut report time sharply'));
  assert.equal(read((m) => m.get('acme-corp.f2').record.text), 'Cut report time');

  const discarded = await post('/discard', { proposal_id: proposal.id });
  assert.equal(discarded.status, 200);
  assert.equal(read((m) => m.get('acme-corp.f2').record.text), 'Cut report time');
  assert.equal((await post('/commit', { proposal_id: proposal.id })).status, 403, 'a discarded proposal is no longer issued');

  const second = await (await post('/propose', { changes: [edit] })).json();
  const committed = await post('/commit', { proposal_id: second.id });
  assert.equal(committed.status, 200);
  assert.equal((await committed.json()).changeIds.length, 1);
  assert.equal(read((m) => m.get('acme-corp.f2').record.text), 'Cut report time sharply');
  assert.equal(read((m) => m.history({ limit: 1 })[0].actor), 'cv-preview');
  assert.equal((await post('/commit', { proposal_id: 'not-a-known-proposal' })).status, 403);
});

test('rejected proposals return the module errors; stale proposals cannot be committed', async (context) => {
  const { post, read } = await fixture(context);
  const before = read((m) => m.history({ limit: 1000 }).length);
  const rejected = await post('/propose', { changes: [{ op: 'add_link', link: { from_id: 'acme-corp', to_id: 'nowhere', type: 'related' } }] });
  assert.equal(rejected.status, 422);
  const body = await rejected.json();
  assert.equal(body.ok, false);
  assert(body.errors.length > 0);
  assert.equal(read((m) => m.history({ limit: 1000 }).length), before);

  const first = await (await post('/propose', { changes: [{ op: 'add_link', link: { from_id: 'widget-tool', to_id: 'acme-corp', type: 'related' } }] })).json();
  const other = await (await post('/propose', { changes: [{ op: 'upsert_preference', preference: { id: 'short-bullets', rule: 'Keep bullets short', scope: 'style', active: true } }] })).json();
  assert.equal((await post('/commit', { proposal_id: other.id })).status, 200);
  const stale = await post('/commit', { proposal_id: first.id });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, 'proposal_stale');
});

test('guards: loopback host, same origin, CSRF header, JSON only, bounded body, uniform errors', async (context) => {
  const { call, post, base } = await fixture(context);
  const change = JSON.stringify({ changes: [{ op: 'delete_fact', id: 'acme-corp.f2' }] });
  assert.equal((await fetch(`${base}/__cv-preview/memory/entry?id=acme-corp`)).status, 403);
  assert.equal((await call('/entry?id=acme-corp', { headers: { ...headers, Origin: 'https://untrusted.example' } })).status, 403);
  assert.equal((await call('/entry?id=acme-corp', { headers: { ...headers, 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await call('/propose', { method: 'POST', headers, body: change })).status, 403, 'POST needs a same-origin Origin');
  assert.equal((await call('/propose', { method: 'POST', headers: { ...headers, Origin: 'https://untrusted.example' }, body: change })).status, 403);
  assert.equal((await call('/propose', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: change })).status, 403);
  assert.equal((await call('/propose', { method: 'POST', headers: { 'X-CV-Studio': 'memory', 'Content-Type': 'text/plain', Origin: base }, body: change })).status, 415);
  assert.equal((await call('/propose', { method: 'PUT', headers: { ...headers, Origin: base }, body: change })).status, 405);
  assert.equal((await post('/propose', { changes: [], note: 1 })).status, 400);
  assert.equal((await post('/propose', { changes: [{ op: 'delete_fact', id: 'x.f1' }], extra: true })).status, 400);
  assert.equal((await post('/propose', { changes: [{ op: 'delete_fact', id: 'x.f1' }], note: 'x'.repeat(501) })).status, 400);
  assert.equal((await post('/commit', { proposal_id: '../etc' })).status, 400);
  assert.equal((await post('/propose', { changes: new Array(51).fill({ op: 'delete_fact', id: 'x.f1' }) })).status, 400);
  const huge = await post('/propose', { changes: [{ op: 'delete_fact', id: 'x'.repeat(300 * 1024) }] });
  assert.equal(huge.status, 413);
  const bad = await call('/propose', { method: 'POST', headers: { ...headers, Origin: base }, body: '{broken' });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys(await bad.json()).sort(), ['code', 'error']);
  assert.equal((await post('/nothing', {})).status, 404);
});

test('rejects a non-loopback Host header', async (context) => {
  const { base } = await fixture(context);
  const url = new URL(base);
  const status = await new Promise((resolve, reject) => {
    const request = httpRequest({ host: url.hostname, port: url.port, path: '/__cv-preview/memory/entry?id=acme-corp', headers: { ...headers, Host: 'attacker.example' } }, (response) => { response.resume(); resolve(response.statusCode); });
    request.on('error', reject);
    request.end();
  });
  assert.equal(status, 403);
});

test('the inventory endpoint applies the memory guard when it serves memory, and not for YAML', async (context) => {
  const { inventory, base } = await fixture(context);
  assert.equal((await inventory({})).status, 403, 'missing X-CV-Studio header');
  assert.equal((await inventory({ headers: { 'X-CV-Studio': 'memory', Origin: 'https://untrusted.example' } })).status, 403);
  assert.equal((await inventory({ headers: { 'X-CV-Studio': 'memory', 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await inventory({ headers: { 'X-CV-Studio': 'memory', Origin: base } })).status, 200);
  const url = new URL(base);
  const status = await new Promise((resolve, reject) => {
    const request = httpRequest({ host: url.hostname, port: url.port, path: '/__cv-preview/inventory', headers: { 'X-CV-Studio': 'memory', Host: 'attacker.example' } }, (response) => { response.resume(); resolve(response.statusCode); });
    request.on('error', reject);
    request.end();
  });
  assert.equal(status, 403);
});

test('propose accepts only the editor operations and never the profile', async (context) => {
  const { post, read } = await fixture(context);
  const before = read((m) => m.history({ limit: 1000 }).length);
  const refused = [
    [{ op: 'upsert_source', source: { id: 'acme-corp.s9', entry_id: 'acme-corp', kind: 'document', supports: 'x' } }],
    [{ op: 'upsert_skill', skill: { id: 'rust', name: 'Rust', explicit: true } }],
    [{ op: 'delete_source', id: 'acme-corp.s1' }],
    [{ op: 'nonsense' }],
    ['not an object'],
    [{ op: 'upsert_entry', entry: { id: 'profile', category: 'profile', extra: { email: 'x@example.invalid' } } }],
    [{ op: 'upsert_entry', entry: { id: 'new-profile', category: 'profile' } }],
    [{ op: 'delete_entry', id: 'profile' }],
    [{ op: 'upsert_fact', fact: { entry_id: 'profile', kind: 'other', text: 'x' } }],
    [{ op: 'delete_fact', id: 'profile.f1' }],
    [{ op: 'add_link', link: { from_id: 'profile', to_id: 'acme-corp', type: 'related' } }],
    [{ op: 'remove_link', link: { from_id: 'acme-corp', to_id: 'profile', type: 'related' } }],
    [{ op: 'delete_fact', id: 'acme-corp.f2' }, { op: 'delete_entry', id: 'profile' }],
  ];
  for (const changes of refused) {
    const response = await post('/propose', { changes });
    assert.equal(response.status, 400, JSON.stringify(changes));
    assert(['op_not_allowed', 'profile_protected'].includes((await response.json()).code));
  }
  assert.equal(read((m) => m.history({ limit: 1000 }).length), before);
});

test('only proposals this server issued can be committed or discarded', async (context) => {
  const { post, read } = await fixture(context);
  const foreign = read((m) => m.propose([{ op: 'delete_fact', id: 'acme-corp.f2' }], { actor: 'cli' }));
  assert.equal(foreign.ok, true);
  for (const route of ['/commit', '/discard']) {
    const response = await post(route, { proposal_id: foreign.id });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, 'unknown_proposal');
  }
  assert.equal(read((m) => m.get('acme-corp.f2').record.text), 'Cut report time');
  const own = await (await post('/propose', { changes: [{ op: 'delete_fact', id: 'acme-corp.f2' }] })).json();
  assert.equal((await post('/commit', { proposal_id: own.id })).status, 200);
  assert.equal((await post('/commit', { proposal_id: own.id })).status, 403, 'a used proposal is no longer issued');
});

test('reads never write: an outdated schema is reported and never migrated', async (context) => {
  const { call, inventory, path } = await fixture(context);
  const { DatabaseSync } = await import('node:sqlite');
  assert.equal((await inventory()).status, 200);
  assert.equal((await call('/entry?id=acme-corp')).status, 200);
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = DELETE');
  db.exec('PRAGMA user_version = 0');
  db.close();
  const outdated = await call('/entry?id=acme-corp');
  assert.equal(outdated.status, 409);
  assert.equal((await outdated.json()).code, 'schema_outdated');
  assert.equal((await inventory()).status, 409);
  assert.equal(readdirSync(join(path, '..')).some((name) => name.includes('.bak-')), false, 'no migration backup was made');
});

test('source files contain no raw control bytes (git must not treat them as binary)', () => {
  for (const file of ['server/memory-library.js', 'server/inventory-library.js', 'src/memory-editor.js', 'src/inventory-graph.js', 'src/link-types.js', 'tests/memory.test.js', 'tests/memory.spec.js']) {
    const bytes = readFileSync(new URL(`../${file}`, import.meta.url));
    assert.equal([...bytes].some((byte) => byte < 32 && ![9, 10, 13].includes(byte)), false, file);
  }
});
