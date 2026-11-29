// The generation pipeline with a scripted engine on the synthetic fixture memory.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createFakeEngine, EngineError } from '@cv-studio/core/engine';
import { applicationSlug, dropLast, generate, publicIds } from '@cv-studio/core/generate';
import { listVacancies, loadFixtureMemory } from '../fixtures/index.js';

const memory = loadFixtureMemory();
const fact = memory.list({ includePrivate: false }).facts.find((f) => f.entry_id === 'project-sales-dashboard');
assert.ok(publicIds(memory).facts.has(fact.id));
const vacancy = listVacancies()[0];

const requirements = {
  company: 'Co', role: 'Role',
  requirements: [{ id: 'sql', text: 'SQL', priority: 'must', interpretation: false, kind: 'skill' }],
};
const evidence = { items: [{ requirement_id: 'sql', match: 'supported', fact_ids: [fact.id], rationale: 'Used.' }] };
const draft = (factId = fact.id) => ({
  sections: [{ title: 'Projects', items: [{ entry_id: 'project-sales-dashboard', heading: 'Dashboard', bullets: [{ text: 'Built reports.', fact_ids: [factId] }] }] }],
  skills: [{ name: 'SQL', evidence_ids: [fact.id] }],
});

function setup(t, drafts, extra = {}) {
  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-gen-'));
  t.after(() => fs.rmSync(outRoot, { recursive: true, force: true }));
  const prompts = [];
  let n = 0;
  const engine = createFakeEngine({
    replies: ({ name, prompt }) => {
      prompts.push({ name, prompt });
      if (name === 'requirements') return requirements;
      if (name === 'evidence') return evidence;
      return drafts[Math.min(n++, drafts.length - 1)];
    },
  });
  const run = (options = {}) => generate({ memory, vacancy, engine, outRoot, ...extra, ...options });
  return { outRoot, prompts, run };
}

test('success writes exactly two files into v1, and a second run gets its own application folder', async (t) => {
  const { outRoot, run } = setup(t, [draft()]);
  const first = await run();
  assert.equal(first.status, 'ok');
  assert.equal(first.version, 1);
  assert.deepEqual(fs.readdirSync(first.directory).sort(), ['gaps.md', 'resume.md']);
  const second = await run();
  assert.notEqual(path.dirname(second.directory), path.dirname(first.directory));
  assert.equal(fs.readdirSync(outRoot).length, 2);
});

test('a revision adds the next version beside the previous one and shows it to the model', async (t) => {
  const { run, prompts } = setup(t, [draft()]);
  const first = await run();
  const second = await run({ previous: first.directory, changes: 'Shorter please' });
  assert.equal(second.version, 2);
  assert.equal(path.dirname(second.directory), path.dirname(first.directory));
  assert.match(prompts.at(-1).prompt, /<requested_changes>\nShorter please/);
  assert.match(prompts.at(-1).prompt, /<previous_resume>/);
});

test('a bad draft is repaired with the exact problems', async (t) => {
  const { run, prompts } = setup(t, [draft('made-up.f1'), draft()]);
  assert.equal((await run()).status, 'ok');
  assert.match(prompts.at(-1).prompt, /unknown id made-up\.f1/);
});

test('after two repairs the draft is rejected and nothing is written', async (t) => {
  const { run, outRoot, prompts } = setup(t, [draft('made-up.f1')]);
  const result = await run();
  assert.equal(result.status, 'rejected');
  assert.equal(prompts.filter((p) => p.name === 'draft').length, 3);
  assert.deepEqual(fs.readdirSync(outRoot), []);
});

test('overflow is trimmed, and a draft that still overflows is written with a warning', async (t) => {
  let calls = 0;
  const fits = setup(t, [draft()], { measureFit: async () => (calls++ ? { fits: true } : { fits: false, overflowLines: 4, sections: [] }) });
  const ok = await fits.run();
  assert.equal(ok.pages_fit, true);
  assert.match(fits.prompts.at(-1).prompt, /Remove at least 7 lines/);

  const never = setup(t, [draft()], { measureFit: async () => ({ fits: false, overflowLines: 4, sections: [] }) });
  const long = await never.run();
  assert.equal(long.status, 'ok');
  assert.equal(long.pages_fit, false);
  assert.ok(long.warnings.some((w) => w.code === 'overflow'));
});

test('engine errors pass through and nothing is written', async (t) => {
  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-gen-'));
  t.after(() => fs.rmSync(outRoot, { recursive: true, force: true }));
  const engine = { complete: async () => { throw new EngineError('quota'); } };
  await assert.rejects(generate({ memory, vacancy, engine, outRoot }), { code: 'quota' });
  assert.deepEqual(fs.readdirSync(outRoot), []);
});

test('slugs are ascii and never path-like', () => {
  assert.equal(applicationSlug({ company: '../../Évil Co', role: 'מפתח' }), 'evil-co-unspecified-role');
  assert.ok(applicationSlug({ company: 'a'.repeat(300), role: 'b' }).length <= 100);
});

test('a caller-chosen version folder is written once and never overwritten', async (t) => {
  const { run, outRoot } = setup(t, [draft()]);
  const directory = path.join(outRoot, 'app', 'v3');
  const result = await run({ directory });
  assert.equal(result.version, 3);
  assert.equal(result.directory, path.resolve(directory));
  await assert.rejects(run({ directory }), { code: 'EEXIST' });
});

test('a page-measurement failure keeps the draft and says so', async (t) => {
  const { run } = setup(t, [draft()], { measureFit: async () => { throw new Error('no browser'); } });
  const result = await run();
  assert.equal(result.status, 'ok');
  assert.ok(result.warnings.some((w) => w.code === 'not_measured'));
});

test('a previous folder outside the output root costs no model call', async (t) => {
  const { run, prompts } = setup(t, [draft()]);
  await assert.rejects(run({ previous: os.tmpdir() }), /not inside/);
  assert.equal(prompts.length, 0);
});

test('the last-resort trim removes from the end and stops when nothing spare is left', () => {
  const items = [{ bullets: ['a', 'b'] }, { bullets: ['c'] }];
  const one = dropLast({ sections: [{ items }] });
  assert.deepEqual(one.sections[0].items.map((i) => i.bullets), [['a'], ['c']]);
  const two = dropLast(one);
  assert.deepEqual(two.sections[0].items.map((i) => i.bullets), [['a']]);
  assert.equal(dropLast(two), null);
  assert.equal(items[0].bullets.length, 2, 'the input is not changed');
});
