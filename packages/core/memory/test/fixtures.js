// Synthetic data only: invented people, companies and skills.
import assert from 'node:assert/strict';
import { openMemory } from '../index.js';

export const NOW = new Date('2026-11-25T10:00:00.000Z');

export function open(opts = {}) {
  return openMemory({ path: ':memory:', now: () => NOW, ...opts });
}

export function propose(memory, ops, actor = 'tester') {
  return memory.propose(ops, { actor });
}

// Proposes and commits; fails the test if the proposal is rejected.
export function apply(memory, ops, actor = 'tester') {
  const p = propose(memory, ops, actor);
  assert.equal(p.ok, true, p.ok ? '' : JSON.stringify(p.errors));
  memory.commit(p.id, { actor });
  return p;
}

export const codes = (issues) => issues.map((i) => i.code);

export const entry = (over) => ({
  op: 'upsert_entry',
  entry: { category: 'project', title: 'Widget Tool', ...over },
});
export const fact = (over) => ({
  op: 'upsert_fact',
  fact: { kind: 'contribution', text: 'Did a thing', ...over },
});
export const skill = (over) => ({
  op: 'upsert_skill',
  skill: { name: 'Python', explicit: false, ...over },
});
export const link = (from_id, to_id, type) => ({ op: 'add_link', link: { from_id, to_id, type } });

// A small valid memory: profile, a job with two facts and tools, a project, a skill.
export const SEED = [
  entry({ id: 'profile', category: 'profile', title: undefined, extra: { name: 'Test Person' } }),
  entry({
    id: 'acme-corp',
    category: 'experience',
    title: 'Engineer',
    organization: 'Acme Corp',
    start_date: '2020-01',
    end_date: 'present',
    last_confirmed: '2026-06',
    extra: { tools: ['Python', 'SQL'] },
  }),
  fact({
    entry_id: 'acme-corp',
    text: 'Built the nightly report pipeline',
    personal: true,
    metric: { value: 40, unit: '%', estimate: false },
  }),
  fact({ entry_id: 'acme-corp', kind: 'outcome', text: 'Cut report time', personal: false }),
  entry({ id: 'widget-tool', title: 'Widget Tool', start_date: '2023', end_date: '2023-06' }),
  fact({ entry_id: 'widget-tool', text: 'Wrote a small CLI' }),
  skill({ name: 'Python' }),
];

export function seeded(opts) {
  const memory = open(opts);
  apply(memory, SEED);
  return memory;
}
