import { MemoryError } from './errors.js';
import { parseOp } from './schema.js';
import * as store from './store.js';

// Applies proposal operations to the open transaction. Each handler returns the resolved op
// (IDs assigned) with the change it made; a handler throws MemoryError for an op-level problem.

const fail = (code, message, target_id) => new MemoryError(code, message, { target_id });

function slug(s, max = 48) {
  return String(s)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
}

function freeId(base, taken) {
  if (!base) throw fail('id_required', 'An ID could not be derived; give the record an id.');
  let id = base;
  for (let n = 2; taken(id); n += 1) id = `${base}-${n}`;
  return id;
}

const entryOrSkillTaken = (db) => (id) =>
  store.idExists.entry(db, id) || store.idExists.skill(db, id);

function upsertEntry(db, op, at) {
  const e = { ...op.entry };
  if (!e.id) {
    e.id = e.category === 'profile' ? 'profile' : freeId(slug(e.title), entryOrSkillTaken(db));
  }
  if (store.idExists.skill(db, e.id)) {
    throw fail('duplicate_id', `ID "${e.id}" is already used by a skill.`, e.id);
  }
  const before = store.getEntry(db, e.id);
  store.putEntry(db, e, at);
  return { op: { op: op.op, entry: e }, target_id: e.id, before, after: store.getEntry(db, e.id) };
}

function upsertFact(db, op) {
  const f = { ...op.fact };
  if (!f.id) f.id = `${f.entry_id}.f${store.maxSuffix(db, 'facts', `${f.entry_id}.f`) + 1}`;
  const before = store.getFact(db, f.id);
  if (f.position === undefined) {
    f.position = before ? before.position : (store.maxFactPosition(db, f.entry_id) ?? -1) + 1;
  }
  store.putFact(db, f);
  return { op: { op: op.op, fact: f }, target_id: f.id, before, after: store.getFact(db, f.id) };
}

function upsertSource(db, op) {
  const s = { ...op.source };
  if (!s.id) {
    const owner = s.fact_id || s.entry_id;
    if (!owner) throw fail('source_owner', 'A source needs an entry_id or a fact_id.');
    s.id = `${owner}.s${store.maxSuffix(db, 'sources', `${owner}.s`) + 1}`;
  }
  const before = store.getSource(db, s.id);
  store.putSource(db, s);
  return {
    op: { op: op.op, source: s },
    target_id: s.id,
    before,
    after: store.getSource(db, s.id),
  };
}

function upsertSkill(db, op) {
  const s = { ...op.skill };
  if (!s.id) s.id = freeId(slug(s.name), entryOrSkillTaken(db));
  if (store.idExists.entry(db, s.id)) {
    throw fail('duplicate_id', `ID "${s.id}" is already used by an entry.`, s.id);
  }
  const before = store.getSkill(db, s.id);
  store.putSkill(db, s);
  return { op: { op: op.op, skill: s }, target_id: s.id, before, after: store.getSkill(db, s.id) };
}

function upsertPreference(db, op, at) {
  const p = { ...op.preference };
  if (!p.id) p.id = freeId(slug(p.rule), (id) => store.idExists.preference(db, id));
  const before = store.getPreference(db, p.id);
  store.putPreference(db, p, at);
  return {
    op: { op: op.op, preference: p },
    target_id: p.id,
    before,
    after: store.getPreference(db, p.id),
  };
}

function requireFound(record, what, id) {
  if (!record) throw fail('not_found', `No ${what} with ID "${id}".`, id);
  return record;
}

const HANDLERS = {
  upsert_entry: upsertEntry,
  upsert_fact: upsertFact,
  upsert_source: upsertSource,
  upsert_skill: upsertSkill,
  upsert_preference: upsertPreference,
  delete_entry(db, op) {
    const before = requireFound(store.getEntry(db, op.id), 'entry', op.id);
    const cascade = store.deleteEntryCascade(db, op.id);
    return { op, target_id: op.id, before: { ...before, cascade }, after: null };
  },
  delete_fact(db, op) {
    const before = requireFound(store.getFact(db, op.id), 'fact', op.id);
    const cascade = store.deleteFactCascade(db, op.id);
    return { op, target_id: op.id, before: { ...before, cascade }, after: null };
  },
  delete_source(db, op) {
    const before = requireFound(store.getSource(db, op.id), 'source', op.id);
    store.deleteSource(db, op.id);
    return { op, target_id: op.id, before, after: null };
  },
  delete_skill(db, op) {
    const before = requireFound(store.getSkill(db, op.id), 'skill', op.id);
    const cascade = store.deleteSkillCascade(db, op.id);
    return { op, target_id: op.id, before: { ...before, cascade }, after: null };
  },
  delete_preference(db, op) {
    const before = requireFound(store.getPreference(db, op.id), 'preference', op.id);
    store.deletePreference(db, op.id);
    return { op, target_id: op.id, before, after: null };
  },
  // Link changes are recorded under the link's from_id; the full link is in before/after.
  add_link(db, op) {
    if (store.getLink(db, op.link)) {
      throw fail(
        'duplicate_link',
        `Link ${op.link.from_id} -${op.link.type}-> ${op.link.to_id} already exists.`,
        op.link.from_id,
      );
    }
    store.insertLink(db, op.link);
    return { op, target_id: op.link.from_id, before: null, after: store.getLink(db, op.link) };
  },
  remove_link(db, op) {
    const before = store.getLink(db, op.link);
    if (!before) {
      throw fail(
        'not_found',
        `Link ${op.link.from_id} -${op.link.type}-> ${op.link.to_id} does not exist.`,
        op.link.from_id,
      );
    }
    store.deleteLink(db, op.link);
    return { op, target_id: op.link.from_id, before, after: null };
  },
};

// Applies all ops in order. Returns { issues, resolved, changes, touched }; with any op-level
// issue the caller must discard the transaction.
export function applyOps(db, rawOps, at) {
  const issues = [];
  const resolved = [];
  const changes = [];
  const touched = new Map(); // target id -> index of the last op that touched it
  rawOps.forEach((raw, index) => {
    const parsed = parseOp(raw, index);
    if (!parsed.ok) {
      issues.push(...parsed.issues);
      return;
    }
    try {
      const r = HANDLERS[parsed.op.op](db, parsed.op, at);
      resolved.push(r.op);
      changes.push({ op: r.op.op, target_id: r.target_id, before: r.before, after: r.after });
      touched.set(r.target_id, index);
    } catch (e) {
      if (!(e instanceof MemoryError)) throw e;
      issues.push({
        code: e.code,
        message: `Operation ${index + 1} (${parsed.op.op}): ${e.message}`,
        target_id: e.details?.target_id,
        op_index: index,
      });
    }
  });
  return { issues, resolved, changes, touched };
}
