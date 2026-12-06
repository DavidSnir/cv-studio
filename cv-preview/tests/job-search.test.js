import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { createJobSearchLibrary } from '../server/job-search.js';

let server;
let origin;
let run;
const calls = [];

before(async () => {
  run = async (operation, payload) => { calls.push({ operation, payload }); return { operation, payload }; };
  const middleware = createJobSearchLibrary('/fixed/backend-not-request-selected', { run: (...args) => run(...args) });
  server = createServer((request, response) => middleware(request, response, () => { response.writeHead(404); response.end(); }));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });

function request(route, options = {}) {
  return fetch(`${origin}/__cv-preview/jobs${route}`, { ...options,
    headers: { 'X-CV-Studio': 'job-search', ...options.headers } });
}
function post(payload, headers = {}, route = '/search') {
  return request(route, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload) });
}

async function finishedSearch() {
  for (;;) {
    const { run: current } = await (await request('/run')).json();
    if (current.state !== 'running') return current;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('status and saved reads never invoke paid search, cache, or grant CORS', async () => {
  const status = await request('/status');
  assert.equal(status.status, 200);
  assert.equal(status.headers.get('cache-control'), 'no-store');
  assert.equal(status.headers.get('access-control-allow-origin'), null);
  assert.equal(status.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal((await status.json()).operation, 'status');
  const saved = await (await request('/saved?query=DevOps&location=Israel&page=2')).json();
  assert.deepEqual(saved, { operation: 'saved', payload: { query: 'DevOps', location: 'Israel', page: 2 } });
  assert.equal(calls.some((call) => call.operation === 'search'), false);
});

test('cross-origin, missing headers, rebinding hosts, and unsupported methods are blocked', async () => {
  const count = calls.length;
  assert.equal((await request('/status', { headers: { Origin: 'https://untrusted.example' } })).status, 403);
  assert.equal((await request('/status', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await request('/status', { headers: { 'X-CV-Studio': '' } })).status, 403);
  const rebound = await new Promise((resolve, reject) => {
    const probe = httpRequest(`${origin}/__cv-preview/jobs/status`, { headers: { Host: 'untrusted.example', 'X-CV-Studio': 'job-search' } }, (response) => {
      response.resume(); resolve(response.statusCode);
    });
    probe.on('error', reject); probe.end();
  });
  assert.equal(rebound, 403);
  assert.equal((await request('/status', { method: 'OPTIONS' })).status, 405);
  assert.equal(calls.length, count);
});

test('fixed routes and saved filters reject commands, paths, and credentials', async () => {
  assert.equal((await request(`/detail/${'a'.repeat(64)}`)).status, 200);
  assert.equal((await request('/detail/arbitrary-path')).status, 404);
  assert.equal((await request('/saved?database=/private')).status, 400);
  assert.equal((await request('/saved?page=1&page=2')).status, 400);
  assert.equal((await post({ command: 'anything' }, {}, '/exec')).status, 404);
  assert.equal((await post({ search_approved: true }, {}, '/submit')).status, 404);
  assert.equal((await post({ search_approved: true, api_key: 'not-accepted' })).status, 400);
  assert.equal((await post({ search_approved: true, database: '/private' })).status, 400);
});

test('paid searches require explicit boolean approval, exact origin, and bounded JSON', async () => {
  assert.equal((await post({ keywords: 'DevOps', search_approved: false })).status, 400);
  assert.equal((await post({ keywords: 'DevOps', search_approved: 'true' })).status, 400);
  assert.equal((await post({ search_approved: true }, { Origin: '' })).status, 403);
  assert.equal((await post({ search_approved: true }, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post({ search_approved: true, keywords: 'x'.repeat(8000) })).status, 413);
  const data = await (await post({ keywords: 'DevOps', country: 'il', pages: 1, max_requests: 6, search_approved: true })).json();
  assert.equal(data.run.state, 'running');
  const ended = await finishedSearch();
  assert.equal(ended.data.operation, 'search');
  assert.equal(ended.data.payload.max_requests, 6);
});

test('an overlapping search is rejected, not retried or charged in parallel', async () => {
  const previous = run;
  let finish;
  run = async (operation) => (operation === 'progress'
    ? { results: 4, jobs: 2 }
    : new Promise((resolve) => { finish = resolve; }));
  try {
    const first = await post({ keywords: 'DevOps', search_approved: true });
    assert.equal(first.status, 202);
    assert.equal((await post({ keywords: 'DevOps', search_approved: true })).status, 409);
    assert.equal((await post({ identity: 'a'.repeat(64), removal_approved: true }, {}, '/remove')).status, 409);
    const during = (await (await request('/run')).json()).run;
    assert.deepEqual([during.state, during.progress], ['running', { results: 4, jobs: 2 }]);
    finish({ jobs: [], summary: { status: 'partial' } });
    assert.equal((await finishedSearch()).state, 'done');
  } finally { run = previous; }
});

test('a failed search reports a safe message and frees the next one', async () => {
  const previous = run;
  run = async () => { throw new Error('secret-key-never-return'); };
  try {
    assert.equal((await post({ keywords: 'DevOps', search_approved: true })).status, 202);
    const ended = await finishedSearch();
    assert.equal(ended.state, 'failed');
    assert.equal(JSON.stringify(ended).includes('secret-key'), false);
    assert.equal((await post({ keywords: 'DevOps', search_approved: true })).status, 202);
    await finishedSearch();
  } finally { run = previous; }
});

test('removal requires confirmation, a saved identity, exact origin, and no arbitrary options', async () => {
  const identity = 'a'.repeat(64);
  const count = calls.length;
  assert.equal((await request('/remove')).status, 404);
  assert.equal((await post({ identity }, {}, '/remove')).status, 400);
  assert.equal((await post({ identity, removal_approved: 'true' }, {}, '/remove')).status, 400);
  assert.equal((await post({ identity: '../private', removal_approved: true }, {}, '/remove')).status, 400);
  assert.equal((await post({ identity, removal_approved: true, database: '/private' }, {}, '/remove')).status, 400);
  assert.equal((await post({ identity, removal_approved: true }, { Origin: '' }, '/remove')).status, 403);
  assert.equal((await post({ identity, removal_approved: true }, { Origin: 'https://untrusted.example' }, '/remove')).status, 403);
  assert.equal(calls.length, count);
  const response = await post({ identity, removal_approved: true }, {}, '/remove');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { operation: 'remove', payload: { identity, removal_approved: true } });
});

test('rename forwards only an identity and title through the fixed route', async () => {
  const identity = 'a'.repeat(64);
  assert.equal((await request('/rename')).status, 404);
  assert.equal((await post({ identity, title: 'New', database: '/private' }, {}, '/rename')).status, 400);
  assert.equal((await post({ identity, title: 'New' }, { Origin: 'https://untrusted.example' }, '/rename')).status, 403);
  const response = await post({ identity, title: 'New', company: 'Acme' }, {}, '/rename');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { operation: 'rename', payload: { identity, title: 'New', company: 'Acme' } });
});

test('removal blocks overlapping removals and paid searches until it completes', async () => {
  const previous = run;
  let finish;
  let begin;
  const started = new Promise((resolve) => { begin = resolve; });
  run = async () => { begin(); return new Promise((resolve) => { finish = resolve; }); };
  try {
    const pending = post({ identity: 'a'.repeat(64), removal_approved: true }, {}, '/remove');
    await started;
    assert.equal((await post({ identity: 'b'.repeat(64), removal_approved: true }, {}, '/remove')).status, 409);
    assert.equal((await post({ keywords: 'DevOps', search_approved: true })).status, 409);
    finish({ removed: true });
    assert.equal((await pending).status, 200);
  } finally { run = previous; }
});

test('raw runner errors and credential values never reach browser responses', async () => {
  const previous = run;
  run = async () => { throw new Error('secret-key-never-return'); };
  try {
    const response = await request('/status');
    assert.equal(response.status, 500);
    assert.equal((await response.text()).includes('secret-key'), false);
  } finally { run = previous; }
});

test('disconnecting a running request signals the owned worker rather than orphaning it', async () => {
  const previous = run;
  let begin;
  let end;
  const started = new Promise((resolve) => { begin = resolve; });
  const stopped = new Promise((resolve) => { end = resolve; });
  run = async (_operation, _payload, { signal }) => new Promise((resolve) => {
    signal.addEventListener('abort', () => { resolve({}); end(); }, { once: true }); begin();
  });
  const controller = new AbortController();
  try {
    const pending = request('/status', { signal: controller.signal }).catch(() => null);
    await started; controller.abort(); await pending; await stopped;
  } finally { run = previous; }
});

test('a search outlives its request and is stopped when the server closes', async () => {
  let signal;
  const library = createJobSearchLibrary('unused', { run: async (_operation, _payload, options) => {
    signal = options.signal;
    return new Promise(() => {});
  } });
  const own = createServer((request, response) => library(request, response, () => response.end()));
  own.listen(0, '127.0.0.1'); await once(own, 'listening');
  const base = `http://127.0.0.1:${own.address().port}`;
  try {
    const response = await fetch(`${base}/__cv-preview/jobs/search`, { method: 'POST',
      headers: { 'X-CV-Studio': 'job-search', Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ keywords: 'DevOps', search_approved: true }) });
    assert.equal(response.status, 202);
    await response.json();
    assert.equal(signal.aborted, false);
    library.close();
    assert.equal(signal.aborted, true);
  } finally { own.closeAllConnections(); own.close(); }
});

test('board searches need approval, reject other options, and run as the boards operation', async () => {
  const body = { keywords: 'DevOps', location: 'Israel', sites: ['indeed'], results: 5 };
  assert.equal((await post(body, {}, '/boards')).status, 400);
  assert.equal((await post({ ...body, search_approved: true, proxies: [] }, {}, '/boards')).status, 400);
  assert.equal((await post({ ...body, search_approved: true }, {}, '/boards')).status, 202);
  assert.equal((await finishedSearch()).data.operation, 'boards');
});

test('the funnel is a read-only GET that passes only hours and source', async () => {
  const before = calls.length;
  const answer = await request('/funnel?hours=24');
  assert.equal(answer.status, 200);
  assert.deepEqual(calls.at(-1), { operation: 'funnel', payload: { hours: 24 } });
  assert.equal((await request('/funnel?hours=0&source=indeed')).status, 200);
  assert.equal(calls.length, before + 2);
  assert.equal((await request('/funnel?proxies=x')).status, 400);
  assert.equal((await request('/funnel?hours=1&hours=2')).status, 400);
  assert.equal((await request('/funnel', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{}' })).status, 404);
  assert.equal(calls.length, before + 2);
});
