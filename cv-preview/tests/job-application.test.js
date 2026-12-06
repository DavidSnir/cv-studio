import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withStudio } from '@cv-studio/core/apps';
import { chromium } from 'playwright';
import { comeetPosting, inspectForm, openComeetForm, requestPolicy } from '../server/comeet-form.js';
import { createApplicationLibrary, createApplicationService, createAttemptStore, maxPdfBytes, validateApplication } from '../server/job-application.js';

const postingURL = 'https://www.comeet.com/jobs/fictional/73.00E/noc-student/A3.E6F';
const schema = { fields: [
  { id: 'f0', kind: 'text', label: 'First name', required: true, maxLength: 100 },
  { id: 'f1', kind: 'email', label: 'Email', required: true },
  { id: 'f2', kind: 'tel', label: 'Phone', required: true },
  { id: 'f3', kind: 'file', label: 'Resume', required: true },
  { id: 'f4', kind: 'radio', label: 'Know someone?', required: true, options: [{ id: 'f4', label: 'Yes' }, { id: 'f5', label: 'No' }] },
  { id: 'f6', kind: 'checkbox', label: 'Extended retention', required: false },
], unsupported: [], notice: 'Synthetic form', links: [] };
const answers = { f0: 'Fictional', f1: 'candidate@example.test', f2: '+972502345678', f4: 'f5', f6: false };
const pdf = { name: 'Fictional CV.pdf', base64: Buffer.from('%PDF-1.4\nsynthetic fixture\n%%EOF').toString('base64') };

test('only direct HTTPS Comeet jobs are accepted; redirects cannot change identity', () => {
  assert.deepEqual(comeetPosting(postingURL + '?tracking=discard#fragment'), { url: postingURL, companyId: '73.00E', positionId: 'A3.E6F' });
  for (const value of ['https://evil.example/jobs/fictional/73.00E/role/A3.E6F', 'http://www.comeet.com/jobs/fictional/73.00E/role/A3.E6F',
    'https://www.comeet.com:1234/jobs/fictional/73.00E/role/A3.E6F', 'https://user:pass@www.comeet.com/jobs/fictional/73.00E/role/A3.E6F',
    'https://www.comeet.com/jobs/fictional/73.00E', 'https://www.comeet.com/jobs/fictional/73.00E/A3.E6F/BB.123',
    'https://www.comeet.com/jobs/fictional/73.00E/%2f/A3.E6F', 'file:///private/secret.pdf']) assert.throws(() => comeetPosting(value));
});

test('answers must match every published question; consent and PDF signatures are checked', () => {
  const result = validateApplication(schema, answers, pdf);
  assert.equal(result.buffer.subarray(0, 5).toString(), '%PDF-');
  for (const invalid of [{ ...answers, f0: '' }, { ...answers, f4: 'invented' }, { ...answers, f6: 'false' }, { ...answers, f2: '0502345678' },
    { ...answers, f1: 'bad-email' }, { ...answers, command: 'anything' }]) assert.throws(() => validateApplication(schema, invalid, pdf));
  for (const invalid of [{ ...pdf, name: '../private.pdf' }, { ...pdf, name: 'cv.exe' }, { ...pdf, base64: '!!!' },
    { ...pdf, base64: Buffer.from('not a PDF').toString('base64') }, { ...pdf, base64: Buffer.from('%PDF-1.4\ntruncated').toString('base64') }]) assert.throws(() => validateApplication(schema, answers, invalid));
  assert.throws(() => validateApplication({ ...schema, unsupported: ['Custom question'] }, answers, pdf));
});

test('PDF validation accepts the size boundary without regex overflow and rejects oversize files', () => {
  const buffer = Buffer.alloc(maxPdfBytes, 32);
  buffer.write('%PDF-1.4\n'); buffer.write('%%EOF', buffer.length - 5);
  assert.equal(validateApplication(schema, answers, { ...pdf, base64: buffer.toString('base64') }).buffer.length, maxPdfBytes);
  assert.throws(() => validateApplication(schema, answers, { ...pdf, base64: Buffer.concat([buffer, Buffer.from('extra')]).toString('base64') }));
});

