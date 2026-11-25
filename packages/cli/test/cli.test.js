import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { openMemory } from '@cv-studio/core/memory';
import { FIXTURE, copyFixture, cvs, dbIn, snapshotOf, tempDir } from './helpers.js';

function hashDir(dir) {
  const h = crypto.createHash('sha256');
  for (const name of fs.readdirSync(dir).sort()) {
    h.update(name).update(fs.readFileSync(path.join(dir, name)));
  }
  return h.digest('hex');
}

test('dry run prints the report and writes nothing', async (t) => {
  const data = path.join(tempDir(t), 'data');
  const before = hashDir(FIXTURE);
  const r = await cvs(data, 'memory', 'import', FIXTURE, '--allow-unmapped');
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(r.out, /Dry run/);
  assert.match(r.out, /Dry run only: nothing was written/);
  assert.equal(fs.existsSync(data), false, 'no data folder or database is created');
  assert.equal(hashDir(FIXTURE), before, 'the YAML is never modified');
});

test('dry run against an existing empty database leaves it empty', async (t) => {
  const data = tempDir(t);
  openMemory({ path: dbIn(data) }).close();
  const r = await cvs(data, 'memory', 'import', FIXTURE, '--allow-unmapped');
  assert.equal(r.code, 0, r.err + r.out);
  const memory = openMemory({ path: dbIn(data) });
  try {
    assert.deepEqual(memory.history(), []);
    assert.equal(memory.search('Dana').length, 0);
    assert.doesNotMatch(memory.snapshot(), /Route Planner/);
  } finally {
    memory.close();
  }
});

test('the count report lists expected and mapped counts, unmapped items and warnings', async (t) => {
  const r = await cvs(tempDir(t), 'memory', 'import', FIXTURE, '--allow-unmapped');
  assert.equal(r.code, 0, r.err + r.out);
  for (const category of [
    'award',
    'certification',
    'education',
    'experience',
    'language',
    'profile',
    'project',
    'volunteering',
  ]) {
    assert.match(r.out, new RegExp(`entries \\(${category}\\):\\s+\\d+ / \\d+`));
  }
  assert.doesNotMatch(r.out, /differs/);
  assert.match(r.out, /facts:\s+28 \/ 28/);
  assert.match(r.out, /links:\s+9 \/ 9/);
  assert.match(r.out, /sources:\s+4 \/ 4/);
  assert.match(r.out, /skills:\s+3 \/ 3/);
  assert.match(r.out, /preferences:\s+0 \/ 0/);
  assert.match(
    r.out,
    /Not mapped \(1\), not stored in memory:\n\s+projects\.yaml project-example-router unmappable_blob/,
  );
  assert.match(r.out, /Warnings \(\d+\):/);
});

test('--commit imports with actor cvs-import and keeps private items out of the public snapshot', async (t) => {
  const data = tempDir(t);
  const r = await cvs(data, 'memory', 'import', FIXTURE, '--commit', '--allow-unmapped');
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(r.out, /Committed \d+ changes as cvs-import/);

  const full = await snapshotOf(data);
  assert.match(full, /Route Planner/);
  assert.match(full, /Internal Audit Helper/);
  assert.match(full, /\[private\]/);
  const pub = await snapshotOf(data, '--public');
  assert.match(pub, /Route Planner/);
  assert.doesNotMatch(pub, /Internal Audit Helper|confidential/i);

  const history = await cvs(data, 'memory', 'history', '--limit', '5');
  assert.equal(history.code, 0);
  assert.match(history.out, /cvs-import/);
  const one = await cvs(data, 'memory', 'history', '--id', 'project-example-router');
  assert.match(one.out, /upsert_entry\s+project-example-router/);
  assert.doesNotMatch(
    history.out,
    /audit checklist/,
    'history prints metadata, not record contents',
  );
});

