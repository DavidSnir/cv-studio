import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { withStudio } from '../../packages/core/apps/index.js';
import { openStore } from '../src/store.js';
import { identity } from './helpers.js';

async function openTemporaryStore(t) {
  const directory = await mkdtemp(join(tmpdir(), 'cv-studio-telegram-'));
  const store = openStore(join(directory, '.local', 'state.sqlite3'));
  t.after(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => {});
  });
  return store;
}

test('settings round-trip and can be cleared', async (t) => {
  const store = await openTemporaryStore(t);
  assert.equal(store.getSetting('missing'), null);
  store.setSetting('digest_paused', true);
  assert.equal(store.getSetting('digest_paused'), 'true');
  store.setSetting('digest_paused', 'replaced');
  assert.equal(store.getSetting('digest_paused'), 'replaced');
  store.clearSetting('digest_paused');
  assert.equal(store.getSetting('digest_paused'), null);
});

test('digest runs record start, finish, and the latest start time', async (t) => {
  const store = await openTemporaryStore(t);
  assert.equal(store.lastDigestStartedAt(), null);
  const first = store.startDigestRun('scheduled', '2026-07-15T05:00:00.000Z');
  assert.equal(store.digestRun(first).status, 'running');
  store.finishDigestRun(first, {
    status: 'completed', newJobs: 3, delivered: 3, summary: { status: 'partial' },
    finishedAt: '2026-07-15T05:02:00.000Z',
  });
  const row = store.digestRun(first);
  assert.equal(row.status, 'completed');
  assert.equal(row.new_jobs, 3);
  assert.equal(row.delivered, 3);
  assert.deepEqual(JSON.parse(row.summary_json), { status: 'partial' });

  const second = store.startDigestRun('manual', '2026-07-15T17:00:00.000Z');
  assert.equal(store.lastDigestRun().id, second);
  assert.equal(store.lastDigestStartedAt(), '2026-07-15T17:00:00.000Z');
  store.finishDigestRun(second, { status: 'failed', error: 'offline' });
  assert.equal(store.digestRun(second).error, 'offline');
});

test('delivery deduplication accepts every identity once', async (t) => {
  const store = await openTemporaryStore(t);
  const one = identity('a');
  const two = identity('b');
  const jobs = [{ identity: one }, { identity: two }];

  assert.equal(store.isDelivered(one), false);
  assert.deepEqual(store.filterUndelivered(jobs), jobs);
  assert.equal(store.markDelivered([one, one], null), 1);
  assert.equal(store.markDelivered([one], null), 0);
  assert.equal(store.isDelivered(one), true);
  assert.deepEqual(store.filterUndelivered(jobs), [jobs[1]]);
  assert.throws(() => store.isDelivered('not-an-identity'), /Invalid job identity/);
  assert.throws(() => store.markDelivered(['short'], null), /Invalid job identity/);
  assert.equal(store.markDelivered([], null), 0);
});

test('applications preserve job identity and update only known columns', async (t) => {
  const store = await openTemporaryStore(t);
  const jobIdentity = identity('c');
  const created = store.createApplication({
    jobIdentity,
    slug: 'acme-devops',
    version: 1,
    title: 'DevOps Engineer',
    company: 'Acme',
    jobUrl: 'https://www.comeet.com/jobs/acme/A0.001/dev.123',
    applyUrl: 'https://www.comeet.com/jobs/acme/A0.001/dev.123',
    state: 'drafting',
  });
  assert.equal(created.job_identity, jobIdentity);
  assert.equal(created.version, 1);
  assert.equal(store.applicationForJob(jobIdentity).id, created.id);
  assert.equal(store.application(created.id).title, 'DevOps Engineer');
  assert.equal(store.application('nope'), null);
  assert.equal(store.application(99999), null);

  const updated = store.updateApplication(created.id, {
    state: 'pdf_ready', pdf_path: 'agent/exports/a.pdf', pdf_hash: 'f'.repeat(64),
    message: 'ready', ignored: 'value',
  });
  assert.equal(updated.state, 'pdf_ready');
  assert.equal(updated.pdf_path, 'agent/exports/a.pdf');
  assert.equal(updated.message, 'ready');
  assert.equal('ignored' in updated, false);
  assert.deepEqual(store.applicationSlugs().map((row) => ({ ...row })), [{ slug: 'acme-devops', job_identity: jobIdentity }]);

  assert.throws(() => store.createApplication({
    jobIdentity, slug: 'other', version: 2, title: 'x', company: 'y', jobUrl: 'https://example.com',
  }), /UNIQUE/);
});

test('unfinished applications exclude terminal records', async (t) => {
  const store = await openTemporaryStore(t);
  const states = ['drafting', 'pdf_ready', 'submitted', 'manual', 'cancelled', 'needs_check'];
  for (const [index, state] of states.entries()) {
    store.createApplication({
      jobIdentity: identity(String(index)),
      slug: `job-${index}`,
      version: 1,
      title: `Job ${index}`,
      company: 'Acme',
      jobUrl: 'https://www.comeet.com/jobs/acme/A0.001/dev.123',
      state,
    });
  }
  assert.deepEqual(store.unfinishedApplications().map((row) => row.state).sort(), ['drafting', 'needs_check', 'pdf_ready']);
  assert.equal(store.applications().length, states.length);
});

