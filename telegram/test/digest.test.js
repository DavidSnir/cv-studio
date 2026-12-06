import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  batchJobs, createDigestService, jobCard, noNewJobsMessage, warningLines,
} from '../src/digest.js';
import { openStore } from '../src/store.js';
import { deferred, errorWithStatus, identity, job } from './helpers.js';

function digestConfig(overrides = {}) {
  return {
    digest: {
      emptyNotify: true,
      batchSize: 2,
      batchCharacters: 1000,
      throttleMs: 0,
      ...overrides.digest,
    },
    job: { keywords: 'DevOps Junior', country: 'il', pages: 1, maxRequests: 6, ...overrides.job },
  };
}

async function openTemporaryStore(t) {
  const directory = await mkdtemp(join(tmpdir(), 'cv-studio-telegram-'));
  const store = openStore(join(directory, '.local', 'state.sqlite3'));
  t.after(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => {});
  });
  return store;
}

function clock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 6, 15, 5, 0, tick++));
}

test('jobCard keeps posting text on one line and tolerates missing fields', () => {
  assert.equal(jobCard({ title: 'מנתח/ת', company: 'Ness', relevant: true }), 'מנתח/ת — Ness\nlevel not stated');
  assert.equal(jobCard({ title: 'Dev', relevant: true, seniority: 'Junior' }), 'Dev\nJunior');
  assert.equal(jobCard({ title: 'Dev' }), 'Dev');
  assert.equal(jobCard({ title: 'Dev', company: 'Acme', location: 'Haifa', seniority: 'Junior', experience: '1–2 years' }), 'Dev — Acme\nHaifa · Junior · needs 1–2 years');
  assert.equal(jobCard({ title: 'Dev', company: 'Acme', location: 'Tel Aviv', seniority: 'Junior' }), 'Dev — Acme\nTel Aviv · Junior');
  assert.equal(jobCard({ title: 'Dev' }), 'Dev');
  assert.equal(jobCard({}), 'Untitled role');
  assert.equal(jobCard({ title: `A\n${'x'.repeat(400)}`, company: 'B\nC' }).includes('\n'), false);
  assert.match(jobCard({ title: `A\n${'x'.repeat(400)}`, company: 'B\nC' }), /^A x+ — B C$/);
  assert.ok(jobCard({ title: `A\n${'x'.repeat(400)}`, company: 'B\nC' }).length <= 363);
});

test('batchJobs makes bounded batches without dropping jobs', () => {
  const jobs = Array.from({ length: 7 }, (_, index) => job(identity(String(index)), { title: `Role ${index}` }));
  const batches = batchJobs(jobs, { maxJobs: 3, maxCharacters: 10_000 });
  assert.equal(batches.length, 3);
  assert.deepEqual(batches.map((batch) => batch.length), [3, 3, 1]);
  assert.deepEqual(batches.flat().map((item) => item.title), jobs.map((item) => item.title));

  const characterBatches = batchJobs(jobs, { maxJobs: 8, maxCharacters: 80 });
  assert.ok(characterBatches.length > 1);
  assert.equal(characterBatches.flat().length, jobs.length);
  assert.deepEqual(batchJobs([], {}), []);
});

test('warningLines and noNewJobsMessage state coverage limits honestly', () => {
  const lines = warningLines({
    status: 'partial',
    limits: ['max_requests', 'max_pages'],
    failed_extractions: 2,
    serper: {
      request_attempts: 4,
      reported_credits: 40,
      uncertain_requests: 1,
      responses_without_credit_count: 1,
    },
  }, []);
  const text = lines.join('\n');
  assert.match(text, /Coverage is not exhaustive/);
  assert.match(text, /partial/);
  assert.match(text, /max_requests/);
  assert.match(text, /2 discovered postings/);
  assert.match(text, /Serper request attempts: 4/);
  assert.match(text, /uncertain credit use: 1/);
  assert.match(noNewJobsMessage({ status: 'partial' }), /coverage is not exhaustive/);
  assert.doesNotMatch(noNewJobsMessage({ status: 'completed' }), /partial/);
});

