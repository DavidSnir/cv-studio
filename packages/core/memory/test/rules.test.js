import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, codes, entry, fact, link, propose, seeded, skill } from './fixtures.js';

// Each case: a proposal against the seeded memory and the error codes it must produce.
const ERROR_CASES = [
  ['unknown op', [{ op: 'nope' }], ['unknown_op']],
  ['missing op', [{}], ['unknown_op']],
  ['unknown field', [entry({ id: 'x', colour: 'red' })], ['invalid_shape']],
  ['bad ID pattern', [entry({ id: 'Bad_ID' })], ['invalid_shape']],
  [
    'fact without text',
    [{ op: 'upsert_fact', fact: { entry_id: 'acme-corp', kind: 'other' } }],
    ['invalid_shape'],
  ],
  ['bad fact kind', [fact({ entry_id: 'acme-corp', kind: 'wishful' })], ['invalid_shape']],
  [
    'bad link type',
    [{ op: 'add_link', link: { from_id: 'python', to_id: 'acme-corp', type: 'loves' } }],
    ['invalid_shape'],
  ],
  [
    'metric without estimate',
    [fact({ entry_id: 'acme-corp', metric: { value: 1 } })],
    ['invalid_shape'],
  ],
  ['entry without title', [entry({ id: 'untitled', title: undefined })], ['invalid_shape']],
  ['entry ID used by a skill', [entry({ id: 'python', title: 'Python' })], ['duplicate_id']],
  ['skill ID used by an entry', [skill({ id: 'acme-corp', name: 'Acme' })], ['duplicate_id']],
  ['fact for a missing entry', [fact({ entry_id: 'ghost', text: 'x' })], ['missing_reference']],
  [
    'source for a missing entry',
    [{ op: 'upsert_source', source: { entry_id: 'ghost', kind: 'n', supports: 'x' } }],
    ['missing_reference'],
  ],
  [
    'source for a missing fact',
    [
      {
        op: 'upsert_source',
        source: { id: 'acme-corp.f9.s1', fact_id: 'acme-corp.f9', kind: 'n', supports: 'x' },
      },
    ],
    ['missing_reference'],
  ],
  ['link to a missing ID', [link('python', 'ghost', 'related')], ['missing_reference']],
  ['link from a missing ID', [link('ghost', 'python', 'related')], ['missing_reference']],
  ['link to itself', [link('acme-corp', 'acme-corp', 'related')], ['link_self']],
  ['bad date pattern', [entry({ id: 'd1', start_date: '20-01' })], ['invalid_date']],
  ['month out of range', [entry({ id: 'd2', start_date: '2020-13' })], ['invalid_date']],
  ['day out of range', [entry({ id: 'd3', end_date: '2021-02-30' })], ['invalid_date']],
  ['bad last_confirmed', [entry({ id: 'd4', last_confirmed: 'yesterday' })], ['invalid_date']],
  [
    'end before start',
    [entry({ id: 'd5', start_date: '2022-05', end_date: '2021' })],
    ['date_order'],
  ],
  [
    'certification without status',
    [entry({ id: 'cert-a', category: 'certification', title: 'Cert A' })],
    ['certification_status'],
  ],
  [
    'certification with a wrong status',
    [
      entry({
        id: 'cert-b',
        category: 'certification',
        title: 'Cert B',
        extra: { status: 'maybe' },
      }),
    ],
    ['certification_status'],
  ],
  [
    'demonstrates from a fact',
    [link('acme-corp.f1', 'widget-tool', 'demonstrates')],
    ['demonstrates_from'],
  ],
  [
    'demonstrates from a non-language entry',
    [link('widget-tool', 'acme-corp', 'demonstrates')],
    ['demonstrates_from'],
  ],
  [
    'fact ID with the wrong shape',
    [fact({ id: 'acme-corp.x1', entry_id: 'acme-corp' })],
    ['invalid_id_format'],
  ],
  [
    'fact ID prefix of another entry',
    [fact({ id: 'widget-tool.f7', entry_id: 'acme-corp' })],
    ['invalid_id_format'],
  ],
  [
    'source ID with the wrong owner',
    [
      {
        op: 'upsert_source',
        source: { id: 'widget-tool.s1', entry_id: 'acme-corp', kind: 'n', supports: 'x' },
      },
    ],
    ['invalid_id_format'],
  ],
  [
    'source without an owner',
    [{ op: 'upsert_source', source: { kind: 'n', supports: 'x' } }],
    ['source_owner'],
  ],
  [
    'source whose fact is in another entry',
    [
      {
        op: 'upsert_source',
        source: {
          id: 'acme-corp.f1.s1',
          entry_id: 'widget-tool',
          fact_id: 'acme-corp.f1',
          kind: 'n',
          supports: 'x',
        },
      },
    ],
    ['source_owner'],
  ],
  [
    'profile category with another ID',
    [entry({ id: 'me', category: 'profile' })],
    ['profile_identity'],
  ],
  [
    'profile ID with another category',
    [entry({ id: 'profile', category: 'project', title: 'P' })],
    ['profile_identity'],
  ],
];

