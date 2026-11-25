import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryError } from '../index.js';
import { apply, entry, fact, link, seeded } from './fixtures.js';

test('get returns an entry with its facts, sources and links', () => {
  const memory = seeded();
  apply(memory, [
    { op: 'upsert_source', source: { entry_id: 'acme-corp', kind: 'note', supports: 'job' } },
    { op: 'upsert_source', source: { fact_id: 'acme-corp.f1', kind: 'link', supports: 'bullet' } },
    link('widget-tool', 'acme-corp', 'done_during'),
    link('python', 'acme-corp', 'demonstrates'),
  ]);
  const got = memory.get('acme-corp');
  assert.equal(got.type, 'entry');
  assert.equal(got.record.organization, 'Acme Corp');
  assert.deepEqual(
    got.facts.map((f) => f.id),
    ['acme-corp.f1', 'acme-corp.f2'],
  );
  assert.deepEqual(
    got.sources.map((s) => s.id),
    ['acme-corp.s1', 'acme-corp.f1.s1'],
  );
  assert.deepEqual(got.links.out, []);
  assert.deepEqual(
    got.links.in.map((l) => l.from_id),
    ['python', 'widget-tool'],
  );
});

test('get returns facts, skills and preferences, and null for unknown IDs', () => {
  const memory = seeded();
  apply(memory, [
    { op: 'upsert_preference', preference: { id: 'be-brief', rule: 'Be brief', scope: 'style' } },
  ]);
  assert.equal(memory.get('acme-corp.f1').type, 'fact');
  assert.equal(memory.get('acme-corp.f1').record.metric.value, 40);
  assert.equal(memory.get('acme-corp.f1').record.personal, true);
  assert.equal(memory.get('python').type, 'skill');
  assert.equal(memory.get('be-brief').type, 'preference');
  assert.equal(memory.get('nothing'), null);
});

test('a record read back can be proposed again unchanged', () => {
  const memory = seeded();
  const { record } = memory.get('acme-corp');
  const p = memory.propose([{ op: 'upsert_entry', entry: record }], { actor: 'tester' });
  assert.equal(p.ok, true, JSON.stringify(p.errors));
});

test('search is a case-insensitive substring match with snippets and a limit', () => {
  const memory = seeded();
  apply(memory, [fact({ entry_id: 'widget-tool', text: 'Reviewed REPORT code for the team' })]);
  const hits = memory.search('report');
  assert.deepEqual(
    hits.map((h) => `${h.type}:${h.id}`),
    ['fact:acme-corp.f1', 'fact:acme-corp.f2', 'fact:widget-tool.f2'],
  );
  assert.equal(hits[0].entry_id, 'acme-corp');
  assert.match(hits[2].snippet, /REPORT/);
  assert.equal(memory.search('report', { limit: 1 }).length, 1);
  assert.deepEqual(
    memory.search('Acme').map((h) => h.id),
    ['acme-corp'],
  );
  assert.deepEqual(
    memory.search('python').map((h) => h.id),
    ['acme-corp', 'python'],
  );
  assert.deepEqual(memory.search('no such thing'), []);
  assert.throws(
    () => memory.search('  '),
    (e) => e instanceof MemoryError && e.code === 'invalid_query',
  );
});

test('history filters by target, newest first, and honours the limit', () => {
  const memory = seeded();
  apply(memory, [entry({ id: 'widget-tool', title: 'Widget Tool v2' })]);
  const all = memory.history({ limit: 200 });
  assert.ok(all.length >= 8);
  assert.ok(all.every((c, i) => i === 0 || all[i - 1].id > c.id));
  assert.equal(memory.history({ limit: 2 }).length, 2);
  const forEntry = memory.history({ targetId: 'widget-tool' });
  assert.equal(forEntry.length, 2);
  assert.equal(forEntry[0].after.title, 'Widget Tool v2');
  assert.equal(forEntry[0].before.title, 'Widget Tool');
  assert.deepEqual(memory.history({ targetId: 'unknown' }), []);
});

test("link changes are recorded under the link's from_id", () => {
  const memory = seeded();
  apply(memory, [link('python', 'widget-tool', 'related')]);
  const [change] = memory.history({ targetId: 'python', limit: 1 });
  assert.equal(change.op, 'add_link');
  assert.deepEqual(change.after, { from_id: 'python', to_id: 'widget-tool', type: 'related' });
});

test('list returns every record, and without private items drops them and their links', () => {
  const memory = seeded();
  apply(memory, [
    entry({ id: 'secret-job', title: 'Secret', visibility: 'private' }),
    fact({ entry_id: 'secret-job', text: 'Hidden work' }),
    { op: 'upsert_source', source: { entry_id: 'secret-job', kind: 'note', supports: 'job' } },
    link('acme-corp', 'secret-job', 'related'),
  ]);
  const all = memory.list();
  assert.ok(all.entries.some((e) => e.id === 'secret-job'));
  assert.ok(all.links.some((l) => l.to_id === 'secret-job'));
  const pub = memory.list({ includePrivate: false });
  assert.ok(!pub.entries.some((e) => e.id === 'secret-job'));
  assert.ok(!pub.facts.some((f) => f.entry_id === 'secret-job'));
  assert.ok(!pub.sources.some((s) => s.entry_id === 'secret-job'));
  assert.ok(!pub.links.some((l) => l.to_id === 'secret-job' || l.from_id === 'secret-job'));
  assert.ok(pub.entries.some((e) => e.id === 'acme-corp'));
});
