// Renders a proposal as Markdown the user can read before approving it.

const show = (v) => {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
};

function fields(rec) {
  return Object.entries(rec)
    .filter(([k, v]) => k !== 'cascade' && v !== null && v !== undefined)
    .map(([k, v]) => `- ${k}: ${show(v)}`);
}

function cascadeLines(cascade) {
  if (!cascade) return [];
  const parts = [];
  for (const [name, list] of Object.entries(cascade)) {
    if (list.length === 0) continue;
    const ids =
      name === 'links'
        ? list.map((l) => `${l.from_id} -${l.type}-> ${l.to_id}`)
        : list.map((x) => x.id);
    parts.push(`- also removes ${list.length} ${name}: ${ids.join(', ')}`);
  }
  return parts;
}

function describe(c) {
  const { before, after } = c;
  if (!before && after) return ['**Added**', ...fields(after)];
  if (before && !after) return ['**Removed**', ...fields(before), ...cascadeLines(before.cascade)];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const lines = [];
  for (const k of keys) {
    if (JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)) {
      lines.push(`- ${k}: ${show(before[k])} → ${show(after[k])}`);
    }
  }
  return ['**Changed**', ...(lines.length ? lines : ['- (no change)'])];
}

export function renderDiff(changes, warnings) {
  const out = [
    `# Proposed changes (${changes.length} operation${changes.length === 1 ? '' : 's'})`,
    '',
  ];
  changes.forEach((c, i) => {
    const target = c.op.endsWith('_link') ? linkLabel(c) : `\`${c.target_id}\``;
    out.push(`## ${i + 1}. ${c.op} ${target}`, '', ...describe(c), '');
  });
  if (warnings.length) {
    out.push('## Warnings', '', ...warnings.map((w) => `- [${w.code}] ${w.message}`), '');
  }
  return out.join('\n');
}

function linkLabel(c) {
  const l = c.after ?? c.before;
  return `\`${l.from_id}\` -${l.type}-> \`${l.to_id}\``;
}
