import { openMemory } from '@cv-studio/core/memory';

// A synthetic career memory (invented person and employers) created through the core API.
export function seedMemory(path) {
  const memory = openMemory({ path });
  try {
    const proposal = memory.propose([
      { op: 'upsert_entry', entry: { id: 'profile', category: 'profile', extra: { name: 'Test Person', email: 'test.person@example.invalid' } } },
      { op: 'upsert_entry', entry: { id: 'acme-corp', category: 'experience', title: 'Engineer', organization: 'Acme Corp', start_date: '2020-01', end_date: 'present', extra: { tools: ['Python'] } } },
      { op: 'upsert_fact', fact: { id: 'acme-corp.f1', entry_id: 'acme-corp', kind: 'contribution', text: 'Built the nightly report pipeline', personal: true } },
      { op: 'upsert_fact', fact: { id: 'acme-corp.f2', entry_id: 'acme-corp', kind: 'outcome', text: 'Cut report time', personal: false } },
      { op: 'upsert_source', source: { id: 'acme-corp.s1', entry_id: 'acme-corp', kind: 'document', supports: 'Role', reference: 'https://example.invalid/must-not-leave' } },
      { op: 'upsert_entry', entry: { id: 'widget-tool', category: 'project', title: 'Widget Tool', start_date: '2023' } },
      { op: 'upsert_fact', fact: { id: 'widget-tool.f1', entry_id: 'widget-tool', kind: 'description', text: 'Wrote a small CLI' } },
      { op: 'upsert_entry', entry: { id: 'secret-project', category: 'project', title: 'Secret project', visibility: 'private' } },
      { op: 'upsert_fact', fact: { id: 'secret-project.f1', entry_id: 'secret-project', kind: 'description', text: 'Confidential synthetic work' } },
      { op: 'upsert_skill', skill: { id: 'python', name: 'Python', explicit: true } },
      { op: 'add_link', link: { from_id: 'widget-tool', to_id: 'acme-corp', type: 'done_during' } },
      { op: 'add_link', link: { from_id: 'python', to_id: 'widget-tool', type: 'demonstrates' } },
      { op: 'upsert_preference', preference: { id: 'plain-wording', rule: 'Use plain wording', scope: 'wording', active: true } },
    ], { actor: 'test-seed' });
    if (!proposal.ok) throw new Error(`Seed rejected: ${JSON.stringify(proposal.errors)}`);
    memory.commit(proposal.id, { actor: 'test-seed' });
  } finally {
    memory.close();
  }
}
