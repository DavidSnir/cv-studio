// resume.md and gaps.md from the pipeline's structured output (CONTRACT.md).

const oneLine = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const cell = (value) => oneLine(value).replace(/\|/g, '/');

function profileHeader(memory) {
  const profile = memory.list({ includePrivate: false }).entries.find((e) => e.category === 'profile');
  const x = profile?.extra ?? {};
  const links = (Array.isArray(x.links) ? x.links : []).map((l) => (typeof l === 'string' ? l : l?.url)).filter(Boolean);
  const contact = [[x.city, x.country].filter(Boolean).join(', '), x.email, x.phone, ...links].map(oneLine).filter(Boolean);
  return [x.name ? `# ${oneLine(x.name)}` : null, contact.join(' | ') || null].filter(Boolean);
}

export function renderResume({ draft, memory }) {
  const blocks = [...profileHeader(memory)];
  for (const section of draft.sections) {
    blocks.push(`## ${oneLine(section.title)}`);
    for (const item of section.items) {
      const heading = oneLine(item.heading);
      if (heading) blocks.push(`### ${heading}`);
      const sub = [item.subheading, item.dates].map(oneLine).filter(Boolean).join(' | ');
      if (sub) blocks.push(sub);
      blocks.push(item.bullets.map((b) => `- ${oneLine(b.text)}`).join('\n'));
    }
  }
  if (draft.skills.length) blocks.push('## Skills', draft.skills.map((s) => oneLine(s.name)).join(', '));
  return `${blocks.join('\n\n')}\n`;
}

const PRIORITY = { must: 'explicit must-have', preferred: 'explicit preference', unspecified: 'unspecified' };
const MATCH = { supported: 'supported', partial: 'partial', not_evidenced: 'not evidenced' };

export function renderGaps({ vacancy, requirements, evidence, draft, version, engine, created, warnings = [] }) {
  // JSON strings are valid YAML scalars, so untrusted values cannot break out of the front matter.
  const front = {
    company: vacancy.company, role: vacancy.role, posting_url: vacancy.posting_url ?? null,
    job_identity: vacancy.job_identity ?? null, version, engine, created,
  };
  const byId = new Map(evidence.items.map((i) => [i.requirement_id, i]));
  const matchOf = (r) => byId.get(r.id)?.match ?? 'not_evidenced';
  const rows = requirements.requirements.map((r) => {
    const e = byId.get(r.id);
    const label = `${PRIORITY[r.priority]}${r.interpretation ? ' (interpretation)' : ''}`;
    return `| ${cell(r.text)} | ${label} | ${MATCH[matchOf(r)]} | ${(e?.fact_ids ?? []).join(', ') || '-'} | ${cell(e?.rationale) || '-'} |`;
  });
  const fit = requirements.requirements
    .filter((r) => matchOf(r) !== 'supported')
    .map((r) => {
      const step = oneLine(byId.get(r.id)?.next_step);
      return `- ${oneLine(r.text)} (${PRIORITY[r.priority]}): ${MATCH[matchOf(r)]}${step ? `. Next step: ${step}` : ''}`;
    });
  const list = (items) => (items.length ? items.join('\n') : 'None identified from the available inputs.');
  return `${[
    ['---', ...Object.entries(front).map(([k, v]) => `${k}: ${JSON.stringify(v)}`), '---'].join('\n'),
    '## Application context',
    `${oneLine(vacancy.role)} at ${oneLine(vacancy.company)}, version ${version}.`,
    '## Requirements and evidence',
    ['| Requirement | Priority | Match | Evidence | Explanation |', '|---|---|---|---|---|', ...rows].join('\n'),
    'Skills in the resume and their evidence:',
    list(draft.skills.map((s) => `- ${oneLine(s.name)}: ${s.evidence_ids.join(', ')}`)),
    '## Gaps',
    '### Job-fit gaps',
    list(fit),
    '### Information and evidence gaps',
    list([
      ...(evidence.open_questions ?? []).map((q) => `- ${oneLine(q)}`),
      ...warnings.map((w) => `- Check by hand: ${oneLine(w.message)}`),
    ]),
  ].join('\n\n')}\n`;
}
