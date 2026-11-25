// An in-memory index over a loaded state: lookups, link maps and effective visibility.

function push(map, key, value) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

export function indexState(state) {
  const entries = new Map(state.entries.map((e) => [e.id, e]));
  const facts = new Map(state.facts.map((f) => [f.id, f]));
  const skills = new Map(state.skills.map((s) => [s.id, s]));
  const outLinks = new Map();
  const inLinks = new Map();
  for (const l of state.links) {
    push(outLinks, l.from_id, l);
    push(inLinks, l.to_id, l);
  }
  const byOrder = (a, b) =>
    a.type.localeCompare(b.type) ||
    a.to_id.localeCompare(b.to_id) ||
    a.from_id.localeCompare(b.from_id);
  for (const list of outLinks.values()) list.sort(byOrder);
  for (const list of inLinks.values()) list.sort(byOrder);
  const factsByEntry = new Map();
  for (const f of state.facts) push(factsByEntry, f.entry_id, f);

  // A private entry makes its facts and sources private whatever their own field says.
  function isPrivate(id) {
    const e = entries.get(id);
    if (e) return e.visibility === 'private';
    const f = facts.get(id);
    if (f) return f.visibility === 'private' || entries.get(f.entry_id)?.visibility === 'private';
    const s = skills.get(id);
    return s ? s.visibility === 'private' : false;
  }
  function isSourcePrivate(source) {
    const owner = source.fact_id || source.entry_id;
    return owner ? isPrivate(owner) : false;
  }

  return {
    state,
    entries,
    facts,
    skills,
    factsByEntry,
    out: (id) => outLinks.get(id) ?? [],
    in: (id) => inLinks.get(id) ?? [],
    isPrivate,
    isSourcePrivate,
    exists: (id) => entries.has(id) || facts.has(id) || skills.has(id),
  };
}
