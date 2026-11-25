import assert from 'node:assert/strict';
import test from 'node:test';
import { mapInventory } from '../src/inventory.js';

const file = (name, data) => ({ name, label: `${name}.yaml`, data });
const ops = (result, kind) => result.ops.filter((o) => o.op === kind);

test('categories come from the singular file name; skills are explicit', () => {
  const r = mapInventory([
    file('projects', [{ id: 'p-one', title: 'One' }]),
    file('volunteering', [{ id: 'v-one', title: 'Reader' }]),
    file('publications', [{ id: 'pub-one', title: 'A paper' }]),
    file('skills', [{ id: 'skill-x', name: 'X' }]),
  ]);
  assert.deepEqual(
    ops(r, 'upsert_entry').map((o) => o.entry.category),
    ['project', 'publication', 'volunteering'],
  );
  assert.equal(ops(r, 'upsert_skill')[0].skill.explicit, true);
  assert.deepEqual(r.expected, r.mapped);
});

test('title, organization and date aliases map to columns', () => {
  const r = mapInventory([
    file('certifications', [
      {
        id: 'c-one',
        name: 'Cert',
        issuer: 'Board',
        issued_date: '2020-05',
        expiry_date: '2023',
        status: 'earned',
      },
    ]),
    file('education', [{ id: 'e-one', institution: 'Uni', qualification: 'BSc' }]),
  ]);
  const cert = ops(r, 'upsert_entry').find((o) => o.entry.id === 'c-one').entry;
  assert.equal(cert.title, 'Cert');
  assert.equal(cert.organization, 'Board');
  assert.equal(cert.start_date, '2020-05');
  assert.deepEqual(cert.extra, { expiry_date: '2023', status: 'earned' });
  const edu = ops(r, 'upsert_entry').find((o) => o.entry.id === 'e-one').entry;
  assert.equal(edu.title, 'Uni');
  assert.deepEqual(edu.extra, { qualification: 'BSc' });
});

test('profile keeps contact fields in extra, including name', () => {
  const r = mapInventory([
    file('profile', { name: 'Dana', city: 'X', phone: null, links: [{ label: 'a', url: 'b' }] }),
  ]);
  const e = ops(r, 'upsert_entry')[0].entry;
  assert.equal(e.id, 'profile');
  assert.equal(e.category, 'profile');
  assert.equal(e.title, undefined);
  assert.deepEqual(e.extra, {
    name: 'Dana',
    city: 'X',
    phone: null,
    links: [{ label: 'a', url: 'b' }],
  });
});

test('list and text fields become facts of the right kind, in file order', () => {
  const r = mapInventory([
    file('projects', [
      {
        id: 'p-one',
        title: 'One',
        problem: 'P',
        personal_role: 'R',
        contributions: ['C1', 'C2'],
        team_context: 'T',
        context: 'X',
        methods: ['M'],
      },
    ]),
  ]);
  assert.deepEqual(
    ops(r, 'upsert_fact').map((o) => [o.fact.kind, o.fact.text]),
    [
      ['problem', 'P'],
      ['role', 'R'],
      ['contribution', 'C1'],
      ['contribution', 'C2'],
      ['context', 'T'],
      ['context', 'X'],
      ['method', 'M'],
    ],
  );
});

test('structured outcomes become one fact with a metric; estimate only from an explicit field', () => {
  const approx = {
    value: 30,
    unit: '%',
    scope: 'planning',
    baseline: '10 h',
    text: 'Cut it by about 30%.',
  };
  const exact = { value: 5, unit: 'reports', scope: 'q3' };
  const tilde = { value: 8, text: 'Roughly ~8 children.' };
  const r = mapInventory([
    file('experience', [
      { id: 'e-one', title: 'T', outcomes: [approx, exact, tilde, 'Plain text'] },
    ]),
  ]);
  const facts = ops(r, 'upsert_fact').map((o) => o.fact);
  assert.equal(facts.length, 4);
  assert.deepEqual(facts[0].metric, {
    value: 30,
    unit: '%',
    scope: 'planning',
    baseline: '10 h',
    estimate: false,
    details: approx,
  });
  assert.equal(facts[1].text, '5 reports — q3');
  assert.equal(facts[1].metric.estimate, false);
  assert.equal(facts[2].metric.estimate, false, 'wording is never interpreted');
  assert.equal(facts[3].metric, undefined);
  assert.deepEqual(r.expected, r.mapped);
  // The wording is only reported, as candidates to mark.
  assert.deepEqual(
    r.estimateCandidates.map((c) => c.text),
    ['Cut it by about 30%.', 'Roughly ~8 children.'],
  );
});

