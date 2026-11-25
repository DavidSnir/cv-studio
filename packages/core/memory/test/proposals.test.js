import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MemoryError, openMemory } from '../index.js';
import {
  NOW,
  SEED,
  apply,
  codes,
  entry,
  fact,
  link,
  open,
  propose,
  seeded,
  skill,
} from './fixtures.js';

const throwsCode = (fn, code) =>
  assert.throws(fn, (e) => e instanceof MemoryError && e.code === code);

test('propose never changes memory and stores an open proposal', () => {
  const memory = open();
  const p = propose(memory, SEED);
  assert.equal(p.ok, true);
  assert.equal(memory.get('acme-corp'), null);
  assert.deepEqual(memory.history(), []);
  assert.match(p.diff, /^# Proposed changes \(7 operations\)/);
  assert.match(p.diff, /upsert_entry `acme-corp`/);
});

test('commit applies the proposal and appends one change row per operation', () => {
  const memory = open();
  const p = propose(memory, SEED, 'agent');
  const { changeIds } = memory.commit(p.id, { actor: 'user' });
  assert.equal(changeIds.length, SEED.length);
  const history = memory.history({ limit: 100 });
  assert.equal(history.length, SEED.length);
  assert.equal(history[0].id, changeIds.at(-1), 'newest first');
  assert.equal(history[0].actor, 'user');
  assert.equal(history[0].proposal_id, p.id);
  assert.equal(history[0].at, NOW.toISOString());
  assert.equal(history.at(-1).op, 'upsert_entry');
  assert.equal(history.at(-1).before, null);
  assert.equal(history.at(-1).after.id, 'profile');
});

test('a changed record records before and after', () => {
  const memory = seeded();
  apply(memory, [
    fact({
      id: 'acme-corp.f2',
      entry_id: 'acme-corp',
      kind: 'outcome',
      text: 'Cut report time by half',
      personal: false,
      position: 1,
    }),
  ]);
  const [change] = memory.history({ targetId: 'acme-corp.f2', limit: 1 });
  assert.equal(change.before.text, 'Cut report time');
  assert.equal(change.after.text, 'Cut report time by half');
  assert.equal(memory.history({ targetId: 'acme-corp.f2' }).length, 2);
});

test('IDs missing from a proposal are assigned and shown in the diff', () => {
  const memory = open();
  const p = propose(memory, [
    entry({ title: 'Side Project' }),
    fact({ entry_id: 'side-project', text: 'first' }),
    fact({ entry_id: 'side-project', text: 'second' }),
    {
      op: 'upsert_source',
      source: { fact_id: 'side-project.f2', kind: 'link', supports: 'second' },
    },
    { op: 'upsert_source', source: { entry_id: 'side-project', kind: 'note', supports: 'all' } },
    skill({ name: 'Rust Lang' }),
    {
      op: 'upsert_preference',
      preference: { rule: 'Never claim managed people', scope: 'never_claim' },
    },
    entry({ title: 'Side Project' }),
  ]);
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  for (const id of [
    'side-project',
    'side-project.f1',
    'side-project.f2',
    'side-project.f2.s1',
    'side-project.s1',
    'rust-lang',
    'never-claim-managed-people',
    'side-project-2',
  ]) {
    assert.ok(p.diff.includes(`\`${id}\``), `diff mentions ${id}`);
  }
  memory.commit(p.id, { actor: 'tester' });
  assert.equal(memory.get('side-project.f2').record.position, 1);
  assert.equal(memory.get('side-project-2').type, 'entry');
});

test('commit fails for an unknown proposal', () => {
  const memory = open();
  throwsCode(() => memory.commit('nope', { actor: 'tester' }), 'proposal_unknown');
  throwsCode(() => memory.discard('nope'), 'proposal_unknown');
});

test('commit fails for a proposal that is already committed or discarded', () => {
  const memory = open();
  const a = propose(memory, SEED);
  memory.commit(a.id, { actor: 'tester' });
  throwsCode(() => memory.commit(a.id, { actor: 'tester' }), 'proposal_not_open');
  throwsCode(() => memory.discard(a.id), 'proposal_not_open');

  const b = propose(memory, [skill({ name: 'Go' })]);
  memory.discard(b.id);
  throwsCode(() => memory.commit(b.id, { actor: 'tester' }), 'proposal_not_open');
  assert.equal(memory.get('go'), null);
});

test('commit fails for a stale proposal, and proposing again works', () => {
  const memory = seeded();
  const a = propose(memory, [skill({ name: 'Go' })]);
  const b = propose(memory, [skill({ name: 'Rust' })]);
  memory.commit(a.id, { actor: 'tester' });
  throwsCode(() => memory.commit(b.id, { actor: 'tester' }), 'proposal_stale');
  assert.equal(memory.get('rust'), null, 'nothing was applied');
  const again = propose(memory, [skill({ name: 'Rust' })]);
  memory.commit(again.id, { actor: 'tester' });
  assert.equal(memory.get('rust').type, 'skill');
});

test('an actor is required for propose and commit', () => {
  const memory = open();
  throwsCode(() => memory.propose(SEED, {}), 'invalid_actor');
  throwsCode(() => memory.propose(SEED, { actor: ' ' }), 'invalid_actor');
  const p = propose(memory, SEED);
  throwsCode(() => memory.commit(p.id, {}), 'invalid_actor');
});

test('an empty or non-array proposal is refused', () => {
  const memory = open();
  throwsCode(() => memory.propose([], { actor: 'tester' }), 'empty_proposal');
  throwsCode(() => memory.propose('x', { actor: 'tester' }), 'empty_proposal');
});

test('a rejected proposal stores nothing and reports op_index', () => {
  const memory = seeded();
  const res = propose(memory, [skill({ name: 'Go' }), fact({ entry_id: 'ghost', text: 'x' })]);
  assert.equal(res.ok, false);
  assert.deepEqual(codes(res.errors), ['missing_reference']);
  assert.equal(res.errors[0].op_index, 1);
  assert.equal(memory.get('go'), null);
});

test('operations apply in order inside one transaction', () => {
  const memory = open();
  // The fact comes before its entry; the final state is what is checked.
  const p = propose(memory, [
    fact({ id: 'late.f1', entry_id: 'late', text: 'x' }),
    entry({ id: 'late', title: 'Late' }),
  ]);
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  const bad = propose(memory, [{ op: 'delete_entry', id: 'nothing-here' }]);
  assert.equal(bad.ok, false);
  assert.equal(bad.errors[0].code, 'not_found');
});

test('delete_entry cascades facts, sources and links, and history keeps what was removed', () => {
  const memory = seeded();
  apply(memory, [
    { op: 'upsert_source', source: { entry_id: 'acme-corp', kind: 'note', supports: 'job' } },
    { op: 'upsert_source', source: { fact_id: 'acme-corp.f1', kind: 'link', supports: 'bullet' } },
    link('widget-tool', 'acme-corp', 'done_during'),
    link('python', 'acme-corp.f1', 'demonstrates'),
    link('acme-corp.f2', 'widget-tool', 'related'),
  ]);
  apply(memory, [{ op: 'delete_entry', id: 'acme-corp' }]);

  assert.equal(memory.get('acme-corp'), null);
  assert.equal(memory.get('acme-corp.f1'), null);
  assert.equal(memory.get('widget-tool').links.out.length, 0);
  assert.equal(memory.get('python').links.out.length, 0);
  assert.equal(memory.get('widget-tool').links.in.length, 0);
  assert.deepEqual(memory.validate().errors, []);

  const [change] = memory.history({ targetId: 'acme-corp', limit: 1 });
  assert.equal(change.op, 'delete_entry');
  assert.equal(change.after, null);
  assert.equal(change.before.cascade.facts.length, 2);
  assert.equal(change.before.cascade.sources.length, 2);
  assert.equal(change.before.cascade.links.length, 3);
});

test('delete_fact and delete_skill cascade too', () => {
  const memory = seeded();
  apply(memory, [
    { op: 'upsert_source', source: { fact_id: 'acme-corp.f1', kind: 'link', supports: 'bullet' } },
    link('python', 'acme-corp.f1', 'demonstrates'),
  ]);
  apply(memory, [{ op: 'delete_fact', id: 'acme-corp.f1' }]);
  assert.equal(memory.get('python').links.out.length, 0);
  assert.equal(memory.get('acme-corp.f1.s1'), null);
  apply(memory, [link('python', 'widget-tool', 'demonstrates')]);
  apply(memory, [{ op: 'delete_skill', id: 'python' }]);
  assert.equal(memory.get('widget-tool').links.in.length, 0);
});

test('remove_link, delete_source and delete_preference work, and missing ones are errors', () => {
  const memory = seeded();
  apply(memory, [
    link('python', 'widget-tool', 'demonstrates'),
    { op: 'upsert_source', source: { entry_id: 'widget-tool', kind: 'note', supports: 'x' } },
    { op: 'upsert_preference', preference: { id: 'be-brief', rule: 'Be brief', scope: 'style' } },
  ]);
  const dup = propose(memory, [link('python', 'widget-tool', 'demonstrates')]);
  assert.deepEqual(codes(dup.errors), ['duplicate_link']);
  apply(memory, [
    { op: 'remove_link', link: { from_id: 'python', to_id: 'widget-tool', type: 'demonstrates' } },
    { op: 'delete_source', id: 'widget-tool.s1' },
    { op: 'delete_preference', id: 'be-brief' },
  ]);
  const missing = propose(memory, [
    { op: 'remove_link', link: { from_id: 'python', to_id: 'widget-tool', type: 'demonstrates' } },
    { op: 'delete_source', id: 'widget-tool.s1' },
    { op: 'delete_preference', id: 'be-brief' },
    { op: 'delete_fact', id: 'x.f1' },
    { op: 'delete_skill', id: 'nope' },
  ]);
  assert.deepEqual(codes(missing.errors), [
    'not_found',
    'not_found',
    'not_found',
    'not_found',
    'not_found',
  ]);
});

test('upserts replace the whole record: omitted optional fields return to their defaults', () => {
  const memory = seeded();
  apply(memory, [entry({ id: 'widget-tool', title: 'Widget Tool' })]);
  const { record } = memory.get('widget-tool');
  assert.equal(record.start_date, null);
  assert.equal(record.visibility, 'public');
  assert.deepEqual(record.extra, {});
  assert.equal(memory.get('widget-tool').facts.length, 1, 'replacing an entry keeps its facts');
});

test('a warning already present in memory is not repeated on unrelated proposals', () => {
  const memory = seeded();
  apply(memory, [entry({ id: 'empty-one', title: 'Empty' })]);
  const p = propose(memory, [skill({ name: 'SQL' })]);
  assert.equal(p.ok, true);
  assert.deepEqual(p.warnings, []);
});

test('errors already stored do not block an unrelated proposal; validate reports them', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cvs-memory-test-'));
  const file = path.join(dir, 'memory.sqlite3');
  const memory = openMemory({ path: file, now: () => NOW });
  apply(memory, SEED);
  // Simulate a bad import by going around the module with a second connection (test only).
  const raw = new DatabaseSync(file);
  raw.exec(
    "INSERT INTO facts VALUES ('ghost.f1', 'ghost', 'other', 'orphan', NULL, NULL, 'public', 0)",
  );
  raw.close();
  assert.deepEqual(codes(memory.validate().errors), ['missing_reference']);
  const ok = propose(memory, [skill({ name: 'Go' })]);
  assert.equal(ok.ok, true);
  const fix = propose(memory, [{ op: 'delete_fact', id: 'ghost.f1' }]);
  assert.equal(fix.ok, true);
  memory.commit(fix.id, { actor: 'tester' });
  assert.deepEqual(memory.validate().errors, []);
  memory.close();
});

test('errors never contain SQL text', () => {
  const memory = open();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cvs-memory-test-'));
  const file = path.join(dir, 'memory.sqlite3');
  const real = openMemory({ path: file, now: () => NOW });
  real.close();
  const raw = new DatabaseSync(file);
  raw.exec('DROP TABLE facts');
  raw.close();
  const broken = openMemory({ path: file, now: () => NOW });
  assert.throws(
    () => broken.snapshot(),
    (e) =>
      e instanceof MemoryError &&
      e.code === 'database_error' &&
      !/select|insert|facts/i.test(e.message),
  );
  broken.close();
  memory.close();
});