test('callback tokens are stable, bounded, and unique per kind', async (t) => {
  const store = await openTemporaryStore(t);
  const reference = identity('d');
  const first = store.tokenFor('job', reference);
  assert.match(first, /^[a-f0-9]{16}$/);
  assert.equal(store.tokenFor('job', reference), first);
  assert.deepEqual({ ...store.resolveToken(first) }, { kind: 'job', ref: reference });

  const otherKind = store.tokenFor('application', reference);
  assert.notEqual(otherKind, first);
  assert.deepEqual({ ...store.resolveToken(otherKind) }, { kind: 'application', ref: reference });
  assert.equal(store.resolveToken('not-a-token'), null);
  assert.equal(store.resolveToken('a'.repeat(15)), null);
  assert.equal(store.resolveToken('../state'), null);
});

test('agent turns track running and finished work', async (t) => {
  const store = await openTemporaryStore(t);
  const app = store.createApplication({
    jobIdentity: identity('e'), slug: 'job', version: 1,
    title: 'Role', company: 'Acme', jobUrl: 'https://example.com', sessionId: 'session-1',
  });
  const turn = store.startTurn({ applicationId: app.id, sessionId: 'session-1', kind: 'draft', startedAt: '2026-07-15T05:00:00.000Z' });
  assert.equal(turn.state, 'running');
  assert.equal(store.activeTurn().id, turn.id);
  assert.equal(store.activeTurnForApplication(app.id).id, turn.id);

  const finished = store.finishTurn(turn.id, {
    state: 'completed', lastMessageId: 'message-1', note: 'done', finishedAt: '2026-07-15T05:10:00.000Z',
  });
  assert.equal(finished.state, 'completed');
  assert.equal(finished.last_message_id, 'message-1');
  assert.equal(finished.note, 'done');
  assert.equal(store.activeTurn(), null);
  assert.equal(store.recentTurns(app.id)[0].id, turn.id);
});

test('restart recovery marks every interrupted operation for manual verification', async (t) => {
  const store = await openTemporaryStore(t);
  const jobIdentity = identity('f');
  const app = store.createApplication({
    jobIdentity, slug: 'recovery', version: 2, title: 'Role', company: 'Acme',
    jobUrl: 'https://www.comeet.com/jobs/acme/A0.001/dev.123', sessionId: 'session-1', state: 'applying',
  });
  store.startTurn({ applicationId: app.id, sessionId: 'session-1', kind: 'draft' });
  store.startDigestRun('scheduled', '2026-07-15T05:00:00.000Z');

  const other = store.createApplication({
    jobIdentity: identity('1'), slug: 'draft', version: 1, title: 'Role', company: 'Acme',
    jobUrl: 'https://example.com', state: 'drafting',
  });
  const approved = store.createApplication({
    jobIdentity: identity('2'), slug: 'approved', version: 1, title: 'Role', company: 'Acme',
    jobUrl: 'https://example.com', state: 'approved',
  });
  const awaiting = store.createApplication({
    jobIdentity: identity('3'), slug: 'awaiting', version: 1, title: 'Role', company: 'Acme',
    jobUrl: 'https://example.com', state: 'awaiting_profile',
  });
  const revision = store.createApplication({
    jobIdentity: identity('4'), slug: 'revision', version: 1, title: 'Role', company: 'Acme',
    jobUrl: 'https://example.com', state: 'revision_requested',
  });
  const submitted = store.createApplication({
    jobIdentity: identity('5'), slug: 'submitted', version: 1, title: 'Role', company: 'Acme',
    jobUrl: 'https://example.com', state: 'submitted',
  });

  const report = store.recover('2026-07-15T06:00:00.000Z');
  assert.deepEqual(report, { digests: 1, turns: 1, applications: 5 });
  assert.equal(store.digestRun(1).status, 'failed');
  assert.equal(store.turn(1).state, 'interrupted');
  assert.equal(store.application(app.id).state, 'needs_check');
  assert.match(store.application(app.id).message, /do not resubmit/i);
  assert.equal(store.application(other.id).state, 'drafting_failed');
  assert.equal(store.application(approved.id).state, 'pdf_ready');
  assert.equal(store.application(awaiting.id).state, 'pdf_ready');
  assert.equal(store.application(revision.id).state, 'pdf_ready');
  assert.equal(store.application(submitted.id).state, 'submitted');
});

test('applications are copied to the studio database only when it exists', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cv-tg-studio-'));
  const studioPath = join(dir, 'studio.sqlite3');
  const warnings = [];
  const store = openStore(join(dir, 'telegram.sqlite3'), { studioPath, logger: { warn: (m) => warnings.push(m) } });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const app = store.createApplication({ jobIdentity: 'c'.repeat(64), slug: 'acme-dev', version: 1, title: 'Dev', company: 'Acme', jobUrl: 'https://example.com/j' });
  assert.equal(existsSync(studioPath), false);
  withStudio(studioPath, () => {});
  store.updateApplication(app.id, { state: 'submitted' });
  const events = withStudio(studioPath, (studio) => studio.events(studio.listApplications()[0].id));
  assert.deepEqual(events.map((e) => e.status).sort(), ['applied', 'created', 'submitted']);
  writeFileSync(studioPath, 'not a database');
  assert.equal(store.updateApplication(app.id, { state: 'cancelled' }).state, 'cancelled');
  assert.equal(warnings.length, 1);
});
