// Row <-> record mapping and the only SQL that touches the data tables.
// Records use the contract's shapes; optional fields are null when absent.

const b = (v) => (v === null || v === undefined ? null : v ? 1 : 0);
const n = (v) => (v === undefined ? null : v);
const j = (v) => JSON.stringify(v ?? {});

const toEntry = (r) => ({
  id: r.id,
  category: r.category,
  title: r.title,
  organization: r.organization,
  start_date: r.start_date,
  end_date: r.end_date,
  visibility: r.visibility,
  last_confirmed: r.last_confirmed,
  extra: JSON.parse(r.extra),
});
const toFact = (r) => ({
  id: r.id,
  entry_id: r.entry_id,
  kind: r.kind,
  text: r.text,
  personal: r.personal === null ? null : r.personal === 1,
  metric: r.metric ? JSON.parse(r.metric) : null,
  visibility: r.visibility,
  position: r.position,
});
const toSource = (r) => ({
  id: r.id,
  entry_id: r.entry_id,
  fact_id: r.fact_id,
  kind: r.kind,
  supports: r.supports,
  reference: r.reference,
  shareable: r.shareable === 1,
});
const toSkill = (r) => ({
  id: r.id,
  name: r.name,
  category: r.category,
  explicit: r.explicit === 1,
  proficiency: r.proficiency,
  description: r.description,
  visibility: r.visibility,
});
const toPreference = (r) => ({ id: r.id, rule: r.rule, scope: r.scope, active: r.active === 1 });
const toLink = (r) => ({ from_id: r.from_id, to_id: r.to_id, type: r.type });

const one = (db, sql, ...p) => db.prepare(sql).get(...p);
const all = (db, sql, ...p) => db.prepare(sql).all(...p);

export const getEntry = (db, id) => {
  const r = one(db, 'SELECT * FROM entries WHERE id = ?', id);
  return r ? toEntry(r) : null;
};
export const getFact = (db, id) => {
  const r = one(db, 'SELECT * FROM facts WHERE id = ?', id);
  return r ? toFact(r) : null;
};
export const getSource = (db, id) => {
  const r = one(db, 'SELECT * FROM sources WHERE id = ?', id);
  return r ? toSource(r) : null;
};
export const getSkill = (db, id) => {
  const r = one(db, 'SELECT * FROM skills WHERE id = ?', id);
  return r ? toSkill(r) : null;
};
export const getPreference = (db, id) => {
  const r = one(db, 'SELECT * FROM preferences WHERE id = ?', id);
  return r ? toPreference(r) : null;
};
export const getLink = (db, l) => {
  const r = one(
    db,
    'SELECT * FROM links WHERE from_id = ? AND to_id = ? AND type = ?',
    l.from_id,
    l.to_id,
    l.type,
  );
  return r ? toLink(r) : null;
};

export function putEntry(db, e, at) {
  db.prepare(
    `INSERT INTO entries (id, category, title, organization, start_date, end_date, visibility,
       last_confirmed, created_at, updated_at, extra)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET category = excluded.category, title = excluded.title,
       organization = excluded.organization, start_date = excluded.start_date,
       end_date = excluded.end_date, visibility = excluded.visibility,
       last_confirmed = excluded.last_confirmed, updated_at = excluded.updated_at,
       extra = excluded.extra`,
  ).run(
    e.id,
    e.category,
    n(e.title),
    n(e.organization),
    n(e.start_date),
    n(e.end_date),
    e.visibility,
    n(e.last_confirmed),
    at,
    at,
    j(e.extra),
  );
}
export function putFact(db, f) {
  db.prepare(
    `INSERT INTO facts (id, entry_id, kind, text, personal, metric, visibility, position)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET entry_id = excluded.entry_id, kind = excluded.kind,
       text = excluded.text, personal = excluded.personal, metric = excluded.metric,
       visibility = excluded.visibility, position = excluded.position`,
  ).run(
    f.id,
    f.entry_id,
    f.kind,
    f.text,
    b(f.personal),
    f.metric ? JSON.stringify(f.metric) : null,
    f.visibility,
    f.position,
  );
}
export function putSource(db, s) {
  db.prepare(
    `INSERT INTO sources (id, entry_id, fact_id, kind, supports, reference, shareable)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET entry_id = excluded.entry_id, fact_id = excluded.fact_id,
       kind = excluded.kind, supports = excluded.supports, reference = excluded.reference,
       shareable = excluded.shareable`,
  ).run(s.id, n(s.entry_id), n(s.fact_id), s.kind, s.supports, n(s.reference), b(s.shareable));
}
export function putSkill(db, s) {
  db.prepare(
    `INSERT INTO skills (id, name, category, explicit, proficiency, description, visibility)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, category = excluded.category,
       explicit = excluded.explicit, proficiency = excluded.proficiency,
       description = excluded.description, visibility = excluded.visibility`,
  ).run(
    s.id,
    s.name,
    n(s.category),
    b(s.explicit),
    n(s.proficiency),
    n(s.description),
    s.visibility,
  );
}
export function putPreference(db, p, at) {
  db.prepare(
    `INSERT INTO preferences (id, rule, scope, created_at, active) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET rule = excluded.rule, scope = excluded.scope,
       active = excluded.active`,
  ).run(p.id, p.rule, p.scope, at, b(p.active));
}
export function insertLink(db, l) {
  db.prepare('INSERT INTO links (from_id, to_id, type) VALUES (?, ?, ?)').run(
    l.from_id,
    l.to_id,
    l.type,
  );
}
export function deleteLink(db, l) {
  db.prepare('DELETE FROM links WHERE from_id = ? AND to_id = ? AND type = ?').run(
    l.from_id,
    l.to_id,
    l.type,
  );
}

