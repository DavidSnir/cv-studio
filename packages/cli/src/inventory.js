// Maps parsed YAML inventory files (agent/docs/data-model.md) to @cv-studio/core/memory
// operations. Pure: no file access, no database.
//
// Counting: `expected` is counted straight from the YAML (countExpected) minus the items the
// mapper itself reported as not mapped or as errors; `mapped` is counted from the operations.
// So after reporting, a difference between the two always means a bug, never a known loss.
// Every value that is present but not taken is either kept in `extra` or reported in `unmapped`.

import { FACT_FIELDS, RESERVED_KEYS, singular } from './names.js';

const CONTROL_RE = /[\p{Cc}\p{Zl}\p{Zp}]/u;
export const ESTIMATE_RE = /~|\b(approx\w*|about|roughly|estimat\w*)\b/i;
const OUTCOME_TEXT_KEYS = [
  'text',
  'statement',
  'summary',
  'description',
  'outcome',
  'result',
  'name',
  'label',
];
const OUTCOME_KEYS = new Set([
  ...OUTCOME_TEXT_KEYS,
  'value',
  'unit',
  'scope',
  'baseline',
  'estimate',
  'estimated',
  'approximate',
  'details',
]);
const LINK_TYPES = ['done_during', 'part_of', 'demonstrates', 'follow_up_of', 'related'];
const SOURCE_KEYS = ['id', 'kind', 'supports', 'reference', 'shareable'];
const FACT_ITEM_KEYS = [
  'id',
  'kind',
  'text',
  'personal',
  'visibility',
  'metric',
  'sources',
  'typed_links',
];
const SKILL_KEYS = new Set([
  'id',
  'name',
  'category',
  'description',
  'proficiency',
  'visibility',
  'explicit',
  'evidence_ids',
  'related_ids',
  'typed_links',
  'sources',
]);

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isScalar = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const blank = (v) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
const kindOf = (v) => (Array.isArray(v) ? 'list' : isMap(v) ? 'mapping' : typeof v);
const rep = (key, n) => Array(Math.max(0, n)).fill(key);

// Scalars, lists of scalars, mappings of scalars and lists of such mappings can sit in `extra`.
export function isSimple(v, depth = 0) {
  if (isScalar(v)) return true;
  if (depth >= 2) return false;
  if (Array.isArray(v)) return v.every((x) => isSimple(x, depth + 1));
  if (isMap(v)) return Object.values(v).every((x) => isSimple(x, depth + 1));
  return false;
}

const toText = (v) =>
  typeof v === 'string'
    ? v
    : typeof v === 'number' || typeof v === 'boolean'
      ? String(v)
      : undefined;
const shortVal = (v) =>
  typeof v === 'number' && Number.isFinite(v)
    ? v
    : typeof v === 'string' && v !== '' && !CONTROL_RE.test(v)
      ? v
      : undefined;
