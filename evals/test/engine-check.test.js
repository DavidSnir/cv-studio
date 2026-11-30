import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFakeEngine, EngineError } from '@cv-studio/core/engine';
import { listVacancies, loadFixtureMemory } from '../fixtures/index.js';
import {
  exitCode, formatSummary, main, runEngineCheck,
} from '../run-engine-check.mjs';

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function goodReplies() {
  const memory = loadFixtureMemory();
  const fact = memory.list({ includePrivate: false }).facts[0];
  memory.close();
  return {
    requirements: { company: 'X', role: 'Y', requirements: [{ id: 'r1', text: 'T', priority: 'must', interpretation: false, kind: 'skill' }] },
    evidence: { items: [{ requirement_id: 'r1', match: 'supported', fact_ids: [fact.id], rationale: 'ok' }] },
    draft: {
      sections: [{ title: 'Experience', items: [{ entry_id: fact.entry_id, bullets: [{ text: 'b', fact_ids: [fact.id] }] }] }],
      skills: [{ name: 'S', evidence_ids: [fact.id] }],
    },
  };
}

test('writes a result file with per-step records', async (t) => {
  const out = tmp(t);
  const replies = goodReplies();
  const vacancies = listVacancies().slice(0, 2);
  const { file, report } = await runEngineCheck({
    engine: createFakeEngine({ replies }), vacancies, outDir: out, now: new Date('2026-11-25T10:00:00Z'),
  });
  assert.equal(path.basename(file), 'engine-check-2026-11-25.json');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.kind, 'engine-check');
  assert.equal(saved.vacancies.length, 2);
  assert.equal(saved.summary.completed, 2);
  for (const v of saved.vacancies) {
    assert.equal(v.status, 'ok');
    for (const name of ['requirements', 'evidence', 'draft']) {
      assert.equal(v.steps[name].valid, true);
      assert.equal(v.steps[name].attempts, 1);
      assert.equal(v.steps[name].ids_ok, true);
    }
  }
  assert.equal(report.summary.step_valid_rate.draft, 1);
  const second = await runEngineCheck({
    engine: createFakeEngine({ replies }), vacancies: vacancies.slice(0, 1), outDir: out, now: new Date('2026-11-25T11:00:00Z'),
  });
  assert.equal(path.basename(second.file), 'engine-check-2026-11-25-2.json');
  assert.match(formatSummary(second), /Result:/);
});

test('records ids that do not exist in the public memory', async (t) => {
  const replies = goodReplies();
  replies.evidence = { items: [{ requirement_id: 'r1', match: 'supported', fact_ids: ['nope.f9'], rationale: 'x' }] };
  replies.draft.sections[0].items[0].bullets[0].fact_ids = ['nope.f8'];
  const { report } = await runEngineCheck({
    engine: createFakeEngine({ replies }), vacancies: listVacancies().slice(0, 1), outDir: tmp(t),
  });
  const { steps } = report.vacancies[0];
  assert.equal(steps.evidence.valid, true);
  assert.equal(steps.evidence.ids_ok, false);
  assert.match(steps.evidence.invalid_ids[0], /nope\.f9/);
  assert.equal(steps.draft.ids_ok, false);
});

test('stops on quota, keeps partial results and prints a resume hint', async (t) => {
  const replies = goodReplies();
  const vacancies = listVacancies().slice(0, 3);
  let calls = 0;
  const engine = createFakeEngine({
    replies: ({ name }) => {
      calls += 1;
      if (calls > 3) throw new EngineError('quota', { retryAfterMs: 1000 });
      return replies[name];
    },
  });
  const { file, report, stopped } = await runEngineCheck({ engine, vacancies, outDir: tmp(t) });
  assert.equal(calls, 4, 'no automatic retry and no further vacancy');
  assert.equal(report.vacancies.length, 2);
  assert.equal(report.vacancies[0].status, 'ok');
  assert.equal(report.vacancies[1].status, 'quota');
  assert.equal(report.vacancies[1].steps.requirements.code, 'quota');
  assert.equal(report.summary.completed, 1);
  assert.equal(stopped.code, 'quota');
  assert.deepEqual(stopped.remaining, [vacancies[2].id]);
  assert.ok(fs.existsSync(file));
  assert.match(formatSummary({ file, report, stopped }), new RegExp(`--only ${vacancies[1].id},${vacancies[2].id}`));
});

test('--only limits the run', async (t) => {
  const vacancies = listVacancies();
  const { report } = await runEngineCheck({
    engine: createFakeEngine({ replies: goodReplies() }), vacancies, only: [vacancies[3].id], outDir: tmp(t),
  });
  assert.deepEqual(report.vacancies.map((v) => v.id), [vacancies[3].id]);
});

test('a non-coded error is recorded as failed and the file is still written', async (t) => {
  const replies = goodReplies();
  const engine = createFakeEngine({
    replies: ({ name }) => { if (name === 'evidence') throw new TypeError('boom'); return replies[name]; },
  });
  const { file, report, stopped } = await runEngineCheck({ engine, vacancies: listVacancies().slice(0, 2), outDir: tmp(t) });
  assert.ok(fs.existsSync(file));
  assert.equal(stopped, null);
  assert.equal(report.vacancies.length, 2, 'moves on to the next vacancy');
  assert.equal(report.vacancies[0].status, 'failed');
  assert.equal(report.vacancies[0].steps.evidence.code, 'unknown');
  assert.equal(exitCode({ report, stopped }), 1);
});

