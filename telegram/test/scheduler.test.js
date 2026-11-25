import assert from 'node:assert/strict';
import test from 'node:test';
import { createScheduler } from '../src/scheduler.js';
import { deferred } from './helpers.js';

function harness(overrides = {}) {
  let lastStarted = overrides.lastStarted ?? null;
  const calls = [];
  const logger = { error: (...args) => calls.push({ level: 'error', args }) };
  const store = { lastDigestStartedAt: () => lastStarted };
  const scheduler = createScheduler({
    times: ['08:00', '20:00'],
    timezone: 'Asia/Jerusalem',
    enabled: true,
    graceMinutes: 30,
    store,
    onDue: async (trigger) => {
      if (overrides.onDue) return overrides.onDue(trigger);
      calls.push({ level: 'run', trigger });
    },
    now: () => new Date('2026-07-15T05:10:00.000Z'),
    logger,
    ...overrides.scheduler,
  });
  return {
    scheduler,
    calls,
    setLastStarted(value) { lastStarted = value; },
  };
}

test('latestScheduled and nextRun honor the configured timezone', () => {
  const { scheduler } = harness();
  assert.equal(scheduler.latestScheduled(new Date('2026-07-15T05:10:00.000Z')).toISOString(), '2026-07-15T05:00:00.000Z');
  assert.equal(scheduler.latestScheduled(new Date('2026-07-15T17:10:00.000Z')).toISOString(), '2026-07-15T17:00:00.000Z');
  assert.equal(scheduler.nextRun(new Date('2026-07-15T18:30:00.000Z')).toISOString(), '2026-07-16T05:00:00.000Z');
  scheduler.stop();
});

test('nextRun follows daylight-saving changes in Asia/Jerusalem', () => {
  const { scheduler } = harness();
  const beforeSpring = scheduler.nextRun(new Date('2026-03-26T19:00:00.000Z'));
  assert.equal(beforeSpring.toISOString(), '2026-03-27T05:00:00.000Z');
  const afterAutumn = scheduler.nextRun(new Date('2026-10-24T18:00:00.000Z'));
  assert.equal(afterAutumn.toISOString(), '2026-10-25T06:00:00.000Z');
  const formatted = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(afterAutumn);
  assert.equal(formatted, '08:00');
  scheduler.stop();
});

test('catch-up runs a recently missed digest exactly once', async () => {
  const { scheduler, calls } = harness();
  const result = await scheduler.catchUp(new Date('2026-07-15T05:10:00.000Z'));
  assert.equal(result.ran, true);
  assert.equal(result.latest.toISOString(), '2026-07-15T05:00:00.000Z');
  assert.deepEqual(calls, [{ level: 'run', trigger: 'catchup' }]);
  scheduler.stop();
});

test('catch-up respects the grace window and prior runs', async () => {
  const outside = harness();
  const outsideResult = await outside.scheduler.catchUp(new Date('2026-07-15T06:01:00.000Z'));
  assert.equal(outsideResult.ran, false);
  assert.equal(outsideResult.reason, 'outside-grace');
  assert.deepEqual(outside.calls, []);
  outside.scheduler.stop();

  const already = harness({ lastStarted: '2026-07-15T05:05:00.000Z' });
  const alreadyResult = await already.scheduler.catchUp(new Date('2026-07-15T05:10:00.000Z'));
  assert.equal(alreadyResult.ran, false);
  assert.equal(alreadyResult.reason, 'already-ran');
  assert.deepEqual(already.calls, []);
  already.scheduler.stop();
});

test('disabled and already-running schedulers do not start a catch-up', async () => {
  const disabled = harness({ scheduler: { enabled: false } });
  const disabledResult = await disabled.scheduler.catchUp(new Date('2026-07-15T05:10:00.000Z'));
  assert.deepEqual(disabledResult, { ran: false, reason: 'disabled' });
  disabled.scheduler.stop();

  const pending = deferred();
  const running = harness({ onDue: () => pending.promise });
  const first = running.scheduler.catchUp(new Date('2026-07-15T05:10:00.000Z'));
  const second = await running.scheduler.catchUp(new Date('2026-07-15T05:10:00.000Z'));
  assert.equal(second.ran, false);
  assert.equal(second.reason, 'running');
  pending.resolve();
  assert.equal((await first).ran, true);
  running.scheduler.stop();
});

test('start, pause, and resume control future scheduled runs', async () => {
  const { scheduler } = harness();
  const started = scheduler.start();
  assert.equal(started.enabled, true);
  assert.ok(started.next instanceof Date);

  scheduler.pause();
  assert.equal(scheduler.enabled, false);
  const pausedResult = await scheduler.catchUp(new Date('2026-07-15T05:10:00.000Z'));
  assert.equal(pausedResult.reason, 'disabled');

  scheduler.resume();
  assert.equal(scheduler.enabled, true);
  scheduler.stop();
});

test('trigger errors are logged but do not leave the scheduler running', async () => {
  const { scheduler, calls } = harness({
    onDue: async () => { throw new Error('digest exploded'); },
  });
  const result = await scheduler.catchUp(new Date('2026-07-15T05:10:00.000Z'));
  assert.equal(result.ran, true);
  assert.equal(scheduler.running, false);
  assert.equal(calls[0].level, 'error');
  scheduler.stop();
});