// Deterministic, lossless text for a structured fact item: every field in order, keys as labels.
// {process: 'Reports', previous_time: '2 hours'} -> 'Process: Reports. Previous time: 2 hours.'
const label = (k) => {
  const words = String(k).replace(/[_-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
function renderValue(v) {
  if (v === null || v === undefined) return 'none';
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'string') return v.trim().replace(/\s+/g, ' ').replace(/\.$/, '');
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) {
    return v
      .filter((x) => !blank(x))
      .map((x) => (isMap(x) ? `(${renderInline(x)})` : renderValue(x)))
      .join('; ');
  }
  if (isMap(v)) return renderInline(v);
  return String(v);
}
const renderInline = (m) =>
  Object.entries(m)
    .filter(([, v]) => !blank(v))
    .map(([k, v]) => `${label(k)}: ${renderValue(v)}`)
    .join(', ');
export function renderMapping(m) {
  const parts = Object.entries(m)
    .filter(([, v]) => !blank(v))
    .map(([k, v]) => `${label(k)}: ${renderValue(v)}.`);
  return parts.join(' ');
}

const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

// A `category:` key is honoured only in files the exporter generated; elsewhere it is plain data.
export function categoryOf(file, raw) {
  if (file.generated && isMap(raw) && typeof raw.category === 'string' && raw.category) {
    return raw.category;
  }
  return singular(file.name);
}

// The mapped items of a file: the list of entries, or the single profile mapping.
function itemsOf(file) {
  if (file.name === 'profile') return isMap(file.data) ? [file.data] : [];
  return Array.isArray(file.data) ? file.data : [];
}

function listLength(v) {
  return Array.isArray(v) ? v.filter((x) => x !== null && x !== undefined).length : 0;
}

function factItemCount(v) {
  return (Array.isArray(v) ? v : [v]).filter((x) => !blank(x)).length;
}

const emptyCounts = () => ({
  entries: {},
  facts: 0,
  links: 0,
  sources: 0,
  skills: 0,
  preferences: 0,
});

export function countExpected(files) {
  const out = emptyCounts();
  for (const file of files) {
    for (const raw of itemsOf(file)) {
      if (!isMap(raw)) continue;
      if (file.name === 'preferences') {
        out.preferences += 1;
        continue;
      }
      if (file.name === 'skills') out.skills += 1;
      else {
        const cat = file.name === 'profile' ? 'profile' : categoryOf(file, raw);
        out.entries[cat] = (out.entries[cat] ?? 0) + 1;
        for (const key of Object.keys(raw)) {
          if (FACT_FIELDS[key]) out.facts += factItemCount(raw[key]);
        }
        out.facts += listLength(raw.facts);
        for (const f of Array.isArray(raw.facts) ? raw.facts : []) {
          if (!isMap(f)) continue;
          out.links += listLength(f.typed_links);
          out.sources += listLength(f.sources);
        }
      }
      out.links += listLength(raw.related_ids) + listLength(raw.evidence_ids);
      out.links += listLength(raw.typed_links);
      out.sources += listLength(raw.sources);
    }
  }
  return out;
}

export function countMapped(ops) {
  const out = emptyCounts();
  for (const op of ops) {
    if (op.op === 'upsert_entry') {
      out.entries[op.entry.category] = (out.entries[op.entry.category] ?? 0) + 1;
    } else if (op.op === 'upsert_fact') out.facts += 1;
    else if (op.op === 'add_link') out.links += 1;
    else if (op.op === 'upsert_source') out.sources += 1;
    else if (op.op === 'upsert_skill') out.skills += 1;
    else if (op.op === 'upsert_preference') out.preferences += 1;
  }
  return out;
}

// Removes what the mapper reported as lost (keys: 'facts', 'links', ..., 'entry:<category>').
function subtract(counts, keys) {
  for (const key of keys) {
    if (key.startsWith('entry:')) {
      const cat = key.slice(6);
      counts.entries[cat] = (counts.entries[cat] ?? 0) - 1;
      if (counts.entries[cat] === 0) delete counts.entries[cat];
    } else counts[key] -= 1;
  }
}

class Mapper {
  constructor() {
    this.entryOps = [];
    this.skillOps = [];
    this.factOps = [];
    this.linkOps = [];
    this.sourceOps = [];
    this.prefOps = [];
    this.unmapped = [];
    this.problems = [];
    this.estimateCandidates = [];
    this.seen = { node: new Map(), preference: new Map(), fact: new Map(), source: new Map() };
  }

  skip(file, id, field, reason, uncounted = []) {
    this.unmapped.push({ file, id: id ?? null, field, reason, uncounted });
  }

  error(message, uncounted = []) {
    this.problems.push({ level: 'error', message, uncounted });
  }

  warn(message) {
    this.problems.push({ level: 'warning', message, uncounted: [] });
  }

  // Items dropped because of an error are not expected either.
  uncount(keys) {
    this.problems.push({ level: 'none', message: '', uncounted: keys });
  }

  // Records an ID; false (and an error) when another item already uses it.
  claim(space, id, where, what) {
    const earlier = this.seen[space].get(id);
    if (earlier) {
      this.error(`${where}: duplicate ${what} id "${id}" (first used at ${earlier}).`);
      return false;
    }
    this.seen[space].set(id, where);
    return true;
  }

  // Dates may be quoted strings, bare numbers (2022) or null.
  date(file, id, field, value) {
    if (value === null || value === undefined) return undefined;
    const text = toText(value);
    if (text === undefined || typeof value === 'boolean') {
      this.skip(file, id, field, 'not a date value');
      return undefined;
    }
    return text;
  }

  links(file, ownerId, raw, { demonstrates }) {
    const add = (field, list, type) => {
      if (list === undefined || list === null) return;
      if (!Array.isArray(list)) {
        this.skip(file, ownerId, field, 'expected a list');
        return;
      }
      for (const to of list) {
        if (typeof to === 'string' && to !== '') {
          this.linkOps.push({ op: 'add_link', link: { from_id: ownerId, to_id: to, type } });
        } else if (to !== null && to !== undefined) {
          const found = to === '' ? 'an empty string' : `a ${kindOf(to)}`;
          this.skip(file, ownerId, field, `a ${type} link target must be an ID, found ${found}`, [
            'links',
          ]);
        }
      }
    };
    add('related_ids', raw.related_ids, 'related');
    if (demonstrates) add('evidence_ids', raw.evidence_ids, 'demonstrates');
    else if (listLength(raw.evidence_ids) > 0) {
      this.skip(
        file,
        ownerId,
        'evidence_ids',
        'only skills and languages can demonstrate',
        rep('links', listLength(raw.evidence_ids)),
      );
    }
    if (raw.typed_links === undefined || raw.typed_links === null) return;
    if (!Array.isArray(raw.typed_links)) {
      this.skip(file, ownerId, 'typed_links', 'expected a list');
      return;
    }
    for (const item of raw.typed_links) {
      if (isMap(item) && typeof item.to === 'string' && LINK_TYPES.includes(item.type)) {
        this.linkOps.push({
          op: 'add_link',
          link: { from_id: ownerId, to_id: item.to, type: item.type },
        });
      } else if (item !== null && item !== undefined) {
        this.skip(file, ownerId, 'typed_links', 'expected {type, to} with a known link type', [
          'links',
        ]);
      }
    }
  }

  sources(file, ownerId, list, where, ownerKey = 'entry_id') {
    if (list === undefined || list === null) return;
    if (!Array.isArray(list)) {
      this.skip(file, ownerId, 'sources', 'expected a list');
      return;
    }
    list.forEach((item, i) => {
      if (!isMap(item)) {
        if (item !== null && item !== undefined) {
          this.skip(file, ownerId, 'sources', 'a source must be a mapping', ['sources']);
        }
        return;
      }
      for (const key of Object.keys(item)) {
        if (!SOURCE_KEYS.includes(key))
          this.skip(file, ownerId, `sources.${key}`, 'unknown source field');
      }
      if (typeof item.id === 'string') {
        if (!this.claim('source', item.id, `${where}.sources[${i}]`, 'source')) {
          this.uncount(['sources']);
          return;
        }
      }
      this.sourceOps.push({
        op: 'upsert_source',
        source: clean({
          id: item.id,
          [ownerKey]: ownerId,
          kind: item.kind,
          supports: item.supports,
          reference: item.reference,
          shareable: item.shareable,
        }),
      });
    });
  }

  structuredOutcome(file, id, field, m) {
    let text = OUTCOME_TEXT_KEYS.map((k) => m[k]).find((v) => typeof v === 'string' && v.trim());
    const value = shortVal(m.value);
    const unit = toText(m.unit);
    const scope = toText(m.scope);
    const baseline = shortVal(m.baseline);
    if (!text) {
      const parts = [value !== undefined ? `${value}${unit ? ` ${unit}` : ''}` : unit];
      if (scope) parts.push(`— ${scope}`);
      if (baseline !== undefined) parts.push(`(baseline: ${baseline})`);
      text = parts.filter(Boolean).join(' ');
    }
    if (!text) {
      // No text and no metric fields: keep every field as readable text, so nothing is lost.
      const rendered = renderMapping(m);
      if (!rendered) {
        this.skip(file, id, field, 'outcome mapping is empty', ['facts']);
        return null;
      }
      return { text: rendered, estimate: [m.estimate, m.estimated, m.approximate].includes(true) };
    }
    // Only an explicit true marks an estimate; the wording of the text is never used.
    const estimate = [m.estimate, m.estimated, m.approximate].includes(true);
    const hasDetails = 'details' in m && (m.details === null || isMap(m.details));
    const details = hasDetails ? m.details : m;
    if (hasDetails) {
      for (const key of Object.keys(m)) {
        if (!OUTCOME_KEYS.has(key)) {
          this.skip(file, id, `${field}.${key}`, 'ignored because the outcome has a details field');
        }
      }
    }
    if (value === undefined) {
      this.warn(
        `${file}:${id}: structured outcome without a usable value is stored as plain text.`,
      );
      this.skip(
        file,
        id,
        field,
        'outcome mapping has no value; metric and details were not stored',
      );
      return { text, estimate: false };
    }
    return {
      text,
      estimate,
      metric: clean({
        value,
        unit: unit ? shortVal(unit) : undefined,
        scope: scope ? shortVal(scope) : undefined,
        baseline,
        estimate,
        details,
      }),
    };
  }

  factOp(file, entryId, fact, estimate) {
    this.factOps.push({ op: 'upsert_fact', fact: clean(fact) });
    if (fact.kind === 'outcome' && !estimate && ESTIMATE_RE.test(fact.text)) {
      this.estimateCandidates.push({ file, id: entryId, text: fact.text });
    }
  }

  facts(file, entryId, raw, where) {
    for (const key of Object.keys(raw)) {
      const kind = FACT_FIELDS[key];
      if (kind) {
        // team_context is a team fact, not the person's own work.
        const personal = key === 'team_context' ? false : undefined;
        for (const item of Array.isArray(raw[key]) ? raw[key] : [raw[key]]) {
          if (blank(item)) continue;
          if (isMap(item)) {
            if (kind !== 'outcome') {
              // Structured items (role_progression, team_context, ...) keep every field as text.
              const text = renderMapping(item);
              if (!text) {
                this.skip(file, entryId, key, 'mapping is empty', ['facts']);
                continue;
              }
              this.factOp(file, entryId, { entry_id: entryId, kind, text, personal }, false);
              continue;
            }
            const s = this.structuredOutcome(file, entryId, key, item);
            if (s) {
              this.factOp(
                file,
                entryId,
                { entry_id: entryId, kind, text: s.text, personal, metric: s.metric },
                s.estimate,
              );
            }
          } else if (toText(item) !== undefined) {
            this.factOp(
              file,
              entryId,
              { entry_id: entryId, kind, text: toText(item), personal },
              false,
            );
          } else {
            this.skip(file, entryId, key, 'unsupported list item', ['facts']);
          }
        }
      } else if (key === 'facts') {
        this.explicitFacts(file, entryId, raw.facts, where);
      }
    }
  }

  // `facts:` is the exact form the exporter falls back to: a list of {kind, text, ...}.
  explicitFacts(file, entryId, list, where) {
    if (list === null || list === undefined) return;
    if (!Array.isArray(list)) {
      this.skip(file, entryId, 'facts', 'expected a list');
      return;
    }
    list.forEach((item, i) => {
      if (item === null || item === undefined) return;
      const attached = isMap(item)
        ? [
            ...rep('sources', listLength(item.sources)),
            ...rep('links', listLength(item.typed_links)),
          ]
        : [];
      if (!isMap(item) || typeof item.text !== 'string' || typeof item.kind !== 'string') {
        this.skip(file, entryId, 'facts', 'a fact needs kind and text', ['facts', ...attached]);
        return;
      }
      for (const key of Object.keys(item)) {
        if (!FACT_ITEM_KEYS.includes(key))
          this.skip(file, entryId, `facts.${key}`, 'unknown fact field');
      }
      if (
        typeof item.id === 'string' &&
        !this.claim('fact', item.id, `${where}.facts[${i}]`, 'fact')
      ) {
        this.uncount(['facts', ...attached]);
        return;
      }
      this.factOps.push({
        op: 'upsert_fact',
        fact: clean({
          id: item.id,
          entry_id: entryId,
          kind: item.kind,
          text: item.text,
          personal: item.personal,
          visibility: item.visibility,
          metric: item.metric,
        }),
      });
      if (attached.length > 0) {
        if (typeof item.id === 'string') {
          this.links(file, item.id, { typed_links: item.typed_links }, { demonstrates: false });
          this.sources(file, item.id, item.sources, `${where}.facts[${i}]`, 'fact_id');
        } else {
          this.skip(
            file,
            entryId,
            'facts',
            'sources and links on a fact need the fact id',
            attached,
          );
        }
      }
    });
  }

  extraFields(file, id, raw, { profile, extraKeys }) {
    const extra = {};
    if (raw.extra !== undefined && raw.extra !== null) {
      if (!isMap(raw.extra)) {
        this.skip(file.label, id, 'extra', `expected a mapping, found a ${kindOf(raw.extra)}`);
      } else {
        for (const [k, v] of Object.entries(raw.extra)) {
          if (isSimple(v)) extra[k] = v;
          else this.skip(file.label, id, `extra.${k}`, 'value is nested too deeply to store');
        }
      }
    }
    for (const key of Object.keys(raw)) {
      let reserved = RESERVED_KEYS.has(key);
      if (profile && PROFILE_FREE.has(key)) reserved = false;
      if (key === 'category' && (profile || !file.generated)) reserved = false;
      if (reserved && !extraKeys.has(key)) continue;
      if (isSimple(raw[key])) extra[key] = raw[key];
      else this.skip(file.label, id, key, 'value is nested too deeply to store');
    }
    return extra;
  }

  entry(file, raw, index, { profile }) {
    const where = `${file.label}[${index}]`;
    if (!isMap(raw)) {
      this.error(`${where}: an entry must be a mapping.`);
      return;
    }
    const category = profile ? 'profile' : categoryOf(file, raw);
    const id = profile ? 'profile' : raw.id;
    if (typeof id !== 'string' || id === '') {
      this.error(`${where}: entry has no id.`, [`entry:${category}`]);
      this.dropAttached(raw);
      return;
    }
    if (!this.claim('node', id, where, profile ? 'profile' : 'entry')) {
      this.uncount([`entry:${category}`]);
      this.dropAttached(raw);
      return;
    }
    if (profile && raw.id !== undefined) {
      this.skip(file.label, id, 'id', 'the profile id is always "profile"');
    }
    const extraKeys = new Set();

    // First scalar key wins; other aliases, and values that are not scalars, stay in extra.
    const pick = (keys) => {
      let chosen;
      for (const k of keys) {
        if (blank(raw[k])) continue;
        if (chosen === undefined && toText(raw[k]) !== undefined) chosen = k;
        else extraKeys.add(k);
      }
      return chosen === undefined ? undefined : raw[chosen];
    };
    const title = toText(pick(profile ? ['title'] : ['title', 'name', 'institution']));
    const organization = toText(pick(profile ? ['organization'] : ['organization', 'issuer']));
    const start = pick(profile ? ['start_date'] : ['start_date', 'issued_date', 'date']);
    const entry = clean({
      id,
      category,
      title,
      organization,
      start_date: this.date(file.label, id, 'start_date', start),
      end_date: this.date(file.label, id, 'end_date', raw.end_date),
      visibility: raw.visibility === null ? undefined : raw.visibility,
      last_confirmed: this.date(file.label, id, 'last_confirmed', raw.last_confirmed),
      extra: this.extraFields(file, id, raw, { profile, extraKeys }),
    });
    this.entryOps.push({ op: 'upsert_entry', entry });
    this.facts(file.label, id, raw, where);
    this.links(file.label, id, raw, { demonstrates: category === 'language' });
    this.sources(file.label, id, raw.sources, where);
  }

  // Facts, links and sources of a dropped entry or skill are not expected either.
  dropAttached(raw) {
    let facts = listLength(raw.facts);
    for (const key of Object.keys(raw)) if (FACT_FIELDS[key]) facts += factItemCount(raw[key]);
    const keys = [
      ...rep('facts', facts),
      ...rep('links', listLength(raw.related_ids) + listLength(raw.evidence_ids)),
      ...rep('links', listLength(raw.typed_links)),
      ...rep('sources', listLength(raw.sources)),
    ];
    for (const f of Array.isArray(raw.facts) ? raw.facts.filter(isMap) : []) {
      keys.push(
        ...rep('links', listLength(f.typed_links)),
        ...rep('sources', listLength(f.sources)),
      );
    }
    this.uncount(keys);
  }

  skill(file, raw, index) {
    const where = `${file.label}[${index}]`;
    if (!isMap(raw)) {
      this.error(`${where}: a skill must be a mapping.`);
      return;
    }
    if (typeof raw.id !== 'string' || raw.id === '') {
      this.error(`${where}: skill has no id.`, ['skills']);
      this.dropAttached(raw);
      return;
    }
    if (!this.claim('node', raw.id, where, 'skill')) {
      this.uncount(['skills']);
      this.dropAttached(raw);
      return;
    }
    for (const key of Object.keys(raw)) {
      if (!SKILL_KEYS.has(key)) this.skip(file.label, raw.id, key, 'skills have no field for it');
    }
    const text = (field) => {
      if (blank(raw[field])) return undefined;
      const t = toText(raw[field]);
      if (t === undefined) {
        this.skip(file.label, raw.id, field, `expected text, found a ${kindOf(raw[field])}`);
      }
      return t;
    };
    let explicit = true;
    if (raw.explicit !== undefined && raw.explicit !== null) {
      if (typeof raw.explicit === 'boolean') explicit = raw.explicit;
      else {
        this.skip(
          file.label,
          raw.id,
          'explicit',
          'expected true or false; the default true is used',
        );
      }
    }
    this.skillOps.push({
      op: 'upsert_skill',
      skill: clean({
        id: raw.id,
        name: text('name'),
        category: text('category'),
        explicit,
        proficiency: text('proficiency'),
        description: text('description'),
        visibility: raw.visibility === null ? undefined : raw.visibility,
      }),
    });
    this.links(file.label, raw.id, raw, { demonstrates: true });
    if (listLength(raw.sources) > 0) {
      this.skip(
        file.label,
        raw.id,
        'sources',
        'sources can only belong to entries and facts',
        rep('sources', listLength(raw.sources)),
      );
    }
  }

  preference(file, raw, index) {
    const where = `${file.label}[${index}]`;
    if (!isMap(raw)) {
      this.error(`${where}: a preference must be a mapping.`);
      return;
    }
    for (const key of Object.keys(raw)) {
      if (!['id', 'rule', 'scope', 'active'].includes(key)) {
        this.skip(file.label, raw.id ?? null, key, 'unknown preference field');
      }
    }
    if (typeof raw.id === 'string' && !this.claim('preference', raw.id, where, 'preference')) {
      this.uncount(['preferences']);
      return;
    }
    this.prefOps.push({
      op: 'upsert_preference',
      preference: clean({ id: raw.id, rule: raw.rule, scope: raw.scope, active: raw.active }),
    });
  }

  file(file) {
    if (file.name === 'profile') {
      if (file.data === null || file.data === undefined) return;
      this.entry(file, file.data, 0, { profile: true });
      return;
    }
    if (file.data === null || file.data === undefined) return;
    if (!Array.isArray(file.data)) {
      this.error(`${file.label}: expected a list at the top level.`);
      return;
    }
    file.data.forEach((raw, i) => {
      if (file.name === 'skills') this.skill(file, raw, i);
      else if (file.name === 'preferences') this.preference(file, raw, i);
      else this.entry(file, raw, i, { profile: false });
    });
  }
}

// Keys that stay ordinary contact data in profile.yaml although entries read them specially.
export const PROFILE_FREE = new Set(['name', 'institution', 'issuer', 'issued_date', 'date']);

// files: [{ name: 'projects', label: 'projects.yaml', generated, data }] in any order.
export function mapInventory(files) {
  const m = new Mapper();
  for (const file of [...files].sort((a, b) => a.name.localeCompare(b.name))) m.file(file);
  const ops = [
    ...m.entryOps,
    ...m.skillOps,
    ...m.factOps,
    ...m.linkOps,
    ...m.sourceOps,
    ...m.prefOps,
  ];
  const expected = countExpected(files);
  for (const u of m.unmapped) subtract(expected, u.uncounted);
  for (const p of m.problems) subtract(expected, p.uncounted);
  return {
    ops,
    expected,
    mapped: countMapped(ops),
    unmapped: m.unmapped,
    problems: m.problems.filter((p) => p.level !== 'none'),
    estimateCandidates: m.estimateCandidates,
  };
}
