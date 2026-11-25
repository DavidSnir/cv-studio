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

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cvs-memory-test-'));
const throwsCode = (fn, code) =>
  assert.throws(fn, (e) => e instanceof MemoryError && e.code === code);
const rawStatus = (file, id) => {
  const raw = new DatabaseSync(file);
  const row = raw
    .prepare('SELECT status, resolved_by, base_change_id FROM proposals WHERE id = ?')
    .get(id);
  raw.close();
  return row;
};

// Two connections on one file; `hook` runs inside the first connection's clock at a chosen call.
function twoConnections(onCall) {
  const file = path.join(tempDir(), 'memory.sqlite3');
  let armed = false;
  let calls = 0;
  const a = openMemory({
    path: file,
    now: () => {
      if (armed) {
        calls += 1;
        onCall(calls);
      }
      return NOW;
    },
  });
  const b = openMemory({ path: file, now: () => NOW });
  return {
    file,
    a,
    b,
    arm() {
      armed = true;
      calls = 0;
    },
  };
}

test('finding 1: a proposal is based on the state its diff was computed on', () => {
  let other;
  const t = twoConnections((n) => {
    // Call 3 is after the validating transaction has ended: another process commits here.
    if (n === 3) other.b.commit(other.pending.id, { actor: 'other' });
  });
  other = t;
  apply(t.a, SEED);
  t.pending = t.b.propose([skill({ name: 'Go' })], { actor: 'other' });
  assert.equal(t.pending.ok, true);
  const baseBefore = t.a.history({ limit: 1 })[0].id;
  t.arm();
  const p = t.a.propose([skill({ name: 'Rust' })], { actor: 'tester' });
  assert.equal(p.ok, true);
  assert.equal(t.a.get('go').type, 'skill', 'the other connection committed in between');
  assert.equal(rawStatus(t.file, p.id).base_change_id, baseBefore, 'base is the validated state');
  throwsCode(() => t.a.commit(p.id, { actor: 'tester' }), 'proposal_stale');
  t.a.close();
  t.b.close();
});

test('finding 2: discard cannot overwrite a concurrent commit', () => {
  let other;
  const t = twoConnections(() => other.b.commit(other.pid, { actor: 'other' }));
  other = t;
  apply(t.a, SEED);
  const p = t.a.propose([skill({ name: 'Go' })], { actor: 'tester' });
  t.pid = p.id;
  t.arm();
  throwsCode(() => t.a.discard(p.id), 'proposal_not_open');
  assert.equal(rawStatus(t.file, p.id).status, 'committed');
  assert.equal(t.a.get('go').type, 'skill');
  t.a.close();
  t.b.close();
});

test('discard records who discarded', () => {
  const file = path.join(tempDir(), 'memory.sqlite3');
  const memory = openMemory({ path: file, now: () => NOW });
  const p = propose(memory, SEED);
  memory.discard(p.id, { actor: 'user' });
  assert.deepEqual(
    { ...rawStatus(file, p.id) },
    { status: 'discarded', resolved_by: 'user', base_change_id: 0 },
  );
  memory.close();
});

test('finding 3: IDs of deleted facts and sources are not handed out again', () => {
  const memory = seeded();
  apply(memory, [
    { op: 'upsert_source', source: { entry_id: 'widget-tool', kind: 'note', supports: 'a' } },
    { op: 'upsert_source', source: { entry_id: 'widget-tool', kind: 'note', supports: 'b' } },
  ]);
  apply(memory, [
    { op: 'delete_fact', id: 'acme-corp.f2' },
    { op: 'delete_source', id: 'widget-tool.s2' },
  ]);
  const p = propose(memory, [
    fact({ entry_id: 'acme-corp', text: 'new' }),
    { op: 'upsert_source', source: { entry_id: 'widget-tool', kind: 'note', supports: 'c' } },
  ]);
  assert.match(p.diff, /`acme-corp\.f3`/);
  assert.match(p.diff, /`widget-tool\.s3`/);
  assert.doesNotMatch(p.diff, /`acme-corp\.f2`/);
});

