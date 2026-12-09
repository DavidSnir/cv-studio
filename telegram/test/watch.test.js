import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadConfig } from '../src/config.js';
import { openStore } from '../src/store.js';
import {
  createWatchLoop, createWatchService, keepJob, searchTerm, watchTerms,
} from '../src/watch.js';
import { identity, job } from './helpers.js';

const watchConfig = {
  digest: { batchSize: 2, batchCharacters: 1000, throttleMs: 0 },
  watch: {
    keywords: ['junior software engineer', 'junior DevOps'], location: 'Israel', hours: 24, results: 25,
    intervalMinutes: 10, maxPerRun: 3, failureNoticeAfter: 2,
  },
};

async function openTemporaryStore(t) {
  const directory = await mkdtemp(join(tmpdir(), 'cv-studio-telegram-'));
  const store = openStore(join(directory, '.local', 'state.sqlite3'));
  t.after(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => {});
  });
  return store;
}

function fakeHub(handler) {
  const calls = [];
  return {
    calls,
    async boards(payload) {
      calls.push(payload);
      return handler(payload, calls.length);
    },
  };
}

const found = (...jobs) => ({
  summary: { sites: [{ site: 'indeed', found: jobs.length, failed: false }] },
  jobs: jobs.map((item) => ({ relevant: true, ...item })),
});
const blocked = () => ({ summary: { sites: [{ site: 'indeed', found: 0, failed: true }] }, jobs: [] });

function service(store, hub, extra = {}) {
  const sent = [];
  const notes = [];
  const watch = createWatchService({
    store,
    jobHub: hub,
    config: watchConfig,
    deliverBatch: async (batch, meta) => { sent.push({ ids: batch.map((item) => item.identity), meta }); },
    notify: async (text) => { notes.push(text); },
    sleep: async () => {},
    ...extra,
  });
  return { watch, sent, notes };
}

test('the search drops "junior" and only postings Job Hub marks relevant are kept', () => {
  assert.equal(searchTerm('junior software engineer'), 'software engineer');
  assert.equal(searchTerm('Junior DevOps'), 'DevOps');
  assert.equal(searchTerm('junior'), 'junior');
  assert.deepEqual(watchTerms(['junior DevOps', 'DevOps junior', 'entry level DevOps']), ['DevOps']);
  assert.equal(keepJob({ relevant: true }), true);
  for (const value of [{ relevant: false }, {}, null, undefined, { relevant: 'yes' }]) {
    assert.equal(keepJob(value), false);
  }
});

test('the first check only records what exists, then new matching postings are sent once', async (t) => {
  const store = await openTemporaryStore(t);
  const [oldJob, newJob, seniorJob] = ['a', 'b', 'c'].map((c) => identity(c));
  let phase = 'first';
  const hub = fakeHub(() => {
    if (phase === 'first') return found(job(oldJob, { title: 'Software Engineer' }));
    return found(
      job(oldJob, { title: 'Software Engineer' }),
      job(newJob, { title: 'Junior Software Engineer' }),
      job(seniorJob, { title: 'Senior Software Engineer', seniority: 'Senior', relevant: false }),
      job(identity('e'), { title: 'Software Engineer', seniority: null, relevant: false }),
    );
  });
  const { watch, sent, notes } = service(store, hub);

  assert.equal((await watch.run()).status, 'baseline');
  assert.deepEqual(hub.calls.map((call) => call.keywords), ['software engineer', 'DevOps']);
  assert.deepEqual(hub.calls[0], {
    keywords: 'software engineer', location: 'Israel', sites: ['indeed'], results: 25, hours: 24,
  });
  assert.equal(sent.length, 0);
  assert.match(notes[0], /1 current posting recorded/);

  phase = 'next';
  const second = await watch.run();
  assert.deepEqual([second.status, second.delivered], ['completed', 1]);
  assert.deepEqual(sent.map((message) => message.ids), [[newJob]]);
  assert.equal(store.isDelivered(newJob), true);
  assert.equal(store.isDelivered(seniorJob), false);

  assert.equal((await watch.run()).delivered, 0);
  assert.equal(sent.length, 1);
});

test('a run sends at most the cap and leaves the rest for the next check', async (t) => {
  const store = await openTemporaryStore(t);
  store.setSetting('watch_baseline', 'done');
  const ids = ['1', '2', '3', '4', '5'].map((c) => identity(c));
  const hub = fakeHub(() => found(...ids.map((id, index) => job(id, { title: `Software Engineer ${index}` }))));
  const { watch, sent } = service(store, hub);

  assert.equal((await watch.run()).delivered, 3);
  assert.deepEqual(sent.map((message) => message.ids.length), [2, 1]);
  assert.equal((await watch.run()).delivered, 2);
  assert.equal((await watch.run()).delivered, 0);
});

test('a failed Telegram delivery is retried by the next check', async (t) => {
  const store = await openTemporaryStore(t);
  store.setSetting('watch_baseline', 'done');
  const id = identity('d');
  const hub = fakeHub(() => found(job(id, { title: 'Software Engineer' })));
  let broken = true;
  const { watch, sent } = service(store, hub, {
    deliverBatch: async (batch, meta) => {
      if (broken) throw new Error('telegram down');
      sent.push({ ids: batch.map((item) => item.identity), meta });
    },
  });
  await assert.rejects(() => watch.run(), /telegram down/);
  assert.equal(store.isDelivered(id), false);
  broken = false;
  assert.equal((await watch.run()).delivered, 1);
  assert.equal(store.isDelivered(id), true);
});