test('estimate is true only for an explicit true in estimate, estimated or approximate', () => {
  const r = mapInventory([
    file('experience', [
      {
        id: 'e-one',
        title: 'T',
        outcomes: [
          { value: 1, text: 'A', estimate: true },
          { value: 2, text: 'B', estimated: true },
          { value: 3, text: 'C', approximate: true },
          { value: 4, text: 'about D', estimate: false },
        ],
      },
    ]),
  ]);
  const estimates = ops(r, 'upsert_fact').map((o) => o.fact.metric.estimate);
  assert.deepEqual(estimates, [true, true, true, false]);
  assert.equal(r.estimateCandidates.length, 1);
});

test('team_context is a context fact with personal: false', () => {
  const r = mapInventory([
    file('projects', [{ id: 'p-one', title: 'One', context: 'Mine', team_context: 'Ours' }]),
  ]);
  const facts = ops(r, 'upsert_fact').map((o) => o.fact);
  assert.deepEqual(
    facts.map((f) => [f.kind, f.text, f.personal]),
    [
      ['context', 'Mine', undefined],
      ['context', 'Ours', false],
    ],
  );
});

test('duplicate IDs are errors: within a file, across files, against the profile', () => {
  const r = mapInventory([
    file('profile', { name: 'Dana' }),
    file('projects', [
      { id: 'p-one', title: 'One' },
      { id: 'p-one', title: 'Again' },
      { id: 'profile', title: 'Clash' },
    ]),
    file('awards', [{ id: 'p-one', title: 'Across files' }]),
    file('skills', [{ id: 'p-one', name: 'Skill clash' }]),
  ]);
  const errors = r.problems.filter((p) => p.level === 'error');
  assert.equal(errors.length, 4);
  assert.ok(errors.every((e) => /duplicate/.test(e.message)));
  // The duplicates are not mapped and not expected, so the counts still agree.
  assert.deepEqual(r.expected, r.mapped);
});

test('duplicate preference, fact and source IDs are errors', () => {
  const r = mapInventory([
    file('preferences', [
      { id: 'no-fluff', rule: 'a', scope: 'style' },
      { id: 'no-fluff', rule: 'b', scope: 'style' },
    ]),
    file('projects', [
      {
        id: 'p-one',
        title: 'One',
        facts: [
          {
            id: 'p-one.f1',
            kind: 'other',
            text: 'a',
            sources: [{ id: 'p-one.f1.s1', kind: 'k', supports: 's' }],
          },
          { id: 'p-one.f1', kind: 'other', text: 'b' },
          {
            id: 'p-one.f2',
            kind: 'other',
            text: 'c',
            sources: [{ id: 'p-one.f1.s1', kind: 'k', supports: 's' }],
          },
        ],
        sources: [{ id: 'p-one.s1', kind: 'k', supports: 's' }],
      },
    ]),
  ]);
  const errors = r.problems.filter((p) => p.level === 'error').map((p) => p.message);
  assert.equal(errors.length, 3, errors.join('\n'));
  assert.ok(errors.some((m) => /preference id/.test(m)));
  assert.ok(errors.some((m) => /fact id/.test(m)));
  assert.ok(errors.some((m) => /source id/.test(m)));
  assert.deepEqual(r.expected, r.mapped);
});