for (const [name, ops, expected] of ERROR_CASES) {
  test(`error: ${name}`, () => {
    const memory = seeded();
    const res = propose(memory, ops);
    assert.equal(res.ok, false, 'the proposal must be rejected');
    assert.deepEqual(codes(res.errors), expected, JSON.stringify(res.errors));
    assert.equal(res.errors[0].op_index, 0);
    assert.deepEqual(memory.validate().errors, [], 'memory is unchanged');
  });
}

test('valid edge cases are accepted: demonstrates from a language, dates, certification', () => {
  const memory = seeded();
  const p = propose(memory, [
    entry({
      id: 'hebrew',
      category: 'language',
      title: 'Hebrew',
      extra: { proficiency: 'native' },
    }),
    fact({ entry_id: 'hebrew', kind: 'description', text: 'Native speaker' }),
    link('hebrew', 'acme-corp.f1', 'demonstrates'),
    entry({ id: 'cert-ok', category: 'certification', title: 'Cert', extra: { status: 'earned' } }),
    entry({ id: 'span', start_date: '2020', end_date: '2020-06' }),
    entry({ id: 'span-2', start_date: '2020-05', end_date: '2020' }),
    entry({ id: 'span-3', start_date: '2020-02-29', end_date: 'present' }),
  ]);
  assert.equal(p.ok, true, JSON.stringify(p.errors));
});

test('all errors in a proposal are reported together', () => {
  const memory = seeded();
  const res = propose(memory, [
    entry({ id: 'd1', start_date: '2020-13' }),
    link('python', 'ghost', 'related'),
    { op: 'nope' },
  ]);
  assert.equal(res.ok, false);
  assert.deepEqual(codes(res.errors), ['unknown_op']);
  const res2 = propose(memory, [
    entry({ id: 'd1', start_date: '2020-13' }),
    link('python', 'ghost', 'related'),
  ]);
  assert.deepEqual(codes(res2.errors).sort(), ['invalid_date', 'missing_reference']);
});

test('warning: a skill without evidence', () => {
  const memory = seeded();
  const p = propose(memory, [skill({ name: 'Haskell' })]);
  assert.equal(p.ok, true);
  assert.deepEqual(codes(p.warnings), ['skill_no_evidence']);
  assert.equal(p.warnings[0].target_id, 'haskell');
  assert.match(p.diff, /## Warnings\n\n- \[skill_no_evidence\]/);
  memory.commit(p.id, { actor: 'tester' });
  assert.deepEqual(codes(memory.validate().warnings), ['skill_no_evidence']);
});

test('warning: an entry other than the profile with no facts', () => {
  const memory = seeded();
  const p = propose(memory, [entry({ id: 'bare', title: 'Bare' })]);
  assert.deepEqual(codes(p.warnings), ['entry_no_facts']);
  const profile = propose(memory, [
    entry({ id: 'profile', category: 'profile', extra: { name: 'Changed' } }),
  ]);
  assert.deepEqual(profile.warnings, [], 'the profile may have no facts');
});

test('warning: facts of an entry last confirmed more than 12 months ago', () => {
  const memory = seeded();
  const p = propose(memory, [
    entry({ id: 'old-job', category: 'experience', title: 'Old', last_confirmed: '2025-11-24' }),
    fact({ entry_id: 'old-job', text: 'x' }),
    entry({
      id: 'fresh-job',
      category: 'experience',
      title: 'Fresh',
      last_confirmed: '2025-11-25',
    }),
    fact({ entry_id: 'fresh-job', text: 'x' }),
    entry({ id: 'never', category: 'experience', title: 'Never' }),
    fact({ entry_id: 'never', text: 'x' }),
  ]);
  assert.equal(p.ok, true);
  assert.deepEqual(
    p.warnings.map((w) => `${w.code}:${w.target_id}`),
    ['stale_confirmation:old-job'],
  );
});

test('warning: a public skill supported only by private entries', () => {
  const memory = seeded();
  const p = propose(memory, [
    entry({
      id: 'hidden-job',
      category: 'experience',
      title: 'Hidden',
      visibility: 'private',
      extra: { tools: ['Zig'] },
    }),
    fact({ entry_id: 'hidden-job', text: 'x' }),
    skill({ name: 'Zig' }),
    skill({ id: 'zig-private', name: 'Zig', visibility: 'private' }),
  ]);
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  const byTarget = Object.fromEntries(p.warnings.map((w) => [`${w.code}:${w.target_id}`, true]));
  assert.ok(byTarget['skill_no_evidence:zig']);
  assert.ok(byTarget['private_evidence_only:zig']);
  assert.ok(
    !Object.keys(byTarget).some((k) => k.endsWith(':zig-private')),
    'a private skill may use private evidence',
  );
});

test('validate() on a clean memory has no errors or warnings', () => {
  const memory = seeded();
  assert.deepEqual(memory.validate(), { errors: [], warnings: [] });
  apply(memory, [link('python', 'acme-corp.f1', 'demonstrates')]);
  assert.deepEqual(memory.validate(), { errors: [], warnings: [] });
});
