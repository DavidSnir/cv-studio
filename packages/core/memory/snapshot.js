import { CATEGORY_ORDER } from './schema.js';
import { indexState } from './model.js';
import { evidenceFor } from './evidence.js';
import { isStale } from './rules.js';

// Every user-supplied value goes through flat(), so no field can add lines or headings.
const flat = (s) =>
  String(s)
    .replace(/[\s\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .trim();
const fmt = (v) =>
  Array.isArray(v)
    ? v.map(fmt).join(', ')
    : typeof v === 'object' && v !== null
      ? JSON.stringify(v)
      : String(v);
const heading = (c) => c.charAt(0).toUpperCase() + c.slice(1).replace(/-/g, ' ');

function categoryRank(c) {
  const i = CATEGORY_ORDER.indexOf(c);
  return i === -1 ? CATEGORY_ORDER.length : i;
}

function metricText(m) {
  let s = `${flat(m.value)}${m.unit ? ` ${flat(m.unit)}` : ''}`;
  if (m.scope) s += `, scope: ${flat(m.scope)}`;
  if (m.baseline !== null && m.baseline !== undefined) s += `, baseline: ${flat(m.baseline)}`;
  if (m.estimate) s += ', estimate';
  if (m.details) s += `, details: ${flat(JSON.stringify(m.details))}`;
  return s;
}

// The whole memory as compact Markdown. Deterministic for the same data and clock.
export function renderSnapshot(state, { includePrivate = true, now }) {
  const ix = indexState(state);
  const visible = (id) => includePrivate || !ix.isPrivate(id);
  const lines = [
    '# Career memory snapshot',
    '',
    includePrivate
      ? 'Private items are marked [private]. Do not use them in anything employer-facing.'
      : 'Private items are omitted.',
    '',
  ];

  const entries = state.entries
    .filter((e) => visible(e.id))
    .sort(
      (a, b) =>
        categoryRank(a.category) - categoryRank(b.category) ||
        a.category.localeCompare(b.category) ||
        (b.start_date ?? '').localeCompare(a.start_date ?? '') ||
        a.id.localeCompare(b.id),
    );
  const sourceVisible = (s) => includePrivate || !ix.isSourcePrivate(s);

  let current = null;
  for (const e of entries) {
    if (e.category !== current) {
      current = e.category;
      lines.push(`## ${heading(current)}`, '');
    }
    const dates =
      e.start_date || e.end_date
        ? ` (${flat(e.start_date ?? '?')} – ${flat(e.end_date ?? '?')})`
        : '';
    const tags = [];
    if (e.visibility === 'private') tags.push('[private]');
    if (isStale(e.last_confirmed, now)) {
      tags.push(`[stale: last confirmed ${flat(e.last_confirmed)}]`);
    }
    lines.push(
      `### ${e.id}${e.title ? ` — ${flat(e.title)}` : ''}${e.organization ? ` @ ${flat(e.organization)}` : ''}${dates}${tags.length ? ` ${tags.join(' ')}` : ''}`,
    );
    if (e.last_confirmed && !isStale(e.last_confirmed, now))
      lines.push(`- last confirmed: ${flat(e.last_confirmed)}`);
    const extra = Object.keys(e.extra ?? {}).sort();
    if (extra.length) {
      lines.push(`- ${extra.map((k) => `${flat(k)}: ${flat(fmt(e.extra[k]))}`).join('; ')}`);
    }
    for (const f of ix.factsByEntry.get(e.id) ?? []) {
      if (!visible(f.id)) continue;
      const personal =
        f.personal === true ? 'personal' : f.personal === false ? 'team' : 'personal?';
      const priv = ix.isPrivate(f.id) ? ' [private]' : '';
      const metric = f.metric ? ` {metric: ${metricText(f.metric)}}` : '';
      lines.push(`- ${f.id} [${f.kind}, ${personal}]${priv} ${flat(f.text)}${metric}`);
    }
    lines.push('');
  }

  const sources = state.sources.filter(sourceVisible);
  if (sources.length) {
    lines.push('## Sources', '');
    for (const s of sources) {
      const owner = s.fact_id || s.entry_id;
      const ref = s.shareable
        ? `shareable${s.reference ? `, ref: ${flat(s.reference)}` : ''}`
        : 'not shareable';
      const priv = includePrivate && ix.isSourcePrivate(s) ? ' [private]' : '';
      lines.push(
        `- ${s.id} (${owner}) [${flat(s.kind)}]${priv} supports: ${flat(s.supports)}; ${ref}`,
      );
    }
    lines.push('');
  }

  const links = state.links
    .filter((l) => visible(l.from_id) && visible(l.to_id))
    .sort(
      (a, b) =>
        a.from_id.localeCompare(b.from_id) ||
        a.type.localeCompare(b.type) ||
        a.to_id.localeCompare(b.to_id),
    );
  if (links.length) {
    lines.push('## Links', '', ...links.map((l) => `- ${l.from_id} -${l.type}-> ${l.to_id}`), '');
  }

  const skills = state.skills.filter((s) => visible(s.id));
  if (skills.length) {
    lines.push('## Skills', '');
    for (const s of skills) {
      const { paths } = evidenceFor(ix, s);
      const evidence = [...new Set(paths.map((p) => p.ids[p.ids.length - 1]))].sort();
      const meta = [s.category, s.explicit ? 'explicit' : 'derived', s.proficiency]
        .filter(Boolean)
        .map(flat)
        .join(', ');
      const priv = s.visibility === 'private' ? ' [private]' : '';
      const desc = s.description ? ` — ${flat(s.description)}` : '';
      lines.push(
        `- ${s.id}: ${flat(s.name)} (${meta})${priv}${desc}; evidence: ${evidence.length ? evidence.join(', ') : 'none'}`,
      );
    }
    lines.push('');
  }

  const prefs = state.preferences.filter((p) => p.active);
  if (prefs.length) {
    lines.push(
      '## Preferences',
      '',
      ...prefs.map((p) => `- ${p.id} [${p.scope}]: ${flat(p.rule)}`),
      '',
    );
  }
  return `${lines.join('\n').trimEnd()}\n`;
}