test('refuses a database that already has entries unless --replace', async (t) => {
  const data = tempDir(t);
  assert.equal(
    (await cvs(data, 'memory', 'import', FIXTURE, '--commit', '--allow-unmapped')).code,
    0,
  );
  const before = await snapshotOf(data);

  for (const flags of [['--allow-unmapped'], ['--commit', '--allow-unmapped']]) {
    const again = await cvs(data, 'memory', 'import', FIXTURE, ...flags);
    assert.equal(again.code, 1);
    assert.match(again.err, /already has entries/);
    assert.match(again.err, /--replace/);
  }
  assert.equal(await snapshotOf(data), before, 'refusal changes nothing');

  const replaced = await cvs(
    data,
    'memory',
    'import',
    FIXTURE,
    '--commit',
    '--allow-unmapped',
    '--replace',
  );
  assert.equal(replaced.code, 0, replaced.err + replaced.out);
  assert.match(await snapshotOf(data), /Route Planner/);
});

test('unmapped fields block --commit unless --allow-unmapped', async (t) => {
  const data = tempDir(t);
  for (const flags of [[], ['--commit']]) {
    const r = await cvs(data, 'memory', 'import', FIXTURE, ...flags);
    assert.equal(r.code, 1, flags.join(' '));
    assert.match(r.out, /Not mapped \(1\)/);
    assert.match(r.out, /--allow-unmapped/);
  }
  assert.equal(fs.existsSync(dbIn(data)), false, 'no database file is created');
  assert.match((await cvs(data, 'memory', 'import', '--help')).out, /--allow-unmapped/);
  const ok = await cvs(data, 'memory', 'import', FIXTURE, '--commit', '--allow-unmapped');
  assert.equal(ok.code, 0, ok.err + ok.out);
});

test('--commit is blocked when counts differ, and nothing is written', async (t) => {
  const dir = copyFixture(t);
  fs.appendFileSync(
    path.join(dir, 'skills.yaml'),
    '- id: skill-example-docs\n  name: Docs\n  sources:\n    - kind: self_report\n      supports: Wrote docs.\n',
  );
  const data = tempDir(t);
  const dry = await cvs(data, 'memory', 'import', dir);
  assert.equal(dry.code, 1);
  assert.match(dry.out, /sources:\s+5 \/ 4\s+<-- differs/);
  const r = await cvs(data, 'memory', 'import', dir, '--commit');
  assert.equal(r.code, 1);
  assert.match(r.out, /Nothing was committed/);
  assert.equal(fs.existsSync(dbIn(data)), false, 'no database file is created');
});

test('--commit is blocked by validation errors', async (t) => {
  const dir = copyFixture(t);
  const certs = path.join(dir, 'certifications.yaml');
  fs.writeFileSync(certs, fs.readFileSync(certs, 'utf8').replace('  status: expired\n', ''));
  const data = tempDir(t);
  const r = await cvs(data, 'memory', 'import', dir, '--commit');
  assert.equal(r.code, 1);
  assert.match(r.out, /Errors \(\d+\)/);
  assert.match(r.out, /certification/i);
  assert.match(r.out, /Nothing was committed/);
  assert.equal(fs.existsSync(dbIn(data)), false, 'no database file is created');
});

test('YAML syntax errors are reported, not read as empty', async (t) => {
  const dir = copyFixture(t);
  fs.writeFileSync(path.join(dir, 'awards.yaml'), '- id: award-x\n  title: [unclosed\n');
  const r = await cvs(tempDir(t), 'memory', 'import', dir, '--commit');
  assert.equal(r.code, 1);
  assert.match(r.out, /awards\.yaml/);
});

test('usage errors exit 2', async (t) => {
  const data = tempDir(t);
  assert.equal((await cvs(data)).code, 2);
  assert.equal((await cvs(data, 'bogus')).code, 2);
  assert.equal((await cvs(data, 'memory', 'bogus')).code, 2);
  assert.equal((await cvs(data, 'memory', 'import')).code, 2);
  assert.equal((await cvs(data, 'memory', 'import', FIXTURE, '--nope')).code, 2);
  assert.equal((await cvs(data, 'memory', 'history', '--limit', 'x')).code, 2);
  assert.equal((await cvs(data, 'memory', 'import', '--help')).code, 0);
  assert.match((await cvs(data, 'memory', 'import', '--help')).out, /--replace/);
});

test('read commands fail cleanly without a database', async (t) => {
  const data = path.join(tempDir(t), 'none');
  for (const cmd of ['snapshot', 'history', 'export']) {
    const r = await cvs(data, 'memory', cmd);
    assert.equal(r.code, 1, cmd);
    assert.match(r.err, /No memory database/);
  }
  assert.equal(fs.existsSync(data), false);
});