test('an invalid_output step is recorded with its attempts', async (t) => {
  const replies = goodReplies();
  replies.evidence = { items: [] };
  const { report } = await runEngineCheck({
    engine: createFakeEngine({ replies }), vacancies: listVacancies().slice(0, 1), outDir: tmp(t),
  });
  const step = report.vacancies[0].steps.evidence;
  assert.equal(step.valid, false);
  assert.equal(step.code, 'invalid_output');
  assert.equal(report.vacancies[0].status, 'failed');
  assert.equal(report.vacancies[0].steps.draft, undefined);
});

for (const code of ['auth', 'aborted', 'unavailable']) {
  test(`stops on ${code}`, async (t) => {
    const engine = createFakeEngine({ replies: () => { throw new EngineError(code); } });
    const { report, stopped } = await runEngineCheck({ engine, vacancies: listVacancies().slice(0, 3), outDir: tmp(t) });
    assert.equal(report.vacancies.length, 1);
    assert.equal(stopped.code, code);
    assert.equal(exitCode({ report, stopped }), 2);
  });
}

test('unknown --only ids fail and write no file', async (t) => {
  const out = tmp(t);
  await assert.rejects(
    runEngineCheck({ engine: createFakeEngine({ replies: goodReplies() }), only: ['nope'], outDir: out }),
    /Unknown vacancy id: nope/,
  );
  assert.deepEqual(fs.readdirSync(out), []);
});

test('records the opencode version and checks entry and requirement coverage', async (t) => {
  const replies = goodReplies();
  replies.requirements.requirements.push({ id: 'r2', text: 'T2', priority: 'must', interpretation: false, kind: 'skill' });
  const { report } = await runEngineCheck({
    engine: createFakeEngine({ replies }), vacancies: listVacancies().slice(0, 1), outDir: tmp(t), opencodeVersion: '9.9.9',
  });
  assert.equal(report.opencode_version, '9.9.9');
  assert.match(report.vacancies[0].steps.evidence.invalid_ids[0], /r2 not covered/);
});

test('flags a bullet fact that belongs to another entry', async (t) => {
  const replies = goodReplies();
  replies.draft.sections[0].items[0].entry_id = 'some-other-entry';
  const memory = loadFixtureMemory();
  replies.draft.sections[0].items[0].entry_id = memory.list({ includePrivate: false }).entries
    .find((e) => e.id !== replies.draft.sections[0].items[0].bullets[0].fact_ids[0].split('.')[0]).id;
  memory.close();
  const { report } = await runEngineCheck({
    engine: createFakeEngine({ replies }), vacancies: listVacancies().slice(0, 1), outDir: tmp(t),
  });
  assert.match(report.vacancies[0].steps.draft.invalid_ids.join(' '), /is not under \(or linked to\) entry/);
});

test('main rejects bad arguments before doing anything', async (t) => {
  const out = tmp(t);
  const makeClient = async () => ({ server: { info: async () => ({ version: '1.0.0' }) } });
  const stdout = { write() {} };
  await assert.rejects(main(['--model', 'a/b', '--transport', 'carrier-pigeon', '--out', out], { makeClient, stdout }), /--transport/);
  await assert.rejects(main(['--model', 'nomodel', '--out', out], { makeClient, stdout }), /Model must use/);
  await assert.rejects(main(['--model', 'a/b', '--only', 'nope', '--out', out], { makeClient, stdout }), /Unknown vacancy id/);
  assert.deepEqual(fs.readdirSync(out), []);
});

test('checkIds accepts skill/entry ids and facts from linked entries, flags unlinked ones', async () => {
  const { checkIds, groundingWarnings } = await import('../run-engine-check.mjs');
  const ids = {
    facts: new Set(['p.f1', 'q.f1']), entries: new Set(['job', 'p', 'q']), skills: new Set(['skill-x']),
    factEntry: new Map([['p.f1', 'p'], ['q.f1', 'q']]),
    linked: new Map([['job', new Set(['p'])], ['p', new Set(['job'])]]),
    factText: new Map([['p.f1', 'Cut a process from 2 hours to 10 minutes in Excel']]),
  };
  const draft = (factIds, text = 'Cut a process to 10 minutes in Excel') => ({
    sections: [{ title: 't', items: [{ entry_id: 'job', bullets: [{ text, fact_ids: factIds }] }] }],
    skills: [{ name: 'X', evidence_ids: ['skill-x'] }],
  });
  assert.deepEqual(checkIds('draft', draft(['p.f1', 'job']), ids, new Set()), []);
  assert.match(checkIds('draft', draft(['q.f1']), ids, new Set()).join(), /not under \(or linked to\)/);
  assert.match(checkIds('draft', draft(['nope']), ids, new Set()).join(), /unknown id nope/);
  assert.deepEqual(groundingWarnings(draft(['p.f1']), ids), []);
  const w = groundingWarnings(draft(['p.f1'], 'Cut a process to 90% using Kubernetes'), ids);
  assert.equal(w.length, 1);
  assert.match(w[0].split('not in cited facts:')[1], /90%/);
  assert.match(w[0].split('not in cited facts:')[1], /Kubernetes/);
  // whole-token match: "10" must not be satisfied by "100"
  assert.equal(groundingWarnings(draft(['p.f1'], 'Helped 100 users'), ids).length, 1);
});