test('a digest delivers every new job once and then only later arrivals', async (t) => {
  const store = await openTemporaryStore(t);
  const first = [job(identity('a')), job(identity('b')), job(identity('c'))];
  const later = [...first, job(identity('d'))];
  let searchResult = { summary: { status: 'completed' }, jobs: first, failures: [] };
  const searches = [];
  const jobHub = {
    async search(options) {
      searches.push(options);
      return searchResult;
    },
  };
  const batches = [];
  const notes = [];
  let batchCalls = 0;
  const service = createDigestService({
    store,
    jobHub,
    config: digestConfig(),
    deliverBatch: async (jobs, meta) => {
      batchCalls += 1;
      batches.push({ jobs, meta });
    },
    notify: async (text) => { notes.push(text); },
    now: clock(),
    sleep: async () => {},
  });

  const firstReport = await service.run('manual');
  assert.equal(firstReport.status, 'completed');
  assert.equal(firstReport.newJobs, 3);
  assert.equal(firstReport.delivered, 3);
  assert.deepEqual(batches.map((batch) => batch.meta.total), [2, 2]);
  assert.deepEqual(batches.flatMap((batch) => batch.jobs.map((item) => item.identity)), first.map((item) => item.identity));
  assert.deepEqual(searches, [digestConfig().job]);
  assert.equal(store.isDelivered(first[0].identity), true);
  assert.match(notes.at(-1), /Coverage is not exhaustive/);

  searchResult = { summary: { status: 'completed' }, jobs: later, failures: [] };
  const secondReport = await service.run('scheduled');
  assert.equal(secondReport.newJobs, 1);
  assert.equal(secondReport.delivered, 1);
  assert.equal(batchCalls, 3);
  assert.deepEqual(batches.at(-1).jobs.map((item) => item.identity), [identity('d')]);
  assert.equal(store.digestRun(secondReport.runId).status, 'completed');
});

test('a digest keeps duplicate search results out of delivery', async (t) => {
  const store = await openTemporaryStore(t);
  const repeated = job(identity('e'));
  const service = createDigestService({
    store,
    jobHub: { search: async () => ({ summary: {}, jobs: [repeated, repeated, { title: 'missing identity' }] }) },
    config: digestConfig(),
    deliverBatch: async () => {},
    notify: async () => {},
    now: clock(),
  });
  const report = await service.run();
  assert.equal(report.newJobs, 1);
  assert.equal(report.delivered, 1);
});

test('empty searches notify only when configured and never mark anything delivered', async (t) => {
  const store = await openTemporaryStore(t);
  const notes = [];
  const service = createDigestService({
    store,
    jobHub: { search: async () => ({ summary: { status: 'completed' }, jobs: [] }) },
    config: digestConfig({ digest: { emptyNotify: false } }),
    deliverBatch: async () => { throw new Error('must not deliver'); },
    notify: async (text) => { notes.push(text); },
    now: clock(),
  });
  const report = await service.run();
  assert.equal(report.newJobs, 0);
  assert.equal(notes.some((note) => note.startsWith('No new jobs')), false);
  assert.match(notes[0], /Coverage is not exhaustive/);
  assert.equal(store.lastDigestRun().status, 'completed');
});

test('empty searches explain partial coverage when notification is enabled', async (t) => {
  const store = await openTemporaryStore(t);
  const notes = [];
  const service = createDigestService({
    store,
    jobHub: { search: async () => ({ summary: { status: 'partial' }, jobs: [] }) },
    config: digestConfig(),
    deliverBatch: async () => {},
    notify: async (text) => { notes.push(text); },
    now: clock(),
  });
  await service.run();
  assert.match(notes[0], /No new jobs/);
  assert.match(notes[0], /coverage is not exhaustive/);
});

test('a failed search is recorded once and is not retried automatically', async (t) => {
  const store = await openTemporaryStore(t);
  const notes = [];
  let searches = 0;
  const service = createDigestService({
    store,
    jobHub: {
      async search() {
        searches += 1;
        throw errorWithStatus('Serper is unavailable.', 503);
      },
    },
    config: digestConfig(),
    deliverBatch: async () => {},
    notify: async (text) => { notes.push(text); },
    now: clock(),
  });
  const report = await service.run('scheduled');
  assert.equal(report.status, 'failed');
  assert.equal(searches, 1);
  const run = store.digestRun(report.runId);
  assert.equal(run.status, 'failed');
  assert.match(run.error, /Serper is unavailable/);
  assert.match(notes[0], /No automatic retry/);
});

