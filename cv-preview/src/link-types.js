// Link types drawn in the inventory graph. Colour is never the only cue: each type also has its own
// dash pattern (see inventory-graph.css). related_ids/evidence_ids come from the YAML reader;
// the others are the link types of career memory.
export const linkKinds = {
  related_ids: { label: 'Association', color: '#8a938b', offset: -8 },
  evidence_ids: { label: 'Evidence reference', color: '#47736f', offset: 8 },
  related: { label: 'Related', color: '#8a938b', offset: -8 },
  demonstrates: { label: 'Demonstrates', color: '#47736f', offset: 8 },
  done_during: { label: 'Done during', color: '#946027', offset: -16 },
  part_of: { label: 'Part of', color: '#526b9a', offset: 16 },
  follow_up_of: { label: 'Follow-up of', color: '#865f86', offset: 24 },
};

export const memoryLinkTypes = ['done_during', 'part_of', 'demonstrates', 'follow_up_of', 'related'];
export const yamlLinkTypes = ['related_ids', 'evidence_ids'];

export const linkKind = (kind) => linkKinds[kind] || { label: kind, color: '#8a938b', offset: -8 };
