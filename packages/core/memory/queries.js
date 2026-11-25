import { MemoryError } from './errors.js';
import { indexState } from './model.js';
import { evidenceFor } from './evidence.js';
import { checkState } from './rules.js';
import * as store from './store.js';

export function get(db, id) {
  const links = (key) => ({ out: store.linksOut(db, key), in: store.linksIn(db, key) });
  const entry = store.getEntry(db, id);
  if (entry) {
    const facts = store.factsOfEntry(db, id);
    return {
      type: 'entry',
      record: entry,
      facts,
      sources: store.ownedSources(
        db,
        id,
        facts.map((f) => f.id),
      ),
      links: links(id),
    };
  }
  const fact = store.getFact(db, id);
  if (fact) {
    return { type: 'fact', record: fact, sources: store.sourcesOfFact(db, id), links: links(id) };
  }
  const skill = store.getSkill(db, id);
  if (skill) return { type: 'skill', record: skill, links: links(id) };
  const pref = store.getPreference(db, id);
  if (pref) return { type: 'preference', record: pref, links: { out: [], in: [] } };
  return null;
}

function snippet(text, at, len) {
  const start = Math.max(0, at - 40);
  const end = Math.min(text.length, at + len + 40);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

// Case-insensitive substring search. Plain JS matching: node:sqlite has no FTS5 yet.
export function search(state, text, { limit = 20, includePrivate = true } = {}) {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new MemoryError('invalid_query', 'Search text must be a non-empty string.');
  }
  const max = Number.isInteger(limit) && limit > 0 ? limit : 20;
  const needle = text.toLowerCase();
  const ix = indexState(state);
  const out = [];
  const consider = (type, id, entry_id, fields) => {
    if (!includePrivate && ix.isPrivate(id)) return;
    for (const value of fields) {
      if (typeof value !== 'string') continue;
      const at = value.toLowerCase().indexOf(needle);
      if (at !== -1) {
        out.push({
          type,
          id,
          ...(entry_id ? { entry_id } : {}),
          snippet: snippet(value, at, needle.length),
        });
        return;
      }
    }
  };
  for (const e of state.entries)
    consider('entry', e.id, null, [e.title, e.organization, e.id, JSON.stringify(e.extra)]);
  for (const f of state.facts) consider('fact', f.id, f.entry_id, [f.text]);
  for (const s of state.skills) consider('skill', s.id, null, [s.name, s.description, s.id]);
  for (const p of state.preferences) consider('preference', p.id, null, [p.rule]);
  return out.slice(0, max);
}

export function evidence(state, skillIdOrName) {
  const ix = indexState(state);
  const key = String(skillIdOrName ?? '');
  const skill =
    ix.skills.get(key) ??
    state.skills.find((s) => s.name.toLowerCase() === key.toLowerCase()) ??
    null;
  if (!skill) throw new MemoryError('not_found', `No skill "${key}".`);
  const { paths, warnings } = evidenceFor(ix, skill);
  return { skill, supported: paths.length > 0, paths, warnings };
}

export function validate(state, now) {
  return checkState(state, { now });
}

export function history(db, { targetId, limit = 50 } = {}) {
  const max = Number.isInteger(limit) && limit > 0 ? limit : 50;
  return store.selectChanges(db, { targetId, limit: max });
}

// Every record, for callers that need structure rather than the Markdown snapshot (CLI export,
// CV Preview graph). Without private items, a link is kept only when both ends are visible.
export function list(state, { includePrivate = true } = {}) {
  if (includePrivate) return state;
  const ix = indexState(state);
  const visible = (id) => !ix.isPrivate(id);
  return {
    entries: state.entries.filter((e) => visible(e.id)),
    facts: state.facts.filter((f) => visible(f.id)),
    links: state.links.filter((l) => visible(l.from_id) && visible(l.to_id)),
    sources: state.sources.filter((s) => !ix.isSourcePrivate(s)),
    skills: state.skills.filter((s) => visible(s.id)),
    preferences: state.preferences,
  };
}
