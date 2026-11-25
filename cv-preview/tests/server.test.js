import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createResumeLibrary } from '../server/resume-library.js';

let fixture;
let root;
let server;
let baseURL;

before(async () => {
  const tempBase = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Temp', 'opencode') : tmpdir();
  await mkdir(tempBase, { recursive: true });
  fixture = await mkdtemp(join(tempBase, 'cv-resume-library-'));
  root = join(fixture, 'resumes');
  await mkdir(join(root, 'sample-role', 'v1'), { recursive: true });
  await mkdir(join(fixture, 'outside'));
  await Promise.all([
    writeFile(join(root, 'sample-role', 'v1', 'resume.md'), '# Fictional Candidate\n\n## Skills\nDocumentation'),
    writeFile(join(root, 'readme.md'), '# Example'),
    writeFile(join(root, 'binary.md'), Buffer.from([0, 1, 2])),
    writeFile(join(root, 'huge.md'), Buffer.alloc(1024 * 1024 + 1, 'x')),
    writeFile(join(root, '.gitkeep'), ''),
    writeFile(join(root, 'secret.json'), '{"private":true}'),
    writeFile(join(fixture, 'outside', 'secret.md'), '# Outside fixture'),
  ]);
  const middleware = createResumeLibrary(root);
  server = createServer((request, response) => middleware(request, response, () => {
    response.writeHead(404);
    response.end();
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseURL = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  if (fixture) await rm(fixture, { recursive: true, force: true });
});

function get(path = '', options) {
  return fetch(`${baseURL}/__cv-preview/resumes?path=${encodeURIComponent(path)}`, options);
}

function put(path, text, revision, options = {}) {
  return get(path, {
    method: 'PUT',
    body: text,
    ...options,
    headers: { Origin: baseURL, 'Content-Type': 'text/plain;charset=utf-8', 'If-Match': `"${revision}"`, ...options.headers },
  });
}

test('lists only visible folders and text documents with no caching', async () => {
  const response = await get();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
  const result = await response.json();
  assert.equal(result.kind, 'directory');
  assert.equal(result.path, '');
  assert.deepEqual(result.entries[0], { name: 'sample-role', kind: 'directory' });
  assert(result.entries.some((entry) => entry.name === 'readme.md'));
  assert(!result.entries.some((entry) => entry.name === '.gitkeep' || entry.name === 'secret.json'));
});

test('reads a nested resume without accepting a request-selected root', async () => {
  const response = await get('sample-role/v1/resume.md');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    kind: 'file', name: 'resume.md', text: '# Fictional Candidate\n\n## Skills\nDocumentation',
    revision: createHash('sha256').update('# Fictional Candidate\n\n## Skills\nDocumentation').digest('hex'),
  });
  const directory = await get('sample-role/v1');
  assert.deepEqual((await directory.json()).entries, [{ name: 'resume.md', kind: 'file' }]);
});

test('rejects traversal, absolute paths, backslashes, and hidden segments', async () => {
  for (const path of ['../outside/secret.md', '/outside/secret.md', 'C:/secret.md', '..\\outside\\secret.md', 'sample-role/../readme.md', '.gitkeep', 'sample-role//v1']) {
    assert.equal((await get(path)).status, 403, path);
  }
});

test('rejects unsupported methods and cross-origin browser requests', async () => {
  assert.equal((await get('', { method: 'POST' })).status, 405);
  assert.equal((await get('', { headers: { Origin: 'https://untrusted.example' } })).status, 403);
  assert.equal((await get('', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await get('', { headers: { Origin: baseURL } })).status, 200);
});

test('rejects oversized, binary, unsupported, and missing documents', async () => {
  assert.equal((await get('huge.md')).status, 413);
  assert.equal((await get('binary.md')).status, 400);
  assert.equal((await get('secret.json')).status, 403);
  assert.equal((await get('missing.md')).status, 404);
});

test('does not follow a symlink or Windows junction outside the resume folder', async (context) => {
  try {
    await symlink(join(fixture, 'outside'), join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (['EPERM', 'ENOTSUP'].includes(error.code)) {
      context.skip('This environment cannot create symlinks/junctions.');
      return;
    }
    throw error;
  }
  assert.equal((await get('escape/secret.md')).status, 403);
  assert.equal((await get('escape')).status, 403);
  assert.equal((await put('escape/secret.md', '# Must not be saved', 'a'.repeat(64))).status, 403);
  assert.equal(await readFile(join(fixture, 'outside', 'secret.md'), 'utf8'), '# Outside fixture');
  assert(!(await (await get()).json()).entries.some((entry) => entry.name === 'escape'));
});

test('saves an existing imported document, returns a new revision, and removes temporary files', async () => {
  const path = 'save.md';
  await writeFile(join(root, path), '# Original');
  const opened = await (await get(path)).json();
  const text = '# Saved Example\r\n\r\n**Updated**\r\n';
  const response = await put(path, text, opened.revision);
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.equal(saved.kind, 'saved');
  assert.notEqual(saved.revision, opened.revision);
  assert.equal(await readFile(join(root, path), 'utf8'), text);
  assert.equal((await (await get(path)).json()).revision, saved.revision);
  assert(!(await readdir(root)).some((name) => name.startsWith('.cv-preview-')));
  assert.equal((await put(path, '# Saved again', saved.revision)).status, 200);
});

test('refuses to overwrite external edits or recreate a deleted imported file', async () => {
  await writeFile(join(root, 'conflict.md'), '# Before');
  const opened = await (await get('conflict.md')).json();
  await writeFile(join(root, 'conflict.md'), '# Changed elsewhere');
  assert.equal((await put('conflict.md', '# Editor edits', opened.revision)).status, 409);
  assert.equal(await readFile(join(root, 'conflict.md'), 'utf8'), '# Changed elsewhere');
  await unlink(join(root, 'conflict.md'));
  assert.equal((await put('conflict.md', '# Editor edits', opened.revision)).status, 404);
});

test('serializes simultaneous saves so only one can replace the same revision', async () => {
  await writeFile(join(root, 'parallel.md'), '# Before');
  const opened = await (await get('parallel.md')).json();
  const responses = await Promise.all([
    put('parallel.md', '# First tab', opened.revision),
    put('parallel.md', '# Second tab', opened.revision),
  ]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
  assert(['# First tab', '# Second tab'].includes(await readFile(join(root, 'parallel.md'), 'utf8')));
});

test('save requires same-origin, a revision, a valid existing path, and bounded UTF-8 text', async () => {
  await writeFile(join(root, 'guarded.md'), '# Keep');
  const opened = await (await get('guarded.md')).json();
  const rev = opened.revision;
  assert.equal((await put('guarded.md', '# Replace', rev, { headers: { Origin: '' } })).status, 403);
  assert.equal((await put('guarded.md', '# Replace', rev, { headers: { Origin: 'https://untrusted.example' } })).status, 403);
  assert.equal((await put('guarded.md', '# Replace', rev, { headers: { 'If-Match': '' } })).status, 428);
  assert.equal((await put('guarded.md', '# Replace', rev, { headers: { 'Content-Type': 'application/json' } })).status, 415);
  assert.equal((await put('../outside/secret.md', '# Replace', rev)).status, 403);
  assert.equal((await put('new.md', '# Replace', rev)).status, 404);
  assert.equal((await put('secret.json', '# Replace', rev)).status, 403);
  assert.equal((await put('sample-role', '# Replace', rev)).status, 403);
  assert.equal((await put('guarded.md', Buffer.alloc(1024 * 1024 + 1, 'x'), rev)).status, 413);
  assert.equal((await put('guarded.md', Buffer.from([0, 1, 2]), rev)).status, 400);
  assert.equal((await put('guarded.md', Buffer.from([0xff]), rev)).status, 400);
  assert.equal(await readFile(join(root, 'guarded.md'), 'utf8'), '# Keep');
});

test('treats a missing resume folder as empty', async () => {
  const empty = await mkdtemp(join(tmpdir(), 'cv-resumes-missing-'));
  const middleware = createResumeLibrary(join(empty, 'resumes'));
  const missing = createServer((request, response) => middleware(request, response, () => { response.writeHead(404); response.end(); }));
  missing.listen(0, '127.0.0.1');
  await once(missing, 'listening');
  try {
    const url = `http://127.0.0.1:${missing.address().port}/__cv-preview/resumes`;
    const listing = await fetch(`${url}?path=`);
    assert.equal(listing.status, 200);
    assert.deepEqual(await listing.json(), { kind: 'directory', path: '', entries: [] });
    assert.equal((await fetch(`${url}?path=x.md`)).status, 404);
  } finally {
    missing.closeAllConnections();
    await new Promise((resolve) => missing.close(resolve));
    await rm(empty, { recursive: true, force: true });
  }
});