const linksTouching = (db, ids) =>
  ids.length === 0
    ? []
    : all(
        db,
        `SELECT * FROM links WHERE from_id IN (${ids.map(() => '?').join(',')})
           OR to_id IN (${ids.map(() => '?').join(',')}) ORDER BY from_id, to_id, type`,
        ...ids,
        ...ids,
      ).map(toLink);

const sourcesOwnedBy = (db, entryId, factIds) => {
  const rows = all(db, 'SELECT * FROM sources WHERE entry_id = ? ORDER BY id', entryId);
  const seen = new Set(rows.map((r) => r.id));
  for (const fid of factIds) {
    for (const r of all(db, 'SELECT * FROM sources WHERE fact_id = ? ORDER BY id', fid)) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        rows.push(r);
      }
    }
  }
  return rows.map(toSource);
};

// Deletes the entry with its facts, their sources and every link touching them. Returns what went.
export function deleteEntryCascade(db, id) {
  const facts = all(db, 'SELECT * FROM facts WHERE entry_id = ? ORDER BY position, id', id).map(
    toFact,
  );
  const factIds = facts.map((f) => f.id);
  const sources = sourcesOwnedBy(db, id, factIds);
  const links = linksTouching(db, [id, ...factIds]);
  for (const l of links) deleteLink(db, l);
  for (const s of sources) db.prepare('DELETE FROM sources WHERE id = ?').run(s.id);
  db.prepare('DELETE FROM facts WHERE entry_id = ?').run(id);
  db.prepare('DELETE FROM entries WHERE id = ?').run(id);
  return { facts, sources, links };
}
export function deleteFactCascade(db, id) {
  const sources = all(db, 'SELECT * FROM sources WHERE fact_id = ? ORDER BY id', id).map(toSource);
  const links = linksTouching(db, [id]);
  for (const l of links) deleteLink(db, l);
  db.prepare('DELETE FROM sources WHERE fact_id = ?').run(id);
  db.prepare('DELETE FROM facts WHERE id = ?').run(id);
  return { sources, links };
}
export function deleteSkillCascade(db, id) {
  const links = linksTouching(db, [id]);
  for (const l of links) deleteLink(db, l);
  db.prepare('DELETE FROM skills WHERE id = ?').run(id);
  return { links };
}
export const deleteSource = (db, id) => db.prepare('DELETE FROM sources WHERE id = ?').run(id);
export const deletePreference = (db, id) =>
  db.prepare('DELETE FROM preferences WHERE id = ?').run(id);

export const factsOfEntry = (db, entryId) =>
  all(db, 'SELECT * FROM facts WHERE entry_id = ? ORDER BY position, id', entryId).map(toFact);
export const ownedSources = (db, entryId, factIds) => sourcesOwnedBy(db, entryId, factIds);
export const sourcesOfFact = (db, factId) =>
  all(db, 'SELECT * FROM sources WHERE fact_id = ? ORDER BY id', factId).map(toSource);
