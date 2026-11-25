import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SEED, apply, entry, fact, link, open, seeded, skill } from './fixtures.js';

const PRIVATE_OPS = [
  entry({
    id: 'side-gig',
    category: 'experience',
    title: 'Side Gig',
    visibility: 'private',
    start_date: '2019',
  }),
  fact({ entry_id: 'side-gig', text: 'Quietly did freelance work', visibility: 'public' }),
  entry({ id: 'open-job', category: 'experience', title: 'Open Job', start_date: '2018' }),
  fact({ entry_id: 'open-job', text: 'A private detail', visibility: 'private' }),
  fact({ entry_id: 'open-job', text: 'A public detail' }),
  {
    op: 'upsert_source',
    source: {
      entry_id: 'side-gig',
      kind: 'note',
      supports: 'freelance',
      reference: 'secret-ref',
      shareable: true,
    },
  },
  {
    op: 'upsert_source',
    source: {
      entry_id: 'open-job',
      kind: 'link',
      supports: 'job',
      reference: 'https://example.invalid/job',
      shareable: true,
    },
  },
  {
    op: 'upsert_source',
    source: {
      fact_id: 'open-job.f1',
      kind: 'note',
      supports: 'detail',
      reference: 'hidden-ref',
      shareable: false,
    },
  },
  skill({ name: 'Secret Craft', visibility: 'private' }),
  link('side-gig', 'open-job', 'related'),
  link('open-job', 'acme-corp', 'follow_up_of'),
  { op: 'upsert_preference', preference: { id: 'be-brief', rule: 'Be brief', scope: 'style' } },
  {
    op: 'upsert_preference',
    preference: { id: 'old-rule', rule: 'Retired rule', scope: 'wording', active: false },
  },
];

test('snapshot lists profile, entries by category, facts, metrics, skills and preferences', () => {
  const memory = seeded();
  apply(memory, PRIVATE_OPS);
  const text = memory.snapshot();
  assert.match(text, /^# Career memory snapshot/);
  assert.ok(text.indexOf('## Profile') < text.indexOf('## Experience'));
  assert.ok(text.indexOf('## Experience') < text.indexOf('## Project'));
  assert.match(text, /### acme-corp — Engineer @ Acme Corp \(2020-01 – present\)/);
  assert.match(text, /- tools: Python, SQL/);
  assert.match(
    text,
    /- acme-corp\.f1 \[contribution, personal\] Built the nightly report pipeline \{metric: 40 %\}/,
  );
  assert.match(text, /- acme-corp\.f2 \[outcome, team\] Cut report time/);
  assert.match(text, /- widget-tool\.f1 \[contribution, personal\?\] Wrote a small CLI/);
  assert.match(text, /- python: Python \(derived\); evidence: acme-corp/);
  assert.match(text, /- be-brief \[style\]: Be brief/);
  assert.ok(!text.includes('Retired rule'), 'inactive preferences are not listed');
  assert.match(text, /- open-job -follow_up_of-> acme-corp/);
});

test('snapshot marks private items and includes them by default', () => {
  const memory = seeded();
  apply(memory, PRIVATE_OPS);
  const text = memory.snapshot();
  assert.match(text, /### side-gig — Side Gig \(2019 – \?\) \[private\]/);
  assert.match(text, /- open-job\.f1 \[contribution, personal\?\] \[private\] A private detail/);
  assert.match(
    text,
    /side-gig\.f1 .*\[private\] Quietly did freelance work/,
    'private entry makes its public fact private',
  );
  assert.match(text, /- secret-craft: Secret Craft .*\[private\]/);
  assert.match(text, /side-gig\.s1 \(side-gig\) \[note\] \[private\]/);
});

test('snapshot without private items omits them and everything attached to them', () => {
  const memory = seeded();
  apply(memory, PRIVATE_OPS);
  const text = memory.snapshot({ includePrivate: false });
  assert.match(text, /Private items are omitted\./);
  for (const hidden of [
    'side-gig',
    'Side Gig',
    'Quietly did freelance work',
    'A private detail',
    'secret-ref',
    'Secret Craft',
    'secret-craft',
    'hidden-ref',
    '[private]',
  ]) {
    assert.ok(!text.includes(hidden), `"${hidden}" must not appear`);
  }
  assert.match(text, /A public detail/);
  assert.match(text, /example\.invalid\/job/, 'a shareable reference of a public source is shown');
  assert.ok(!text.includes('side-gig -related'), 'links to omitted items are dropped');
  assert.match(text, /- open-job -follow_up_of-> acme-corp/);
});

test('source references are shown only when shareable', () => {
  const memory = seeded();
  apply(memory, PRIVATE_OPS);
  const text = memory.snapshot();
  assert.match(
    text,
    /open-job\.s1 \(open-job\) \[link\] supports: job; shareable, ref: https:\/\/example\.invalid\/job/,
  );
  assert.match(
    text,
    /open-job\.f1\.s1 \(open-job\.f1\) \[note\] \[private\] supports: detail; not shareable/,
  );
  assert.ok(!text.includes('hidden-ref'));
});

test('a public skill supported only by private entries shows no evidence in either mode', () => {
  const memory = seeded();
  apply(memory, PRIVATE_OPS);
  apply(memory, [
    skill({ name: 'Freelancing' }),
    link('freelancing', 'side-gig.f1', 'demonstrates'),
  ]);
  assert.match(memory.snapshot(), /- freelancing: Freelancing \(derived\); evidence: none/);
  assert.match(memory.snapshot({ includePrivate: false }), /evidence: none/);
});

test('snapshot flags entries last confirmed more than 12 months ago', () => {
  const memory = seeded();
  apply(memory, [
    entry({ id: 'old-job', category: 'experience', title: 'Old', last_confirmed: '2024-03' }),
    fact({ entry_id: 'old-job', text: 'x' }),
  ]);
  const text = memory.snapshot();
  assert.match(text, /### old-job — Old \[stale: last confirmed 2024-03\]/);
  assert.ok(!/acme-corp.*\[stale/.test(text), 'a recent entry is not flagged');
});

test('snapshot is deterministic for the same data, whatever order it was written in', () => {
  const a = seeded();
  apply(a, PRIVATE_OPS);
  assert.equal(a.snapshot(), a.snapshot());
  assert.equal(a.snapshot({ includePrivate: false }), a.snapshot({ includePrivate: false }));
  // Same data written in separate commits gives the same text; the clock is injected.
  const b = open();
  apply(b, SEED);
  for (const op of PRIVATE_OPS) apply(b, [op]);
  assert.equal(a.snapshot(), b.snapshot());
  assert.equal(a.snapshot({ includePrivate: false }), b.snapshot({ includePrivate: false }));
});