test('delivery failures preserve undelivered jobs for the next search', async (t) => {
  const store = await openTemporaryStore(t);
  const jobs = ['a', 'b', 'c', 'd', 'e'].map((character) => job(identity(character)));
  const notes = [];
  let calls = 0;
  const service = createDigestService({
    store,
    jobHub: { search: async () => ({ summary: { status: 'completed' }, jobs }) },
    config: digestConfig(),
    deliverBatch: async () => {
      calls += 1;
      if (calls === 2) throw new Error('Telegram rejected the message.');
    },
    notify: async (text) => { notes.push(text); },
    now: clock(),
  });
  const report = await service.run();
  assert.equal(report.status, 'partial');
  assert.equal(report.delivered, 2);
  assert.equal(report.newJobs, 5);
  for (const item of jobs.slice(0, 2)) assert.equal(store.isDelivered(item.identity), true);
  for (const item of jobs.slice(2)) assert.equal(store.isDelivered(item.identity), false);
  assert.match(notes[0], /Telegram rejected the message/);
  assert.match(notes[0], /remain queued/);
  assert.equal(store.digestRun(report.runId).status, 'partial');
});

test('a concurrent digest returns skipped while the first is running', async (t) => {
  const store = await openTemporaryStore(t);
  const pending = deferred();
  let searches = 0;
  const service = createDigestService({
    store,
    jobHub: {
      async search() {
        searches += 1;
        return pending.promise;
      },
    },
    config: digestConfig(),
    deliverBatch: async () => {},
    notify: async () => {},
    now: clock(),
  });
  const first = service.run();
  const second = await service.run();
  assert.equal(second.skipped, true);
  pending.resolve({ summary: {}, jobs: [] });
  const report = await first;
  assert.equal(report.status, 'completed');
  assert.equal(searches, 1);
});

test('unexpected bookkeeping failures end the run without leaving it running', async (t) => {
  const store = await openTemporaryStore(t);
  const original = store.markDelivered;
  store.markDelivered = () => { throw new Error('disk unavailable'); };
  t.after(() => { store.markDelivered = original; });
  const notes = [];
  const service = createDigestService({
    store,
    jobHub: { search: async () => ({ summary: { status: 'completed' }, jobs: [job(identity('f'))] }) },
    config: digestConfig(),
    deliverBatch: async () => {},
    notify: async (text) => { notes.push(text); },
    now: clock(),
  });
  const report = await service.run();
  assert.equal(report.status, 'partial');
  assert.equal(store.lastDigestRun().status, 'partial');
  assert.match(notes[0], /remain queued/);
  assert.equal(store.pendingDeliveries().length, 1);
});

test('failed deliveries survive restart and are sent before a different next search', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'cv-studio-telegram-'));
  const path = join(directory, 'state.sqlite3');
  let store = openStore(path);
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  const original = job(identity('a'));
  const config = digestConfig();
  await createDigestService({
    store, config, jobHub: { search: async () => ({ jobs: [original] }) },
    deliverBatch: async () => { throw new Error('offline'); }, notify: async () => {},
  }).run();
  store.close();
  store = openStore(path);
  store.recover();
  assert.deepEqual(store.pendingDeliveries().map((row) => row.identity), [original.identity]);
  const events = [];
  const recovered = createDigestService({
    store, config,
    jobHub: {
      async detail(id) { assert.equal(id, original.identity); return original; },
      async search() { events.push('new search'); return { jobs: [] }; },
    },
    deliverBatch: async (batch) => { events.push(batch[0].identity); }, notify: async () => {},
  });
  const result = await recovered.run();
  assert.deepEqual(events, [original.identity, 'new search']);
  assert.equal(result.delivered, 1);
  assert.deepEqual(store.pendingDeliveries(), []);
  assert.equal(store.isDelivered(original.identity), true);
});

test('a failing pending delivery never starts another paid search', async (t) => {
  const store = await openTemporaryStore(t);
  store.enqueueDeliveries([job(identity('b'))]);
  let searches = 0;
  const service = createDigestService({
    store, config: digestConfig(),
    jobHub: { detail: async () => job(identity('b')), search: async () => { searches++; } },
    deliverBatch: async () => { throw new Error('offline'); }, notify: async () => {},
  });
  assert.equal((await service.run()).status, 'partial');
  assert.equal(searches, 0);
  assert.equal(store.pendingDeliveries().length, 1);
});