function policyRequest({ url = postingURL, method = 'GET', frame, type = 'document', navigation = true, contentType = '' } = {}) {
  return { url: () => url, method: () => method, frame: () => frame, resourceType: () => type,
    isNavigationRequest: () => navigation, headers: () => ({ 'content-type': contentType }) };
}
test('network policy blocks external destinations, wrong jobs, logins, and the page’s automatic retry', () => {
  const posting = comeetPosting(postingURL);
  const main = { parentFrame: () => null };
  const frame = { parentFrame: () => main };
  const state = { approved: false, sent: false, applicationFrame: frame };
  assert.equal(requestPolicy(policyRequest({ frame: main }), posting, state), 'read');
  assert.equal(requestPolicy(policyRequest({ frame: main, url: postingURL.replace('A3.E6F', 'BB.123') }), posting, state), 'block');
  for (const url of ['https://127.0.0.1/private', 'https://www.comeet.com.evil.example/', 'https://www.comeet.co/login', 'https://analytics.google.com/collect']) assert.equal(requestPolicy(policyRequest({ frame, url }), posting, state), 'block');
  const upload = policyRequest({ url: 'https://www.comeet.co/careers-api/1.0/company/73.00E/positions/A3.E6F/apply',
    method: 'POST', frame, type: 'xhr', navigation: false, contentType: 'multipart/form-data; boundary=fixture' });
  assert.equal(requestPolicy(upload, posting, state), 'block');
  state.approved = true;
  assert.equal(requestPolicy(upload, posting, state), 'application');
  state.sent = true;
  assert.equal(requestPolicy(upload, posting, state), 'block');
  assert.equal(requestPolicy(policyRequest({ frame, url: 'https://www.google.com/recaptcha/api2/reload', method: 'POST', navigation: false }), posting, state), 'read');
});

let temporary;
before(async () => { temporary = await mkdtemp(join(tmpdir(), 'cv-application-')); });
after(async () => { await rm(temporary, { recursive: true, force: true }); });

function fakeForm(options, log, state = { value: 'verification_required' }) {
  return { schema, title: 'Synthetic NOC Student', company: 'Fictional Labs',
    async submit(_answers, _pdf) { log.push('submit'); await options.beforeSend(); return { state: state.value }; },
    async status() { return { state: state.value }; }, async close() { log.push('close'); } };
}
test('a durable reservation precedes transmission; unknown and confirmed attempts cannot be submitted twice or after restart', async () => {
  const directory = join(temporary, 'unknown');
  const log = [];
  const state = { value: 'unknown' };
  const open = async (_posting, options) => { log.push('open'); return fakeForm(options, log, state); };
  const service = createApplicationService(directory, { open });
  try {
    const { session } = await service.run('start', { url: postingURL });
    assert.deepEqual(log, ['open']);
    await assert.rejects(service.run('submit', { id: session.id, answers, pdf }), /Explicitly approve/);
    assert.deepEqual(log, ['open']);
    const result = await service.run('submit', { id: session.id, answers, pdf, submission_approved: true });
    assert.equal(result.session.state, 'unknown');
    const files = await readdir(directory);
    assert.equal(files.length, 1);
    const record = await readFile(join(directory, files[0]), 'utf8');
    for (const privateValue of ['candidate@example.test', 'Fictional CV.pdf', pdf.base64, '+972502345678']) assert.equal(record.includes(privateValue), false);
    await assert.rejects(service.run('submit', { id: session.id, answers, pdf, submission_approved: true }), /already authorized/);
    state.value = 'submitted';
    assert.equal((await service.run('active', {})).session.state, 'submitted');
    assert.equal(JSON.parse(await readFile(join(directory, files[0]), 'utf8')).state, 'submitted');
    await service.run('cancel', { id: session.id });
    const restarted = createApplicationService(directory, { open });
    await assert.rejects(restarted.run('start', { url: postingURL }), /previous attempt.*submitted/);
    await restarted.close();
  } finally { await service.close(); }
});

