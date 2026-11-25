import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftSchema, evidenceSchema, requirementsSchema } from '../schemas.js';

const requirements = {
  company: 'Example Ltd', role: 'Analyst',
  requirements: [{ id: 'sql', text: 'SQL', priority: 'must', interpretation: false, kind: 'skill' }],
};
const evidence = { items: [{ requirement_id: 'sql', match: 'supported', fact_ids: ['a.f1'], rationale: 'Used SQL.' }] };
const draft = {
  sections: [{ title: 'Experience', items: [{ heading: 'Intern', entry_id: 'a', bullets: [{ text: 'Wrote queries.', fact_ids: ['a.f1'] }] }] }],
  skills: [{ name: 'SQL', evidence_ids: ['a.f1'] }],
};

test('schemas accept valid examples', () => {
  assert.ok(requirementsSchema.safeParse(requirements).success);
  assert.ok(evidenceSchema.safeParse(evidence).success);
  assert.ok(draftSchema.safeParse(draft).success);
});

test('schemas reject bad enums, missing fact ids and extra keys', () => {
  const bad = structuredClone(requirements);
  bad.requirements[0].priority = 'nice';
  assert.equal(requirementsSchema.safeParse(bad).success, false);
  const badMatch = structuredClone(evidence);
  badMatch.items[0].match = 'maybe';
  assert.equal(evidenceSchema.safeParse(badMatch).success, false);
  const noIds = structuredClone(draft);
  noIds.sections[0].items[0].bullets[0].fact_ids = [];
  assert.equal(draftSchema.safeParse(noIds).success, false);
  const noSkillIds = structuredClone(draft);
  noSkillIds.skills[0].evidence_ids = [];
  assert.equal(draftSchema.safeParse(noSkillIds).success, false);
  assert.equal(requirementsSchema.safeParse({ ...requirements, extra: 1 }).success, false);
  const nested = structuredClone(draft);
  nested.sections[0].items[0].bullets[0].note = 'x';
  assert.equal(draftSchema.safeParse(nested).success, false);
});

test('evidence schema enforces the final shape', () => {
  const notEv = { items: [{ requirement_id: 'sql', match: 'not_evidenced', fact_ids: ['a.f1'], rationale: 'x' }] };
  assert.equal(evidenceSchema.safeParse(notEv).success, false, 'not_evidenced with fact ids');
  const noIds = { items: [{ requirement_id: 'sql', match: 'partial', fact_ids: [], rationale: 'x' }] };
  assert.equal(evidenceSchema.safeParse(noIds).success, false, 'partial without fact ids');
  assert.ok(evidenceSchema.safeParse({ items: [{ requirement_id: 'sql', match: 'not_evidenced', fact_ids: [], rationale: 'x' }] }).success);
  const dup = { items: [evidence.items[0], evidence.items[0]] };
  assert.equal(evidenceSchema.safeParse(dup).success, false, 'duplicate requirement_id');
  assert.equal(evidenceSchema.safeParse({ items: [] }).success, false, 'empty items');
});

test('requirements schema needs unique kebab-case ids', () => {
  const dup = structuredClone(requirements);
  dup.requirements.push({ ...dup.requirements[0] });
  assert.equal(requirementsSchema.safeParse(dup).success, false);
  const bad = structuredClone(requirements);
  bad.requirements[0].id = 'Not Kebab';
  assert.equal(requirementsSchema.safeParse(bad).success, false);
});

test('draft items need at least one bullet', () => {
  const empty = structuredClone(draft);
  empty.sections[0].items[0].bullets = [];
  assert.equal(draftSchema.safeParse(empty).success, false);
});
