import { CERT_STATUSES, DATE_RE, FACT_ID_RE, SOURCE_ID_RE, final, zodIssues } from './schema.js';
import { indexState } from './model.js';
import { evidenceFor } from './evidence.js';

// Valid date string (pattern plus real month/day), without the 'present' keyword.
export function isDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (m !== undefined && (m < 1 || m > 12)) return false;
  if (d !== undefined) {
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return false;
  }
  return true;
}
const isDateOrPresent = (s) => s === 'present' || isDate(s);

function dateStart(s) {
  const [y, m = 1, d = 1] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function isStale(lastConfirmed, now) {
  if (!isDate(lastConfirmed)) return false;
  const cutoff = new Date(Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth(), now.getUTCDate()));
  return dateStart(lastConfirmed) < cutoff;
}

// Runs the integrity rules on a loaded state. Returns { errors, warnings } of Issues.
export function checkState(state, { now }) {
  const ix = indexState(state);
  const errors = [];
  const warnings = [];
  const err = (code, message, target_id) => errors.push({ code, message, target_id });

  const shape = (kind, rec) => {
    const res = final[kind].safeParse(rec);
    if (!res.success) {
      for (const i of zodIssues(res.error)) {
        err(
          'invalid_shape',
          `${kind} ${rec.id ?? ''}: ${i.path ? `${i.path}: ` : ''}${i.message}`,
          rec.id,
        );
      }
    }
  };

  for (const e of state.entries) {
    shape('entry', e);
    if ((e.category === 'profile') !== (e.id === 'profile')) {
      err(
        'profile_identity',
        `Only the entry with id "profile" may have category "profile", and it must.`,
        e.id,
      );
    }
    if (ix.skills.has(e.id))
      err('duplicate_id', `ID "${e.id}" is used by an entry and a skill.`, e.id);
    for (const [field, value, allowPresent] of [
      ['start_date', e.start_date, false],
      ['end_date', e.end_date, true],
    ]) {
      if (value != null && !(allowPresent ? isDateOrPresent(value) : isDate(value))) {
        err(
          'invalid_date',
          `Entry ${e.id}: ${field} "${value}" is not YYYY, YYYY-MM, YYYY-MM-DD${allowPresent ? ' or "present"' : ''}.`,
          e.id,
        );
      }
    }
    if (e.last_confirmed != null && !isDate(e.last_confirmed)) {
      err(
        'invalid_date',
        `Entry ${e.id}: last_confirmed "${e.last_confirmed}" is not a date.`,
        e.id,
      );
    }
    if (isDate(e.start_date) && isDate(e.end_date)) {
      const len = Math.min(e.start_date.length, e.end_date.length);
      if (e.end_date.slice(0, len) < e.start_date.slice(0, len)) {
        err(
          'date_order',
          `Entry ${e.id}: end_date ${e.end_date} is before start_date ${e.start_date}.`,
          e.id,
        );
      }
    }
    if (e.category === 'certification' && !CERT_STATUSES.includes(e.extra?.status)) {
      err(
        'certification_status',
        `Certification ${e.id} needs extra.status: ${CERT_STATUSES.join('|')}.`,
        e.id,
      );
    }
  }

  for (const f of state.facts) {
    shape('fact', f);
    const m = FACT_ID_RE.exec(f.id);
    if (!m || m[1] !== f.entry_id) {
      err('invalid_id_format', `Fact ID "${f.id}" must be "${f.entry_id}.f<N>".`, f.id);
    }
    if (!ix.entries.has(f.entry_id)) {
      err('missing_reference', `Fact ${f.id} points at missing entry "${f.entry_id}".`, f.id);
    }
  }

  for (const s of state.sources) {
    shape('source', s);
    const owner = s.fact_id || s.entry_id;
    if (!owner) {
      err('source_owner', `Source ${s.id} needs an entry_id or a fact_id.`, s.id);
      continue;
    }
    const m = SOURCE_ID_RE.exec(s.id);
    if (!m || m[1] !== owner)
      err('invalid_id_format', `Source ID "${s.id}" must be "${owner}.s<N>".`, s.id);
    if (s.entry_id && !ix.entries.has(s.entry_id)) {
      err('missing_reference', `Source ${s.id} points at missing entry "${s.entry_id}".`, s.id);
    }
    if (s.fact_id) {
      const fact = ix.facts.get(s.fact_id);
      if (!fact)
        err('missing_reference', `Source ${s.id} points at missing fact "${s.fact_id}".`, s.id);
      else if (s.entry_id && fact.entry_id !== s.entry_id) {
        err(
          'source_owner',
          `Source ${s.id}: fact ${s.fact_id} belongs to another entry than ${s.entry_id}.`,
          s.id,
        );
      }
    }
  }

  for (const s of state.skills) shape('skill', s);
  for (const p of state.preferences) shape('preference', p);

  for (const l of state.links) {
    shape('link', l);
    const key = l.from_id;
    if (l.from_id === l.to_id) err('link_self', `Link ${l.from_id} -${l.type}-> itself.`, key);
    for (const end of [l.from_id, l.to_id]) {
      if (!ix.exists(end))
        err(
          'missing_reference',
          `Link ${l.from_id} -${l.type}-> ${l.to_id}: "${end}" does not exist.`,
          key,
        );
    }
    if (l.type === 'demonstrates') {
      const from = ix.entries.get(l.from_id);
      if (
        !ix.skills.has(l.from_id) &&
        !(from && from.category === 'language') &&
        ix.exists(l.from_id)
      ) {
        err(
          'demonstrates_from',
          `A demonstrates link must start at a skill or a language entry, not "${l.from_id}".`,
          key,
        );
      }
    }
  }

  // Warnings
  for (const s of state.skills) warnings.push(...evidenceFor(ix, s).warnings);
  for (const e of state.entries) {
    const factCount = (ix.factsByEntry.get(e.id) ?? []).length;
    if (e.category !== 'profile' && factCount === 0) {
      warnings.push({
        code: 'entry_no_facts',
        message: `Entry ${e.id} has no facts.`,
        target_id: e.id,
      });
    }
    if (factCount > 0 && isStale(e.last_confirmed, now)) {
      warnings.push({
        code: 'stale_confirmation',
        message: `Entry ${e.id} was last confirmed ${e.last_confirmed}, more than 12 months ago.`,
        target_id: e.id,
      });
    }
  }
  return { errors, warnings };
}
