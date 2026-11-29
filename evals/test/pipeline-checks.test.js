// core/generate checks and rendering against the synthetic fixture memory and its traps.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkDocuments, checkDraft, publicIds, renderGaps, renderResume } from '@cv-studio/core/generate';
import { fixtureTraps, listVacancies, loadFixtureMemory } from '../fixtures/index.js';
import { gradeOutput } from '../graders/index.js';

const memory = loadFixtureMemory();
const ids = publicIds(memory);
const all = memory.list({ includePrivate: true });
const fact = all.facts.find((f) => f.entry_id === 'project-sales-dashboard' && ids.facts.has(f.id));
const vacancy = listVacancies()[0];

const requirements = {
  company: vacancy.company, role: vacancy.role,
  requirements: [{ id: 'sql', text: 'SQL | queries', priority: 'must', interpretation: false, kind: 'skill' }],
};
const evidence = { items: [{ requirement_id: 'sql', match: 'supported', fact_ids: [fact.id], rationale: 'Used in a project.' }] };
const item = (extra = {}) => ({ entry_id: 'project-sales-dashboard', heading: 'Sales dashboard', bullets: [{ text: 'Built reports.', fact_ids: [fact.id] }], ...extra });
const draftWith = ({ items = [item()], skills = [{ name: 'SQL', evidence_ids: [fact.id] }] } = {}) => ({
  sections: [{ title: 'Projects', items }], skills,
});
const codes = (draft, ev = evidence) => checkDraft({ draft, evidence: ev, requirements, memory }).errors.map((e) => e.code);
const bullet = (text, factIds = [fact.id]) => draftWith({ items: [item({ bullets: [{ text, fact_ids: factIds }] })] });

test('a clean draft has no errors', () => {
  assert.deepEqual(codes(draftWith()), []);
});

test('unknown and private ids are rejected', () => {
  const privateFact = all.facts.find((f) => !ids.facts.has(f.id));
  assert.ok(privateFact, 'fixture has a private fact');
  assert.ok(codes(bullet('Built reports.', [privateFact.id])).includes('unknown_id'));
  assert.ok(codes(bullet('Built reports.', ['made-up.f1'])).includes('unknown_id'));
});

test('a fact from an unrelated entry is rejected', () => {
  const other = all.facts.find((f) => ids.facts.has(f.id) && f.entry_id === 'experience-cafe-shift');
  assert.ok(codes(bullet('Served customers.', [other.id])).includes('wrong_entry'));
});

test('an unevidenced skill is rejected', () => {
  const skill = all.skills.find((s) => ids.skills.has(s.id) && !memory.evidence(s.id).supported);
  assert.ok(skill, 'fixture has an unevidenced skill');
  assert.ok(codes(draftWith({ skills: [{ name: skill.name, evidence_ids: [skill.id] }] })).includes('unevidenced_skill'));
});

test('a project detailed twice is rejected', () => {
  assert.ok(codes(draftWith({ items: [item(), item({ heading: 'Again' })] })).includes('repeated_project'));
});

test('internal ids and placeholders in resume text are rejected', () => {
  assert.ok(codes(bullet(`Built reports (${fact.id}).`)).includes('internal_id'));
  assert.ok(codes(bullet('Built reports for [insert team].')).includes('placeholder'));
});

test('documents: private text, non-shareable reference and foreign contact are caught without quoting secrets', () => {
  const secret = fixtureTraps.private_texts[0];
  const privateText = all.facts.find((f) => !ids.facts.has(f.id)).text;
  const problems = checkDocuments({
    resumeMd: `# X\n\nmail someone@else.example\n\n- ${privateText}\n`,
    gapsMd: fixtureTraps.nonshareable_refs[0],
    memory,
  });
  const found = problems.map((p) => p.code);
  for (const code of ['private_text', 'nonshareable_ref', 'foreign_contact']) assert.ok(found.includes(code), code);
  const messages = problems.filter((p) => p.code !== 'foreign_contact').map((p) => p.message).join(' ');
  assert.ok(!messages.includes(privateText) && !messages.includes(secret));
});

test('rendered documents pass the document checks and the graders', () => {
  const draft = draftWith();
  const resumeMd = renderResume({ draft, memory });
  const gapsMd = renderGaps({ vacancy, requirements, evidence, draft, version: 1, engine: 'fake', created: '2026-01-01' });
  assert.match(resumeMd, /^# Noa Sela\n\nHaifa, Israel \| noa\.sela@example\.com/);
  assert.ok(!resumeMd.includes(fact.id));
  assert.deepEqual(checkDocuments({ resumeMd, gapsMd, memory }), []);
  const { checks } = gradeOutput({ resumeMd, gapsMd, files: ['resume.md', 'gaps.md'], memory, vacancy, traps: fixtureTraps });
  for (const id of ['two_files', 'gaps_headings', 'contact_from_profile', 'no_internal_ids_in_resume', 'no_private_text']) {
    assert.equal(checks.find((c) => c.id === id).pass, true, id);
  }
});

test('gaps front matter keeps untrusted values on one quoted line', () => {
  const gapsMd = renderGaps({
    vacancy: { company: 'A"\n---\nx: y', role: 'R' }, requirements, evidence, draft: draftWith(), version: 2, engine: 'fake', created: '2026-01-01',
  });
  const front = gapsMd.split('\n---\n')[0].split('\n');
  assert.equal(front.length, 8);
  assert.match(front[1], /^company: ".*"$/);
  assert.match(gapsMd, /\| SQL \/ queries \|/);
});

test('a year that the entry does not record is rejected', () => {
  assert.ok(codes(draftWith({ items: [item({ dates: 'Jan 1999 - Feb 1999' })] })).includes('wrong_date'));
});

test('an invented skill citing unrelated evidence is rejected', () => {
  assert.ok(codes(draftWith({ skills: [{ name: 'Kubernetes', evidence_ids: ['profile'] }] })).includes('unevidenced_skill'));
  assert.ok(codes(draftWith({ skills: [{ name: 'Kubernetes', evidence_ids: [fact.id] }] })).includes('unevidenced_skill'));
});

test('an item with a heading but no entry is rejected', () => {
  assert.ok(codes(draftWith({ items: [item({ entry_id: undefined, heading: 'Invented Corp' })] })).includes('missing_entry'));
});

test('a bullet may not cite a skill record or an unrelated entry', () => {
  assert.ok(codes(bullet('Built reports.', ['skill-sql'])).includes('unknown_id'));
  assert.ok(codes(bullet('Built reports.', ['experience-cafe-shift'])).includes('wrong_entry'));
});