export const linksOut = (db, id) =>
  all(db, 'SELECT * FROM links WHERE from_id = ? ORDER BY type, to_id', id).map(toLink);
export const linksIn = (db, id) =>
  all(db, 'SELECT * FROM links WHERE to_id = ? ORDER BY type, from_id', id).map(toLink);

export const idExists = {
  entry: (db, id) => !!one(db, 'SELECT 1 AS x FROM entries WHERE id = ?', id),
  skill: (db, id) => !!one(db, 'SELECT 1 AS x FROM skills WHERE id = ?', id),
  preference: (db, id) => !!one(db, 'SELECT 1 AS x FROM preferences WHERE id = ?', id),
};

// Highest N among IDs of the form `${prefix}${N}`, in the live table and in history, so the ID of
// a deleted fact or source is never handed out again.
export function maxSuffix(db, table, prefix) {
  const like = `${prefix.replace(/[\\%_]/g, '\\$&')}%`;
  const rows = all(
    db,
    `SELECT id FROM ${table} WHERE id LIKE ? ESCAPE '\\'
     UNION SELECT target_id AS id FROM changes WHERE target_id LIKE ? ESCAPE '\\'`,
    like,
    like,
  );
  let max = 0;
  for (const { id } of rows) {
    const rest = id.slice(prefix.length);
    if (/^\d+$/.test(rest)) max = Math.max(max, Number(rest));
  }
  // Records removed by a cascade (delete_entry, delete_fact) also live inside the before/after
  // JSON of history, as `"id":"<prefix>N"`. Their creation rows already name them in target_id,
  // so this is a second net (for example for history written by other tools), not the only one.
  const jsonLike = `%"id":"${like}`;
  const idInJson = new RegExp(`"id":"${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+)"`, 'g');
  for (const { text } of all(
    db,
    `SELECT COALESCE(before, '') || COALESCE(after, '') AS text FROM changes
     WHERE before LIKE ? ESCAPE '\\' OR after LIKE ? ESCAPE '\\'`,
    jsonLike,
    jsonLike,
  )) {
    for (const m of text.matchAll(idInJson)) max = Math.max(max, Number(m[1]));
  }
  return max;
}
export const maxFactPosition = (db, entryId) =>
  one(db, 'SELECT MAX(position) AS m FROM facts WHERE entry_id = ?', entryId).m;

export function loadState(db) {
  return {
    entries: all(db, 'SELECT * FROM entries ORDER BY id').map(toEntry),
    facts: all(db, 'SELECT * FROM facts ORDER BY entry_id, position, id').map(toFact),
    links: all(db, 'SELECT * FROM links ORDER BY from_id, type, to_id').map(toLink),
    sources: all(db, 'SELECT * FROM sources ORDER BY id').map(toSource),
    skills: all(db, 'SELECT * FROM skills ORDER BY id').map(toSkill),
    preferences: all(db, 'SELECT * FROM preferences ORDER BY id').map(toPreference),
  };
}

export function latestChangeId(db) {
  return one(db, 'SELECT COALESCE(MAX(id), 0) AS m FROM changes').m;
}

export function insertChange(db, c) {
  const res = db
    .prepare(
      `INSERT INTO changes (at, actor, op, target_id, before, after, note, proposal_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      c.at,
      c.actor,
      c.op,
      c.target_id,
      c.before === null ? null : JSON.stringify(c.before),
      c.after === null ? null : JSON.stringify(c.after),
      n(c.note),
      n(c.proposal_id),
    );
  return Number(res.lastInsertRowid);
}

const toChange = (r) => ({
  id: r.id,
  at: r.at,
  actor: r.actor,
  op: r.op,
  target_id: r.target_id,
  before: r.before === null ? null : JSON.parse(r.before),
  after: r.after === null ? null : JSON.parse(r.after),
  note: r.note,
  proposal_id: r.proposal_id,
});
export function selectChanges(db, { targetId, limit }) {
  const rows = targetId
    ? all(db, 'SELECT * FROM changes WHERE target_id = ? ORDER BY id DESC LIMIT ?', targetId, limit)
    : all(db, 'SELECT * FROM changes ORDER BY id DESC LIMIT ?', limit);
  return rows.map(toChange);
}