test('repeated blocks send one notice, and recovery sends one more', async (t) => {
  const store = await openTemporaryStore(t);
  store.setSetting('watch_baseline', 'done');
  let mode = 'blocked';
  const hub = fakeHub(() => {
    if (mode === 'throws') throw new Error('synthetic-detail-must-not-leak');
    return mode === 'blocked' ? blocked() : found();
  });
  const { watch, notes } = service(store, hub);

  assert.equal((await watch.run()).status, 'failed');
  assert.equal(notes.length, 0);
  mode = 'throws';
  await watch.run();
  await watch.run();
  assert.equal(notes.length, 1);
  assert.match(notes[0], /failed 2 checks in a row/);
  assert.equal(notes[0].includes('synthetic-detail'), false);
  mode = 'ok';
  await watch.run();
  assert.equal(notes.length, 2);
  assert.match(notes[1], /working again/);
});

test('a failed first check does not record a baseline', async (t) => {
  const store = await openTemporaryStore(t);
  const hub = fakeHub(() => blocked());
  const { watch, notes } = service(store, hub);
  await watch.run();
  assert.equal(store.getSetting('watch_baseline'), null);
  assert.equal(notes.length, 0);
});

test('LinkedIn joins a running Indeed watch with its own interval, baseline and failures', async (t) => {
  const store = await openTemporaryStore(t);
  store.setSetting('watch_baseline', 'done');
  const [indeedJob, oldLinked, newLinked] = ['a', 'b', 'c'].map((c) => identity(c));
  let clock = 1_000_000_000;
  let linked = [oldLinked];
  let blockLinkedIn = false;
  const hub = fakeHub(({ sites: [site] }) => {
    if (site === 'indeed') return found(job(indeedJob, { source: 'indeed' }));
    if (blockLinkedIn) return { summary: { sites: [{ site, found: 0, failed: true }] }, jobs: [] };
    return found(...linked.map((id) => job(id, { source: 'linkedin' })));
  });
  const config = {
    ...watchConfig,
    watch: { ...watchConfig.watch, keywords: ['DevOps'], linkedin: { enabled: true, keyword: 'Junior', intervalMinutes: 60 } },
  };
  const { watch, sent, notes } = service(store, hub, { config, now: () => clock });

  // The first LinkedIn check records its postings while Indeed keeps sending.
  assert.equal((await watch.run()).delivered, 1);
  assert.deepEqual(hub.calls[1], { keywords: 'Junior', location: 'Israel', sites: ['linkedin'], results: 25, hours: 24 });
  assert.deepEqual(sent[0].ids, [indeedJob]);
  assert.match(notes[0], /LinkedIn watch started: Junior in Israel, every 60 minutes\. 1 current posting recorded/);

  linked = [oldLinked, newLinked];
  clock += 59 * 60_000;
  assert.equal((await watch.run()).delivered, 0);
  assert.equal(hub.calls.filter((call) => call.sites[0] === 'linkedin').length, 1);
  clock += 60_000;
  assert.equal((await watch.run()).delivered, 1);
  assert.deepEqual(sent[1].ids, [newLinked]);

  blockLinkedIn = true;
  for (let check = 0; check < 2; check += 1) {
    clock += 60 * 60_000;
    assert.equal((await watch.run()).status, 'partial');
  }
  assert.equal(notes.length, 2);
  assert.match(notes[1], /LinkedIn watch has failed 2 checks in a row/);
});

test('the loop runs once per interval, never overlaps, and skips while paused', async () => {
  let runs = 0;
  let paused = false;
  const loop = createWatchLoop({
    run: async () => { runs += 1; },
    intervalMs: 10,
    startDelayMs: 1,
    isPaused: () => paused,
  });
  loop.start();
  await new Promise((resolve) => setTimeout(resolve, 80));
  paused = true;
  const whilePaused = runs;
  await new Promise((resolve) => setTimeout(resolve, 40));
  loop.stop();
  assert.ok(whilePaused >= 2);
  assert.ok(runs - whilePaused <= 1);
  const stopped = runs;
  paused = false;
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(runs, stopped);
});

test('watch settings load with safe defaults and reject bad values', () => {
  const base = { TELEGRAM_BOT_TOKEN: '123456789:abcdefghijklmnopqrstuvwxyzABCDEFGH', TELEGRAM_USER_ID: '1' };
  const defaults = loadConfig({ environment: base }).watch;
  assert.equal(defaults.enabled, true);
  assert.equal(loadConfig({ environment: { ...base, WATCH_ENABLED: 'false' } }).watch.enabled, false);
  assert.deepEqual(defaults.keywords, ['junior software engineer', 'junior DevOps', 'junior AI', 'מפתח תוכנה', 'מהנדס תוכנה', 'דבאופס', 'בינה מלאכותית']);
  assert.deepEqual([defaults.intervalMinutes, defaults.hours, defaults.results], [10, 24, 25]);
  assert.deepEqual(defaults.linkedin, { enabled: true, keyword: 'Junior', intervalMinutes: 60 });
  const custom = loadConfig({ environment: { ...base, WATCH_ENABLED: 'yes', WATCH_KEYWORDS: 'a, b ,,c', WATCH_INTERVAL_MINUTES: '15' } }).watch;
  assert.deepEqual([custom.enabled, custom.keywords, custom.intervalMinutes], [true, ['a', 'b', 'c'], 15]);
  for (const bad of [{ WATCH_INTERVAL_MINUTES: '1' }, { WATCH_RESULTS: '26' }, { WATCH_HOURS: '0' }, { WATCH_KEYWORDS: ' , ' }, { WATCH_LINKEDIN_INTERVAL_MINUTES: '10' }, { WATCH_LINKEDIN_KEYWORD: ' ' }]) {
    assert.throws(() => loadConfig({ environment: { ...base, ...bad } }), /WATCH_/);
  }
});