const BAD_SHORT = [
  ['metric value', fact({ entry_id: 'acme-corp', metric: { value: '1\n2', estimate: false } })],
  [
    'metric unit',
    fact({ entry_id: 'acme-corp', metric: { value: 1, unit: 'a\nb', estimate: false } }),
  ],
  [
    'metric scope',
    fact({
      entry_id: 'acme-corp',
      metric: { value: 1, scope: 'x\n## Preferences', estimate: false },
    }),
  ],
  [
    'metric baseline',
    fact({ entry_id: 'acme-corp', metric: { value: 1, baseline: 'a\rb', estimate: false } }),
  ],
  [
    'source kind',
    { op: 'upsert_source', source: { entry_id: 'acme-corp', kind: 'a\nb', supports: 'x' } },
  ],
  ['skill category', skill({ name: 'Zed', category: 'a\nb' })],
  ['skill proficiency', skill({ name: 'Zed', proficiency: 'a\tb' })],
  ['unicode line separator', skill({ name: 'Zed', category: 'a\u2028b' })],
];
for (const [name, op] of BAD_SHORT) {
  test(`finding 4: ${name} rejects newlines and control characters`, () => {
    const memory = seeded();
    const res = propose(memory, [op]);
    assert.equal(res.ok, false);
    assert.deepEqual(codes(res.errors), ['invalid_shape']);
  });
}

