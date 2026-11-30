// `cvs generate` in-process with a scripted engine and a synthetic memory.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createFakeEngine, EngineError } from '@cv-studio/core/engine';
import { openMemory } from '@cv-studio/core/memory';
import { run } from '../src/main.js';
import { dbIn, tempDir } from './_helpers.js';

function seed(dir) {
  const memory = openMemory({ path: dbIn(dir) });
  const proposal = memory.propose([
    { op: 'upsert_entry', entry: { id: 'profile', category: 'profile', extra: { name: 'Test Person', email: 't@example.com' } } },
    { op: 'upsert_entry', entry: { id: 'project-x', category: 'project', title: 'X' } },
    { op: 'upsert_fact', fact: { id: 'project-x.f1', entry_id: 'project-x', kind: 'description', text: 'Built X.' } },
  ], { actor: 'test' });
  assert.equal(proposal.ok, true, JSON.stringify(proposal.errors));
  memory.commit(proposal.id, { actor: 'test' });
  memory.close();
}

const replies = {
  requirements: { company: 'Co', role: 'Dev', requirements: [{ id: 'x', text: 'X', priority: 'must', interpretation: false, kind: 'skill' }] },
  evidence: { items: [{ requirement_id: 'x', match: 'supported', fact_ids: ['project-x.f1'], rationale: 'Built it.' }] },
  draft: { sections: [{ title: 'Projects', items: [{ entry_id: 'project-x', heading: 'X', bullets: [{ text: 'Built X.', fact_ids: ['project-x.f1'] }] }] }], skills: [] },
};

async function cvs(dir, engine, ...args) {
  let out = '';
  let err = '';
  const code = await run(args, { out: (s) => (out += s), err: (s) => (err += s), env: { CV_STUDIO_DATA: dir }, engine });
  return { code, out, err };
}

test('generate writes the two files and reports the folder', async (t) => {
  const dir = tempDir(t);
  seed(dir);
  const vacancy = path.join(dir, 'job.txt');
  fs.writeFileSync(vacancy, 'We need X.');
  const r = await cvs(dir, createFakeEngine({ replies }), 'generate', vacancy, '--company', 'Co', '--role', 'Dev', '--out', path.join(dir, 'out'), '--no-fit', '--json');
  assert.equal(r.code, 0, r.err);
  const result = JSON.parse(r.out);
  assert.equal(result.status, 'ok');
  assert.match(fs.readFileSync(path.join(result.directory, 'resume.md'), 'utf8'), /^# Test Person/);
});

test('generate reports an engine failure and writes nothing', async (t) => {
  const dir = tempDir(t);
  seed(dir);
  const vacancy = path.join(dir, 'job.json');
  fs.writeFileSync(vacancy, JSON.stringify({ company: 'Co', role: 'Dev', text: 'We need X.' }));
  const engine = { complete: async () => { throw new EngineError('quota'); } };
  const r = await cvs(dir, engine, 'generate', vacancy, '--out', path.join(dir, 'out'), '--no-fit', '--json');
  assert.equal(r.code, 1);
  assert.equal(JSON.parse(r.out).code, 'quota');
  assert.equal(fs.existsSync(path.join(dir, 'out')), false);
});

test('generate needs a vacancy', async (t) => {
  const r = await cvs(tempDir(t), null, 'generate');
  assert.equal(r.code, 2);
});
