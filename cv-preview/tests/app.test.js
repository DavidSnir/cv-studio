import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createStudioServer } from '../server/app.js';

let directory;
let server;
let port;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'cv-app-'));
  await mkdir(join(directory, 'dist', 'assets'), { recursive: true });
  await writeFile(join(directory, 'dist', 'index.html'), '<!doctype html><title>studio</title>');
  await writeFile(join(directory, 'dist', 'assets', 'a.js'), 'export {};');
  await writeFile(join(directory, 'secret.txt'), 'outside dist');
  const handler = (request, response, next) => {
    if (request.url === '/__cv-preview/boom') throw new Error('private detail');
    if (request.url !== '/__cv-preview/echo') return next();
    response.end('echo');
  };
  server = createStudioServer({ dist: join(directory, 'dist'), handlers: [handler], health: () => ({ memory: false }) });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  port = server.address().port;
});
after(async () => {
  server.closeAllConnections();
  server.close();
  await rm(directory, { recursive: true, force: true });
});

// node:http sends the path and Host exactly as written; fetch would normalise both.
function get(path, { method = 'GET', headers } = {}) {
  return new Promise((resolve, reject) => {
    const call = httpRequest({ host: '127.0.0.1', port, path, method, headers }, (response) => {
      let body = '';
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }));
    });
    call.on('error', reject);
    call.end();
  });
}

test('serves the built UI, caches only hashed assets, and reports health', async () => {
  const page = await get('/');
  assert.equal(page.status, 200);
  assert.match(page.body, /studio/);
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.equal(page.headers['x-frame-options'], 'DENY');
  const asset = await get('/assets/a.js');
  assert.match(asset.headers['content-type'], /javascript/);
  assert.match(asset.headers['cache-control'], /immutable/);
  assert.deepEqual(JSON.parse((await get('/__cv-preview/health')).body), { ok: true, memory: false });
});

test('never serves files outside dist or answers other hosts', async () => {
  for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/..%5csecret.txt', '/assets', '/missing', '/%00', '/%']) {
    const response = await get(path);
    assert.ok([400, 404].includes(response.status), `${path} -> ${response.status}`);
    assert.equal(response.body.includes('outside dist'), false);
  }
  assert.equal((await get('/', { headers: { Host: 'untrusted.example' } })).status, 403);
  assert.equal((await get('/', { method: 'POST' })).status, 405);
});

test('routes API calls to handlers and hides unexpected errors', async () => {
  assert.equal((await get('/__cv-preview/echo')).body, 'echo');
  assert.equal((await get('/__cv-preview/none')).status, 404);
  const failed = await get('/__cv-preview/boom');
  assert.equal(failed.status, 500);
  assert.equal(failed.body.includes('private detail'), false);
});
