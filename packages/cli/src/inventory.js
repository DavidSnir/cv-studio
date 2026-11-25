// Maps parsed YAML inventory files (agent/docs/data-model.md) to @cv-studio/core/memory
// operations. Pure: no file access, no database. `expected` is counted straight from the YAML
// by countExpected(); `mapped` is counted from the operations produced, so a dropped item shows
// up as a difference between the two.

import { FACT_FIELDS, RESERVED_KEYS, singular } from './names.js';

const CONTROL_RE = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const ESTIMATE_RE = /~|\b(approx\w*|about|roughly|estimat\w*)\b/i;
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

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isScalar = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const blank = (v) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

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
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

export function categoryOf(fileName, raw) {
  if (isMap(raw) && typeof raw.category === 'string' && raw.category) return raw.category;
  return singular(fileName);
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

export function countExpected(files) {
  const out = { entries: {}, facts: 0, links: 0, sources: 0, skills: 0, preferences: 0 };
  for (const file of files) {
    for (const raw of itemsOf(file)) {
      if (!isMap(raw)) continue;
      if (file.name === 'preferences') {
        out.preferences += 1;
        continue;
      }
      if (file.name === 'skills') out.skills += 1;
      else {
        const cat = file.name === 'profile' ? 'profile' : categoryOf(file.name, raw);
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
  const out = { entries: {}, facts: 0, links: 0, sources: 0, skills: 0, preferences: 0 };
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
  }

  skip(file, id, field, reason) {
    this.unmapped.push({ file, id: id ?? null, field, reason });
  }

  error(message) {
    this.problems.push({ level: 'error', message });
  }

  warn(message) {
    this.problems.push({ level: 'warning', message });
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
          this.skip(file, ownerId, field, `link target ${JSON.stringify(to)} is not an ID`);
        }
      }
    };
    add('related_ids', raw.related_ids, 'related');
    if (demonstrates) add('evidence_ids', raw.evidence_ids, 'demonstrates');
    else if (!blank(raw.evidence_ids) && listLength(raw.evidence_ids) > 0) {
      this.skip(file, ownerId, 'evidence_ids', 'only skills and languages can demonstrate');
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
        this.skip(file, ownerId, 'typed_links', 'expected {type, to} with a known link type');
      }
    }
  }

  sources(file, ownerId, list, ownerKey = 'entry_id') {
    if (list === undefined || list === null) return;
    if (!Array.isArray(list)) {
      this.skip(file, ownerId, 'sources', 'expected a list');
      return;
    }
    for (const item of list) {
      if (!isMap(item)) {
        if (item !== null && item !== undefined) {
          this.skip(file, ownerId, 'sources', 'a source must be a mapping');
        }
        continue;
      }
      for (const key of Object.keys(item)) {
        if (!SOURCE_KEYS.includes(key))
          this.skip(file, ownerId, `sources.${key}`, 'unknown source field');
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
    }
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
      this.skip(file, id, field, 'outcome mapping has no text and no metric fields');
      return null;
    }
    const estimate = typeof m.estimate === 'boolean' ? m.estimate : ESTIMATE_RE.test(text);
    const hasDetails = 'details' in m && (m.details === null || isMap(m.details));
    const details = hasDetails ? m.details : m;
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
      return { text };
    }
    return {
      text,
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

  facts(file, entryId, raw) {
    for (const key of Object.keys(raw)) {
      const kind = FACT_FIELDS[key];
      if (kind) {
        for (const item of Array.isArray(raw[key]) ? raw[key] : [raw[key]]) {
          if (blank(item)) continue;
          if (isMap(item)) {
            if (kind !== 'outcome') {
              this.skip(file, entryId, key, 'a mapping is only understood in outcomes');
              continue;
            }
            const s = this.structuredOutcome(file, entryId, key, item);
            if (s) {
              this.factOps.push({
                op: 'upsert_fact',
                fact: clean({ entry_id: entryId, kind, text: s.text, metric: s.metric }),
              });
            }
          } else if (toText(item) !== undefined) {
            this.factOps.push({
              op: 'upsert_fact',
              fact: { entry_id: entryId, kind, text: toText(item) },
            });
          } else {
            this.skip(file, entryId, key, 'unsupported list item');
          }
        }
      } else if (key === 'facts') {
        this.explicitFacts(file, entryId, raw.facts);
      }
    }
  }

  // `facts:` is the exact form the exporter falls back to: a list of {kind, text, ...}.
  explicitFacts(file, entryId, list) {
    if (list === null || list === undefined) return;
    if (!Array.isArray(list)) {
      this.skip(file, entryId, 'facts', 'expected a list');
      return;
    }
    for (const item of list) {
      if (!isMap(item) || typeof item.text !== 'string' || typeof item.kind !== 'string') {
        this.skip(file, entryId, 'facts', 'a fact needs kind and text');
        continue;
      }
      for (const key of Object.keys(item)) {
        if (!FACT_ITEM_KEYS.includes(key))
          this.skip(file, entryId, `facts.${key}`, 'unknown fact field');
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
      if (item.sources !== undefined || item.typed_links !== undefined) {
        if (typeof item.id === 'string') {
          this.links(file, item.id, { typed_links: item.typed_links }, { demonstrates: false });
          this.sources(file, item.id, item.sources, 'fact_id');
        } else {
          this.skip(file, entryId, 'facts', 'sources and links on a fact need the fact id');
        }
      }
    }
  }

  extraFields(file, id, raw, { profile, extraKeys }) {
    const extra = {};
    if (isMap(raw.extra)) {
      for (const [k, v] of Object.entries(raw.extra)) {
        if (isSimple(v)) extra[k] = v;
        else this.skip(file, id, `extra.${k}`, 'value is nested too deeply to store');
      }
    }
    for (const key of Object.keys(raw)) {
      const reserved = RESERVED_KEYS.has(key) && !(profile && PROFILE_FREE.has(key));
      if (reserved && !extraKeys.has(key)) continue;
      if (isSimple(raw[key])) extra[key] = raw[key];
      else this.skip(file, id, key, 'value is nested too deeply to store');
    }
    return extra;
  }

  entry(file, raw, index, { profile }) {
    const fileName = file.name;
    const label = `${file.label}[${index}]`;
    if (!isMap(raw)) {
      this.error(`${label}: an entry must be a mapping.`);
      return;
    }
    const id = profile ? 'profile' : raw.id;
    if (typeof id !== 'string' || id === '') {
      this.error(`${label}: entry has no id.`);
      return;
    }
    const category = profile ? 'profile' : categoryOf(fileName, raw);
    const extraKeys = new Set();

    // First present key wins; later aliases are kept in extra so nothing is lost.
    const pick = (keys) => {
      let chosen;
      for (const k of keys) {
        if (blank(raw[k])) continue;
        if (chosen === undefined) chosen = k;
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
      extra: this.extraFields(file.label, id, raw, { profile, extraKeys }),
    });
    this.entryOps.push({ op: 'upsert_entry', entry });
    this.facts(file.label, id, raw);
    this.links(file.label, id, raw, { demonstrates: category === 'language' });
    this.sources(file.label, id, raw.sources);
  }

  skill(file, raw, index) {
    const label = `${file.label}[${index}]`;
    if (!isMap(raw)) {
      this.error(`${label}: a skill must be a mapping.`);
      return;
    }
    if (typeof raw.id !== 'string' || raw.id === '') {
      this.error(`${label}: skill has no id.`);
      return;
    }
    const known = new Set([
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
    for (const key of Object.keys(raw)) {
      if (!known.has(key)) this.skip(file.label, raw.id, key, 'skills have no field for it');
    }
    this.skillOps.push({
      op: 'upsert_skill',
      skill: clean({
        id: raw.id,
        name: toText(raw.name),
        category: blank(raw.category) ? undefined : toText(raw.category),
        explicit: typeof raw.explicit === 'boolean' ? raw.explicit : true,
        proficiency: blank(raw.proficiency) ? undefined : toText(raw.proficiency),
        description: blank(raw.description) ? undefined : toText(raw.description),
        visibility: raw.visibility === null ? undefined : raw.visibility,
      }),
    });
    this.links(file.label, raw.id, raw, { demonstrates: true });
    if (listLength(raw.sources) > 0) {
      this.skip(file.label, raw.id, 'sources', 'sources can only belong to entries and facts');
    }
  }

  preference(file, raw, index) {
    const label = `${file.label}[${index}]`;
    if (!isMap(raw)) {
      this.error(`${label}: a preference must be a mapping.`);
      return;
    }
    for (const key of Object.keys(raw)) {
      if (!['id', 'rule', 'scope', 'active'].includes(key)) {
        this.skip(file.label, raw.id ?? null, key, 'unknown preference field');
      }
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

// files: [{ name: 'projects', label: 'projects.yaml', data }] in any order.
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
  return {
    ops,
    expected: countExpected(files),
    mapped: countMapped(ops),
    unmapped: m.unmapped,
    problems: m.problems,
  };
}
