import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildInventoryGraph, createInventoryLibrary } from '../server/inventory-library.js';

const fixtureFiles = [
  { name: 'experience.yaml', text: '- id: experience-example\n  title: Example role\n  start_date: "2024"\n' },
  { name: 'projects.yaml', text: '- id: project-example\n  title: Example project\n  related_ids: [experience-example]\n  tools: [Python]\n  sources:\n    - kind: repository\n      reference: https://example.invalid/must-not-open\n' },
  { name: 'skills.yaml', text: '- id: skill-example\n  name: Python\n  evidence_ids: [project-example]\n' },
];

test('indexes stable IDs and distinct directed links without changing or verifying facts', () => {
  const graph = buildInventoryGraph(fixtureFiles);
  assert.equal(graph.nodes.length, 3);
  assert.deepEqual(graph.edges, [
    { source: 'project-example', target: 'experience-example', kind: 'related_ids' },
    { source: 'skill-example', target: 'project-example', kind: 'evidence_ids' },
  ]);
  assert.deepEqual(graph.issues, []);
  assert.equal(graph.nodes[0].entry.start_date, '2024');
  assert.equal(graph.nodes[1].entry.sources[0].reference, 'https://example.invalid/must-not-open');
});

test('reports YAML errors, wrong shape, invalid IDs, and ambiguous duplicate identities', () => {
  const graph = buildInventoryGraph([
    ...fixtureFiles,
    { name: 'broken.yaml', text: '- id: [oops' },
    { name: 'mapping.yaml', text: 'id: not-a-list' },
    { name: 'duplicate-keys.yaml', text: '- id: x\n  id: y' },
    { name: 'invalid.yaml', text: '- id: 42\n- null\n- id: ""' },
    { name: 'duplicates.yaml', text: '- id: project-example\n  name: Conflicting entry' },
  ]);
  assert.deepEqual(graph.nodes.map((node) => node.id), ['experience-example', 'skill-example']);
  assert.equal(graph.edges.length, 0);
  assert(graph.issues.some((issue) => issue.includes('broken.yaml: invalid')));
  assert(graph.issues.some((issue) => issue.includes('expected a list')));
  assert(graph.issues.some((issue) => issue.includes('Duplicate id "project-example"')));
  assert(graph.issues.some((issue) => issue.includes('missing or ambiguous')));
});

test('accepts custom categories and empty lists; validates and deduplicates reference lists', () => {
  const graph = buildInventoryGraph([
    { name: 'publications.yaml', text: '- id: publication-example\n  name: Example paper\n  related_ids: [missing]\n  evidence_ids: invalid\n- id: self-example\n  related_ids: [self-example, self-example]' },
    { name: 'awards.yaml', text: '[]' },
  ]);
  assert.equal(graph.nodes[0].category, 'publications');
  assert.equal(graph.edges.length, 1);
  assert.deepEqual(graph.edges[0], { source: 'self-example', target: 'self-example', kind: 'related_ids' });
  assert.equal(graph.issues.length, 2);
});

test('rejects recursive aliases and unknown tags without exposing YAML contents in errors', () => {
  for (const text of ['&a [*a]', '- id: secret\n  value: !unknown confidential']) {
    const graph = buildInventoryGraph([{ name: 'unsafe.yaml', text }]);
    assert.equal(graph.nodes.length, 0);
    assert.deepEqual(graph.issues, ['unsafe.yaml: invalid or unsupported YAML; file not shown.']);
  }
});

async function library(context) {
  const temp = await mkdtemp(join(tmpdir(), 'cv-inventory-test-'));
  const root = join(temp, 'inventory');
  await mkdir(root);
  for (const file of fixtureFiles) await writeFile(join(root, file.name), file.text);
  await writeFile(join(root, 'profile.yaml'), 'name: Confidential contact\nemail: private@example.invalid');
  await writeFile(join(root, 'notes.txt'), 'Not inventory');
  const middleware = createInventoryLibrary(root);
  const server = createServer((request, response) => middleware(request, response, () => { response.writeHead(404); response.end(); }));
  context.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  return { root, temp, base, get: (suffix = '', options) => fetch(`${base}/__cv-preview/inventory${suffix}`, options) };
}

test('serves only category YAML without caching or writes; never includes profile contacts', async (context) => {
  const { root, get } = await library(context);
  const before = await readFile(join(root, 'projects.yaml'), 'utf8');
  const response = await get();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
  const text = await response.text();
  assert(!text.includes('Confidential contact'));
  assert(!text.includes('private@example.invalid'));
  assert.equal(JSON.parse(text).nodes.length, 3);
  assert.equal((await get('', { method: 'PUT', body: 'Do not write' })).status, 405);
  assert.equal(await readFile(join(root, 'projects.yaml'), 'utf8'), before);
});

test('rejects cross-origin requests, request-selected paths, and oversized or binary files', async (context) => {
  const { root, get, base } = await library(context);
  assert.equal((await get('', { headers: { Origin: 'https://untrusted.example' } })).status, 403);
  assert.equal((await get('', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await get('', { headers: { Origin: base } })).status, 200);
  assert.equal((await get('?path=../../outside.yaml')).status, 400);
  await writeFile(join(root, 'huge.yaml'), Buffer.alloc(1024 * 1024 + 1, 'x'));
  assert.equal((await get()).status, 413);
  await writeFile(join(root, 'huge.yaml'), Buffer.from([0xff]));
  assert.equal((await get()).status, 400);
});

test('does not follow category symlinks outside inventory', async (context) => {
  const { root, temp, get } = await library(context);
  const outside = join(temp, 'outside.yaml');
  await writeFile(outside, '- id: outside-secret');
  try { await symlink(outside, join(root, 'escape.yaml')); }
  catch (error) {
    if (['EPERM', 'ENOTSUP'].includes(error.code)) return context.skip('Symlinks unavailable.');
    throw error;
  }
  const response = await get();
  assert.equal(response.status, 403);
  assert(!(await response.text()).includes('outside-secret'));
});

test('treats a missing inventory folder as empty', async (context) => {
  const { root, get } = await library(context);
  await rm(root, { recursive: true, force: true });
  const response = await get();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { nodes: [], edges: [], issues: [] });
});