test('atomic attempt reservation refuses overlapping local servers', async () => {
  const store = createAttemptStore(join(temporary, 'race'));
  const row = { key: 'a'.repeat(64), id: 'first', state: 'unknown' };
  const results = await Promise.allSettled([store.save(row), store.save({ ...row, id: 'second' })]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
});

test('failed durable recording prevents outbound application data', async () => {
  const log = [];
  const service = createApplicationService('unused', { store: { find: async () => null, save: async () => { throw new Error('disk failed'); } },
    open: async (_posting, options) => fakeForm(options, log) });
  try {
    const { session } = await service.run('start', { url: postingURL });
    const result = await service.run('submit', { id: session.id, answers, pdf, submission_approved: true });
    assert.equal(result.session.state, 'validation_failed');
    assert.deepEqual(log, ['submit', 'close']);
  } finally { await service.close(); }
});

test('overlapping operations are blocked and idle sessions release their browser', async () => {
  let finish;
  const log = [];
  const service = createApplicationService(join(temporary, 'concurrency'), { ttl: 30,
    open: async (_posting, options) => { await new Promise((resolve) => { finish = resolve; }); return fakeForm(options, log); } });
  try {
    const pending = service.run('start', { url: postingURL });
    while (!finish) await new Promise((resolve) => setImmediate(resolve));
    await assert.rejects(service.run('start', { url: postingURL }), /operation is running/);
    finish(); await pending;
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal((await service.run('active', {})).session, null);
    assert.deepEqual(log, ['close']);
  } finally { await service.close(); }
});

test('application routes enforce loopback, exact origin, bounded JSON and fixed options without leaking errors', async () => {
  const calls = [];
  const middleware = createApplicationLibrary('unused', { service: { async run(operation, payload) {
    calls.push({ operation, payload }); if (payload.url === 'throw') throw new Error('private-token-value'); return { session: null };
  } } });
  const server = createServer((request, response) => middleware(request, response, () => { response.writeHead(404); response.end(); }));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (path, options = {}) => fetch(`${origin}/__cv-preview/applications${path}`, { ...options, headers: { 'X-CV-Studio': 'job-application', ...options.headers } });
  const post = (path, payload, headers = {}) => request(path, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload) });
  try {
    const response = await request('/active');
    assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store'); assert.equal(response.headers.get('access-control-allow-origin'), null);
    assert.equal((await post('/start', { url: postingURL }, { Origin: 'https://external.example' })).status, 403);
    assert.equal((await post('/start', { url: postingURL }, { Origin: '' })).status, 403);
    assert.equal((await request('/active', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
    assert.equal((await request('/active', { headers: { 'X-CV-Studio': '' } })).status, 403);
    const rebound = await new Promise((resolve) => { const probe = httpRequest(`${origin}/__cv-preview/applications/active`, { headers: { Host: 'external.example', 'X-CV-Studio': 'job-application' } }, (res) => { res.resume(); resolve(res.statusCode); }); probe.end(); });
    assert.equal(rebound, 403);
    assert.equal((await post('/start', { url: postingURL, path: '/private' })).status, 400);
    assert.equal((await post('/start', { url: postingURL }, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await post('/exec', {})).status, 404);
    assert.equal((await request('/active?token=anything')).status, 400);
    assert.equal((await post('/start', { url: 'x'.repeat(7_100_001) })).status, 413);
    const failure = await post('/start', { url: 'throw' });
    assert.equal(failure.status, 500); assert.equal((await failure.text()).includes('private-token-value'), false);
    assert.equal(calls.length, 2);
  } finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
});

const formHTML = `<!doctype html><form id="applyForm">
  <label>First name<input name="firstName" required></label>
  <label>Email<input type="email" name="email" required></label>
  <label>Phone<input type="tel" name="phone" required></label>
  <label>Resume<input type="file" name="cv" required></label>
  <fieldset><legend>Know someone?</legend><label>Yes<input type="radio" name="Know someone?" required></label><label>No<input type="radio" name="Know someone?" required></label></fieldset>
  <label>Extended retention<input type="checkbox" id="gdprConsent"></label>
  <div class="submit-button"><button type="submit">Submit application</button></div></form><div id="result"></div>
  <script>document.querySelector('form').addEventListener('submit', async event => { event.preventDefault();
    const data = new FormData(event.target); const send = () => fetch('/careers-api/1.0/company/73.00E/positions/A3.E6F/apply', {method:'POST',body:data});
    const response = await send(); if (!response.ok) { try { await send(); } catch {} } else {
      document.querySelector('#result').innerHTML = '<div ng-if="state.isSubmitted "><div role="alert">Your application has been submitted. Good luck!</div></div>';
    }
  });</script>`;

async function fixtureBrowser(transmissions, { fail = false, confirmation = true, redirect = false } = {}) {
  let browser;
  for (const channel of ['msedge', 'chrome', undefined]) {
    try { browser = await chromium.launch({ headless: true, ...(channel ? { channel } : {}) }); break; } catch {}
  }
  if (!browser) throw new Error('Install a local browser for synthetic form tests');
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    const context = await newContext(options);
    const route = context.route.bind(context);
    context.route = (pattern, handler) => route(pattern, (original) => handler({ request: () => original.request(), abort: (...args) => original.abort(...args),
      fetch: async (options) => {
        assert.equal(options.maxRedirects, 0); assert.equal(options.maxRetries, 0);
        transmissions.push(original.request().postDataBuffer());
        return { status: () => redirect ? 307 : fail ? 503 : 200, dispose: async () => {} };
      },
      fulfill: ({ response }) => original.fulfill({ status: response.status(), json: {} }),
      continue: async () => {
        const request = original.request();
        if (request.method() === 'POST') { transmissions.push(request.postDataBuffer()); return original.fulfill({ status: fail ? 503 : 200, json: {} }); }
        const path = new URL(request.url()).pathname;
        if (path.includes('/apply')) return original.fulfill({ contentType: 'text/html', body: confirmation ? formHTML : formHTML.replace("document.querySelector('#result').innerHTML =", "window.unusedConfirmation =") });
        return original.fulfill({ contentType: 'text/html', body: `<!doctype html><script>window.COMPANY_DATA={name:'Fictional Labs'};window.POSITION_DATA={name:'Synthetic Student',uid:'A3.E6F'};</script><button data-qa="applyButton">Apply</button><div id="applyFormWrapper"></div><script>document.querySelector('button').addEventListener('click',()=>{const frame=document.createElement('iframe');frame.src='https://www.comeet.co/jobs/73.00E/A3.E6F/apply';document.querySelector('#applyFormWrapper').append(frame)});</script>` });
      } }));
    return context;
  };
  return browser;
}

test('real browser adapter reads an iframe, sends exactly once after approval, and requires site confirmation', async () => {
  const transmissions = [];
  const log = [];
  const form = await openComeetForm(comeetPosting(postingURL), { launch: () => fixtureBrowser(transmissions), beforeSend: async () => { log.push('reserved'); } });
  try {
    assert.equal(transmissions.length, 0);
    assert.equal(form.schema.fields.length, 6);
    assert.equal(form.schema.unsupported.length, 0);
    assert.equal((await form.status()).state, 'ready');
    const safePdf = validateApplication(form.schema, answers, pdf);
    await form.submit(answers, safePdf);
    for (let i = 0; i < 30 && (await form.status()).state !== 'submitted'; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal((await form.status()).state, 'submitted');
    assert.deepEqual(log, ['reserved']); assert.equal(transmissions.length, 1);
    assert.equal(transmissions[0].includes(Buffer.from('candidate@example.test')), true);
    assert.equal(transmissions[0].includes(Buffer.from('%PDF-')), true);
    await assert.rejects(form.submit(answers, safePdf), /already been authorized/);
  } finally { await form.close(); }
});

test('Comeet-style automatic retries are blocked even when the first response fails', async () => {
  const transmissions = [];
  const form = await openComeetForm(comeetPosting(postingURL), { launch: () => fixtureBrowser(transmissions, { fail: true }), beforeSend: async () => {} });
  try {
    await form.submit(answers, validateApplication(form.schema, answers, pdf));
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(transmissions.length, 1);
    assert.equal((await form.status()).state, 'unknown');
  } finally { await form.close(); }
});

test('HTTP success without the dedicated confirmation panel remains unknown', async () => {
  const transmissions = [];
  const form = await openComeetForm(comeetPosting(postingURL), { launch: () => fixtureBrowser(transmissions, { confirmation: false }), beforeSend: async () => {} });
  try {
    await form.submit(answers, validateApplication(form.schema, answers, pdf));
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(transmissions.length, 1);
    assert.equal((await form.status()).state, 'unknown');
  } finally { await form.close(); }
});

test('browser adapter blocks transmission when the attempt record fails', async () => {
  const transmissions = [];
  const form = await openComeetForm(comeetPosting(postingURL), { launch: () => fixtureBrowser(transmissions), beforeSend: async () => { throw new Error('No durable record'); } });
  try {
    await form.submit(answers, validateApplication(form.schema, answers, pdf));
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(transmissions.length, 0);
    assert.equal((await form.status()).state, 'validation_failed');
  } finally { await form.close(); }
});

test('upload redirects are not followed or allowed to forward the PDF again', async () => {
  const transmissions = [];
  const form = await openComeetForm(comeetPosting(postingURL), { launch: () => fixtureBrowser(transmissions, { redirect: true }), beforeSend: async () => {} });
  try {
    await form.submit(answers, validateApplication(form.schema, answers, pdf));
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(transmissions.length, 1);
    assert.equal((await form.status()).state, 'unknown');
  } finally { await form.close(); }
});

test('DOM inspection flags unsupported widgets and hidden required questions rather than omitting them', async () => {
  const browser = await fixtureBrowser([]);
  try {
    const context = await browser.newContext(); const page = await context.newPage();
    await page.setContent('<form id="applyForm"><input type="file" name="cv"><input required name="hiddenQuestion" style="display:none"><div role="combobox">Custom</div></form>');
    const value = await page.evaluate(inspectForm);
    assert.deepEqual(value.unsupported.sort(), ['A hidden required question', 'Custom form widget'].sort());
    await page.setContent('<form id="applyForm"><input type="file" name="cv"><div class="iti"><button class="iti__selected-country" role="combobox">Country</button><input type="tel" name="phone"></div></form>');
    assert.deepEqual((await page.evaluate(inspectForm)).unsupported, []);
  } finally { await browser.close(); }
});

test('with a migrated database an attempt blocks from either the file or the row', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cv-attempts-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const studioPath = join(dir, 'studio.sqlite3');
  const key = 'a'.repeat(64);
  const record = { key, id: 'one', url: 'https://example.com/job', state: 'unknown', at: '2026-01-02T03:04:05.000Z' };

  // Without the database file nothing is created.
  const before = createAttemptStore(join(dir, 'files'), { studioPath });
  assert.equal(await before.find(key), null);
  assert.equal(existsSync(studioPath), false);

  withStudio(studioPath, (studio) => studio.upsertJob({ identity: 'job', title: 'Dev', url: record.url }));
  const store = createAttemptStore(join(dir, 'files'), { studioPath });
  await store.save(record);
  await assert.rejects(store.save({ ...record, id: 'two' }), /Another attempt/);
  // The row alone still blocks, as after a lost file.
  assert.equal((await createAttemptStore(join(dir, 'other'), { studioPath }).find(key)).state, 'unknown');
  await store.save({ ...record, state: 'submitted' });
  await store.save({ ...record, state: 'submitted' });
  assert.equal((await store.find(key)).state, 'submitted');
  const events = withStudio(studioPath, (studio) => studio.events(studio.listApplications()[0].id));
  assert.deepEqual(events.filter((e) => e.status !== 'created').map((e) => [e.status, e.at]), [['applied', '2026-01-02']]);

  const late = { ...record, key: 'b'.repeat(64) };
  await store.save(late);
  await writeFile(studioPath, 'not a database');
  await store.save({ ...late, state: 'submitted' });
  assert.equal((await createAttemptStore(join(dir, 'files')).find(late.key)).state, 'submitted');
  await assert.rejects(createAttemptStore(join(dir, 'broken'), { studioPath }).find(key), /unavailable/);
});

test('stopping during a submission waits for the confirmation to be recorded', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cv-shutdown-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let confirm;
  const saved = [];
  const store = { find: async () => null, save: async (record) => { saved.push(record.state); } };
  const open = async (_posting, { beforeSend }) => ({
    company: 'Fictional', title: 'Role', schema,
    submit: async () => { await beforeSend(); await new Promise((resolve) => { confirm = resolve; }); return { state: 'submitted' }; },
    status: async () => ({ state: 'submitted' }), close: async () => {},
  });
  const service = createApplicationService(dir, { open, store });
  const { session } = await service.run('start', { url: postingURL });
  const pdf = { name: 'cv.pdf', base64: Buffer.from('%PDF-1.7\ntest\n%%EOF').toString('base64') };
  const submitting = service.run('submit', { id: session.id, submission_approved: true, pdf,
    answers: { f0: 'A', f1: 'a@example.com', f2: '+10000000000', f4: 'f4', f6: false } });
  await Promise.race([submitting.then(() => assert.fail("submitted too early")), (async () => { for (let i = 0; !confirm && i < 400; i += 1) await new Promise((resolve) => setTimeout(resolve, 5)); })()]);
  assert.ok(confirm, 'the submission started');
  const stopping = service.shutdown();
  confirm();
  await Promise.all([submitting, stopping]);
  assert.deepEqual(saved, ['unknown', 'submitted']);
});