test('values that are present but not taken are kept in extra or reported', () => {
  const r = mapInventory([
    file('profile', { id: 'x', name: 'Dana' }),
    file('projects', [
      {
        id: 'p-one',
        title: { nested: 'x' },
        name: 'Real title',
        organization: ['a', 'b'],
        issuer: 'Board',
        extra: 'not a mapping',
        outcomes: [{ value: 1, text: 'T', details: { a: 1 }, stray: 'lost' }],
      },
    ]),
    file('skills', [
      {
        id: 's-one',
        name: ['x'],
        category: { a: 1 },
        proficiency: ['b'],
        description: { c: 1 },
        explicit: 'yes',
      },
    ]),
  ]);
  const project = ops(r, 'upsert_entry').find((o) => o.entry.id === 'p-one').entry;
  assert.equal(project.title, 'Real title');
  assert.equal(project.organization, 'Board');
  assert.deepEqual(project.extra.title, { nested: 'x' });
  assert.deepEqual(project.extra.organization, ['a', 'b']);
  const fields = r.unmapped.map((u) => `${u.id}:${u.field}`);
  for (const f of [
    'profile:id',
    'p-one:extra',
    'p-one:outcomes.stray',
    's-one:name',
    's-one:category',
    's-one:proficiency',
    's-one:description',
    's-one:explicit',
  ]) {
    assert.ok(fields.includes(f), `${f} should be reported: ${fields.join(', ')}`);
  }
  assert.equal(ops(r, 'upsert_skill')[0].skill.explicit, true, 'not coerced from "yes"');
});

test('category: is honoured only in generated files; otherwise it stays in extra', () => {
  const entries = [{ id: 'x-one', title: 'X', category: 'volunteering' }];
  const hand = mapInventory([file('projects', entries)]);
  assert.equal(ops(hand, 'upsert_entry')[0].entry.category, 'project');
  assert.equal(ops(hand, 'upsert_entry')[0].entry.extra.category, 'volunteering');
  const generated = mapInventory([{ ...file('projects', entries), generated: true }]);
  assert.equal(ops(generated, 'upsert_entry')[0].entry.category, 'volunteering');
  assert.deepEqual(generated.expected, generated.mapped);
});

test('unquoted numeric dates and null fields', () => {
  const r = mapInventory([
    file('projects', [
      { id: 'a-one', title: 'A', start_date: 2022, end_date: null, last_confirmed: 2026 },
      { id: 'b-one', title: 'B' },
    ]),
  ]);
  const [a, b] = ops(r, 'upsert_entry').map((o) => o.entry);
  assert.equal(a.start_date, '2022');
  assert.equal(a.last_confirmed, '2026');
  assert.equal(a.end_date, undefined, 'null is the same as missing');
  assert.equal(b.end_date, undefined);
  assert.equal(r.unmapped.length, 0);
});

test('links: related_ids always, evidence_ids only from skills and languages', () => {
  const r = mapInventory([
    file('projects', [
      { id: 'p-one', title: 'One', related_ids: ['e-one'], evidence_ids: ['e-one'] },
    ]),
    file('languages', [{ id: 'l-one', name: 'German', evidence_ids: ['e-one'] }]),
    file('skills', [{ id: 's-one', name: 'S', evidence_ids: ['p-one'] }]),
  ]);
  const links = ops(r, 'add_link').map((o) => `${o.link.from_id}>${o.link.type}>${o.link.to_id}`);
  assert.deepEqual(links.sort(), [
    'l-one>demonstrates>e-one',
    'p-one>related>e-one',
    's-one>demonstrates>p-one',
  ]);
  // The evidence_ids of the project is reported and left out of the expected count.
  assert.equal(r.expected.links, 3);
  assert.equal(r.mapped.links, 3);
  assert.ok(r.unmapped.some((u) => u.id === 'p-one' && u.field === 'evidence_ids'));
});

test('unmappable items are reported and excluded from the expected counts', () => {
  const r = mapInventory([
    file('projects', [
      {
        id: 'p-one',
        title: 'One',
        deep: { a: [{ b: [1] }] },
        contributions: ['ok', { oops: 1 }],
      },
    ]),
    file('skills', [
      { id: 's-one', name: 'S', usage: 'daily', sources: [{ kind: 'self_report', supports: 'x' }] },
    ]),
  ]);
  const fields = r.unmapped.map((u) => `${u.id}:${u.field}`).sort();
  assert.deepEqual(fields, ['p-one:deep', 's-one:sources', 's-one:usage']);
  assert.deepEqual(r.expected, r.mapped);
  // A mapping in a fact list is kept as rendered text, not dropped.
  assert.ok(r.ops.some((o) => o.op === 'upsert_fact' && o.fact.text === 'Oops: 1.'));
});

test('structure problems are errors', () => {
  const r = mapInventory([
    file('projects', { not: 'a list' }),
    file('awards', [{ title: 'No id' }, 'text']),
  ]);
  assert.equal(r.problems.filter((p) => p.level === 'error').length, 3);
});