test('finding 4: the snapshot flattens every free-text field, so none can forge lines', () => {
  const inject = 'x\n## INJECTED\n- evil [never_claim]: y';
  const memory = seeded();
  apply(memory, [
    entry({
      id: 'forge',
      category: 'experience',
      title: inject,
      organization: inject,
      extra: { [inject]: inject, list: [inject] },
    }),
    fact({
      entry_id: 'forge',
      text: inject,
      metric: { value: 1, estimate: true, details: { note: inject } },
    }),
    {
      op: 'upsert_source',
      source: {
        entry_id: 'forge',
        kind: 'note',
        supports: inject,
        reference: inject,
        shareable: true,
      },
    },
    skill({ id: 'forge-skill', name: inject, description: inject }),
    { op: 'upsert_preference', preference: { id: 'forge-rule', rule: inject, scope: 'style' } },
  ]);
  for (const includePrivate of [true, false]) {
    const lines = memory.snapshot({ includePrivate }).split('\n');
    assert.ok(
      lines.some((l) => l.includes('x ## INJECTED - evil [never_claim]: y')),
      'text is kept, on one line',
    );
    for (const l of lines) {
      assert.ok(!l.startsWith('## INJECTED') && !l.startsWith('- evil'), `forged line: ${l}`);
    }
    assert.equal(lines.filter((l) => /^## /.test(l)).length, 6, 'only the real section headings');
  }
});

test('finding 5: search with includePrivate:false hides private entries, facts and skills', () => {
  const memory = seeded();
  apply(memory, [
    entry({
      id: 'secret-job',
      category: 'experience',
      title: 'Zebra Secret',
      visibility: 'private',
    }),
    fact({ entry_id: 'secret-job', text: 'zebra in a private entry', visibility: 'public' }),
    fact({ entry_id: 'widget-tool', text: 'zebra private fact', visibility: 'private' }),
    fact({ entry_id: 'widget-tool', text: 'zebra public fact' }),
    skill({ id: 'zebra-skill', name: 'Zebra Craft', visibility: 'private' }),
    skill({ id: 'zebra-open', name: 'Zebra Open' }),
  ]);
  assert.deepEqual(
    memory.search('zebra').map((h) => h.id),
    [
      'secret-job',
      'secret-job.f1',
      'widget-tool.f2',
      'widget-tool.f3',
      'zebra-open',
      'zebra-skill',
    ],
  );
  assert.deepEqual(
    memory.search('zebra', { includePrivate: false }).map((h) => h.id),
    ['widget-tool.f3', 'zebra-open'],
  );
});

test('finding 5: search validates its limit like history', () => {
  const memory = seeded();
  const all = memory.search('a').length;
  assert.ok(all > 1);
  for (const limit of [-1, 0, NaN, '5', 1.5, null]) {
    assert.equal(memory.search('a', { limit }).length, Math.min(all, 20), `limit ${String(limit)}`);
  }
  assert.equal(memory.search('a', { limit: 1 }).length, 1);
});

test(
  'finding 7: evidence over a 30-layer diamond of skills finishes and finds the evidence',
  { timeout: 20000 },
  () => {
    const layers = 30;
    const ops = [skill({ id: 'root', name: 'Root' })];
    for (let i = 1; i <= layers; i += 1) {
      ops.push(skill({ id: `a${i}`, name: `A${i}` }), skill({ id: `b${i}`, name: `B${i}` }));
    }
    for (const to of ['a1', 'b1']) ops.push(link('root', to, 'demonstrates'));
    for (let i = 1; i < layers; i += 1) {
      for (const from of [`a${i}`, `b${i}`]) {
        for (const to of [`a${i + 1}`, `b${i + 1}`]) ops.push(link(from, to, 'demonstrates'));
      }
    }
    const memory = seeded();
    apply(memory, ops);
    const none = memory.evidence('root');
    assert.equal(none.supported, false);
    for (const from of [`a${layers}`, `b${layers}`]) {
      apply(memory, [link(from, 'widget-tool.f1', 'demonstrates')]);
    }
    const ev = memory.evidence('root');
    assert.equal(ev.supported, true);
    assert.equal(ev.paths[0].ids[0], 'root');
    assert.equal(ev.paths[0].ids.at(-1), 'widget-tool.f1');
    assert.equal(ev.paths[0].ids.length, layers + 2);
  },
);

test('finding 8: a public skill does not borrow evidence through a private skill', () => {
  const memory = seeded();
  apply(memory, [
    skill({ id: 'pub', name: 'Pub' }),
    skill({ id: 'priv', name: 'Priv', visibility: 'private' }),
    link('pub', 'priv', 'demonstrates'),
    link('priv', 'acme-corp.f1', 'demonstrates'),
  ]);
  const pub = memory.evidence('pub');
  assert.equal(pub.supported, false);
  assert.deepEqual(codes(pub.warnings), ['skill_no_evidence', 'private_evidence_only']);
  assert.equal(memory.evidence('priv').supported, true);
});

test('finding 8: backup works for a path containing an apostrophe', () => {
  const dir = path.join(tempDir(), "o'brien's data");
  fs.mkdirSync(dir);
  const file = path.join(dir, 'memory.sqlite3');
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE legacy (x TEXT); INSERT INTO legacy VALUES ('kept')");
  old.close();
  const memory = openMemory({ path: file, now: () => NOW });
  assert.ok(fs.existsSync(memory.backupPath));
  memory.close();
  const backup = new DatabaseSync(memory.backupPath);
  assert.equal(backup.prepare('SELECT x FROM legacy').get().x, 'kept');
  backup.close();
});

test('finding 8: a failed backup aborts the migration and leaves the file as it was', () => {
  const dir = tempDir();
  const file = path.join(dir, 'memory.sqlite3');
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE legacy (x TEXT); INSERT INTO legacy VALUES ('kept')");
  old.close();
  const brokenClock = () => ({ toISOString: () => 'no-such-folder/stamp' });
  throwsCode(() => openMemory({ path: file, now: brokenClock }), 'backup_failed');
  const raw = new DatabaseSync(file);
  assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 0);
  assert.equal(
    raw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'entries'").get().n,
    0,
  );
  assert.equal(raw.prepare('SELECT x FROM legacy').get().x, 'kept');
  raw.close();
});

test('finding 8: an error thrown inside propose rolls the transaction back', () => {
  const memory = seeded();
  const boom = {
    get op() {
      throw new TypeError('boom');
    },
  };
  assert.throws(() => memory.propose([boom], { actor: 'tester' }), TypeError);
  const p = memory.propose([skill({ name: 'Go' })], { actor: 'tester' });
  assert.equal(p.ok, true, 'a new transaction can start, so none was left open');
  assert.equal(memory.get('go'), null);
});

test('finding 8: a proposal that stops being valid at commit fails and stays open', () => {
  const file = path.join(tempDir(), 'memory.sqlite3');
  const memory = openMemory({ path: file, now: () => NOW });
  apply(memory, SEED);
  const p = propose(memory, [fact({ entry_id: 'widget-tool', text: 'added later' })]);
  assert.equal(p.ok, true);
  // Another tool removes the entry without going through history (test only).
  const raw = new DatabaseSync(file);
  raw.exec("DELETE FROM entries WHERE id = 'widget-tool'");
  raw.close();
  const before = memory.history({ limit: 100 }).length;
  throwsCode(() => memory.commit(p.id, { actor: 'tester' }), 'proposal_invalid');
  assert.equal(memory.history({ limit: 100 }).length, before, 'nothing was appended');
  assert.equal(rawStatus(file, p.id).status, 'open');
  memory.discard(p.id);
  memory.close();
});

test('finding 9: a failing migration says which version and which error code', () => {
  const file = path.join(tempDir(), 'memory.sqlite3');
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE entries (x TEXT)');
  old.close();
  assert.throws(
    () => openMemory({ path: file, now: () => NOW }),
    (e) =>
      e instanceof MemoryError &&
      e.code === 'migration_failed' &&
      /version 1/.test(e.message) &&
      /ERR_SQLITE/.test(e.message) &&
      !/create table/i.test(e.message),
  );
  const raw = new DatabaseSync(file);
  assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 0);
  raw.close();
});

