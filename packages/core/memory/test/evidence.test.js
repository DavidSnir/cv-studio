import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryError } from '../index.js';
import { apply, codes, entry, fact, link, open, seeded, skill } from './fixtures.js';

test('evidence via a demonstrates link to a fact', () => {
  const memory = seeded();
  apply(memory, [skill({ name: 'Testing' }), link('testing', 'widget-tool.f1', 'demonstrates')]);
  const ev = memory.evidence('testing');
  assert.equal(ev.supported, true);
  assert.deepEqual(ev.paths, [{ via: 'link', ids: ['testing', 'widget-tool.f1'] }]);
  assert.deepEqual(ev.warnings, []);
});

test('evidence via a demonstrates link to an entry', () => {
  const memory = seeded();
  apply(memory, [skill({ name: 'Testing' }), link('testing', 'widget-tool', 'demonstrates')]);
  assert.deepEqual(memory.evidence('testing').paths, [
    { via: 'link', ids: ['testing', 'widget-tool'] },
  ]);
});

test('evidence via entry tools, case-insensitive, found by name or ID', () => {
  const memory = seeded();
  const byId = memory.evidence('python');
  assert.deepEqual(byId.paths, [{ via: 'tools', ids: ['python', 'acme-corp'] }]);
  assert.deepEqual(memory.evidence('PYTHON').skill.id, 'python');
  apply(memory, [skill({ name: 'sql' })]);
  assert.equal(
    memory.evidence('SQL').supported,
    true,
    'tools list says "SQL", skill name is "sql"',
  );
});

test('evidence follows skill chains', () => {
  const memory = seeded();
  apply(memory, [
    skill({ name: 'Data Work' }),
    skill({ name: 'Reporting' }),
    link('data-work', 'reporting', 'demonstrates'),
    link('reporting', 'acme-corp.f1', 'demonstrates'),
  ]);
  const ev = memory.evidence('data-work');
  assert.equal(ev.supported, true);
  assert.deepEqual(ev.paths, [{ via: 'link', ids: ['data-work', 'reporting', 'acme-corp.f1'] }]);
});

test('evidence ignores cycles through skills', () => {
  const memory = seeded();
  apply(memory, [
    skill({ name: 'Alpha' }),
    skill({ name: 'Beta' }),
    link('alpha', 'beta', 'demonstrates'),
    link('beta', 'alpha', 'demonstrates'),
  ]);
  const cyc = memory.evidence('alpha');
  assert.equal(cyc.supported, false, 'a cycle alone is not evidence');
  assert.deepEqual(codes(cyc.warnings), ['skill_no_evidence']);

  apply(memory, [link('beta', 'widget-tool.f1', 'demonstrates')]);
  assert.deepEqual(memory.evidence('alpha').paths, [
    { via: 'link', ids: ['alpha', 'beta', 'widget-tool.f1'] },
  ]);
  assert.deepEqual(memory.evidence('beta').paths, [
    { via: 'link', ids: ['beta', 'widget-tool.f1'] },
  ]);
});

test('link and tool paths are both reported', () => {
  const memory = seeded();
  apply(memory, [link('python', 'widget-tool.f1', 'demonstrates')]);
  const ev = memory.evidence('python');
  assert.deepEqual(
    ev.paths.map((p) => p.via),
    ['link', 'tools'],
  );
});

test('only public entries and facts support a public skill', () => {
  const memory = seeded();
  apply(memory, [
    entry({ id: 'secret-job', category: 'experience', title: 'Secret', visibility: 'private' }),
    fact({ entry_id: 'secret-job', text: 'x', visibility: 'public' }),
    skill({ name: 'Cobol' }),
    skill({ id: 'cobol-private', name: 'Cobol Private', visibility: 'private' }),
    link('cobol', 'secret-job.f1', 'demonstrates'),
    link('cobol-private', 'secret-job.f1', 'demonstrates'),
  ]);
  const pub = memory.evidence('cobol');
  assert.equal(pub.supported, false);
  assert.deepEqual(codes(pub.warnings), ['skill_no_evidence', 'private_evidence_only']);
  assert.equal(memory.evidence('cobol-private').supported, true);
});

test('a private fact in a public entry does not support a public skill either', () => {
  const memory = seeded();
  apply(memory, [
    fact({ entry_id: 'widget-tool', text: 'confidential detail', visibility: 'private' }),
    skill({ name: 'Secrecy' }),
    link('secrecy', 'widget-tool.f2', 'demonstrates'),
  ]);
  assert.equal(memory.evidence('secrecy').supported, false);
});

test('an unsupported skill and an unknown skill', () => {
  const memory = seeded();
  apply(memory, [skill({ name: 'Haskell' })]);
  const ev = memory.evidence('haskell');
  assert.equal(ev.supported, false);
  assert.deepEqual(ev.paths, []);
  assert.deepEqual(codes(ev.warnings), ['skill_no_evidence']);
  assert.throws(
    () => memory.evidence('missing'),
    (e) => e instanceof MemoryError && e.code === 'not_found',
  );
  assert.throws(() => open().evidence(undefined), MemoryError);
});
