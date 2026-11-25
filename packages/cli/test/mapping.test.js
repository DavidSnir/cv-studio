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

test('structured outcomes become one fact with a metric; estimate comes from the text', () => {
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
    estimate: true,
    details: approx,
  });
  assert.equal(facts[1].text, '5 reports — q3');
  assert.equal(facts[1].metric.estimate, false);
  assert.equal(facts[2].metric.estimate, true);
  assert.equal(facts[3].metric, undefined);
  assert.deepEqual(r.expected, r.mapped);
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
  // The evidence_ids of the project is reported and shows as a count difference.
  assert.equal(r.expected.links, 4);
  assert.equal(r.mapped.links, 3);
  assert.ok(r.unmapped.some((u) => u.id === 'p-one' && u.field === 'evidence_ids'));
});

test('unmappable items are reported, and countable ones show as differences', () => {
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
  assert.deepEqual(fields, ['p-one:contributions', 'p-one:deep', 's-one:sources', 's-one:usage']);
  assert.notDeepEqual(r.expected, r.mapped);
});

test('structure problems are errors', () => {
  const r = mapInventory([
    file('projects', { not: 'a list' }),
    file('awards', [{ title: 'No id' }, 'text']),
  ]);
  assert.equal(r.problems.filter((p) => p.level === 'error').length, 3);
});