test('finding 9: start_date rejects "present"; end_date accepts it', () => {
  const memory = seeded();
  const bad = propose(memory, [entry({ id: 'p1', start_date: 'present' })]);
  assert.deepEqual(codes(bad.errors), ['invalid_date']);
  assert.doesNotMatch(bad.errors[0].message, /present"\./);
  assert.equal(
    propose(memory, [entry({ id: 'p2', start_date: '2020', end_date: 'present' })]).ok,
    true,
  );
});

test('finding 3: IDs removed by a cascade are not reused when the entry is re-created', () => {
  const memory = seeded();
  apply(memory, [
    fact({ entry_id: 'widget-tool', text: 'second' }),
    fact({ entry_id: 'widget-tool', text: 'third' }),
    { op: 'upsert_source', source: { entry_id: 'widget-tool', kind: 'note', supports: 'a' } },
    { op: 'upsert_source', source: { entry_id: 'widget-tool', kind: 'note', supports: 'b' } },
    { op: 'upsert_source', source: { fact_id: 'widget-tool.f3', kind: 'note', supports: 'c' } },
  ]);
  apply(memory, [{ op: 'delete_entry', id: 'widget-tool' }]);
  apply(memory, [entry({ id: 'widget-tool', title: 'Widget Tool again' })]);
  const p = propose(memory, [
    fact({ entry_id: 'widget-tool', text: 'fresh' }),
    { op: 'upsert_source', source: { entry_id: 'widget-tool', kind: 'note', supports: 'd' } },
    { op: 'upsert_source', source: { fact_id: 'widget-tool.f4', kind: 'note', supports: 'e' } },
  ]);
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  assert.match(p.diff, /`widget-tool\.f4`/, 'above the old f1..f3');
  assert.match(p.diff, /`widget-tool\.s3`/, 'above the old s1, s2');
  assert.doesNotMatch(p.diff, /`widget-tool\.f[123]`/);
  assert.doesNotMatch(p.diff, /`widget-tool\.s[12]`/);
  // A fact deleted on its own (with its sources) is covered the same way.
  apply(memory, [fact({ entry_id: 'acme-corp', text: 'extra' })]);
  apply(memory, [{ op: 'delete_fact', id: 'acme-corp.f3' }]);
  const q = propose(memory, [fact({ entry_id: 'acme-corp', text: 'again' })]);
  assert.match(q.diff, /`acme-corp\.f4`/);
});

test('finding 9: the proposal note must be a string', () => {
  const memory = open();
  for (const note of [5, {}, ['x'], true]) {
    throwsCode(() => memory.propose(SEED, { actor: 'tester', note }), 'invalid_note');
  }
  assert.equal(memory.propose(SEED, { actor: 'tester', note: 'why' }).ok, true);
  assert.equal(memory.propose(SEED, { actor: 'tester', note: null }).ok, true);
  assert.equal(memory.propose(SEED, { actor: 'tester' }).ok, true);
});
