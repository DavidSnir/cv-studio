// Reads the whole memory through the public @cv-studio/core/memory API only.
//
// The API has no "list everything" call, so ids come from `history()`: every record that exists
// was written by a commit, so its ID is the target of some change. Each ID is then read with
// `get()`. Ask the lead for a real list method if this ever becomes a bottleneck.

const ALL = Number.MAX_SAFE_INTEGER;

const byNumberedId = (a, b) => {
  const [, pa, na] = /^(.*?)(\d+)$/.exec(a.id) ?? [null, a.id, 0];
  const [, pb, nb] = /^(.*?)(\d+)$/.exec(b.id) ?? [null, b.id, 0];
  return pa.localeCompare(pb) || Number(na) - Number(nb);
};

export function readAll(memory) {
  const ids = [...new Set(memory.history({ limit: ALL }).map((c) => c.target_id))].sort();
  const entries = [];
  const skills = [];
  const preferences = [];
  const links = [];
  const addLinks = (rec) => {
    for (const l of rec.links.out) links.push(l);
  };
  for (const id of ids) {
    const rec = memory.get(id);
    if (!rec) continue;
    if (rec.type === 'entry') {
      const facts = [...rec.facts].sort((a, b) => a.position - b.position);
      const sources = [...rec.sources].sort(byNumberedId);
      const factLinks = facts.flatMap((f) => memory.get(f.id).links.out);
      entries.push({ ...rec.record, facts, sources, links: rec.links.out, factLinks });
      addLinks(rec);
      links.push(...factLinks);
    } else if (rec.type === 'skill') {
      skills.push({ ...rec.record, links: rec.links.out });
      addLinks(rec);
    } else if (rec.type === 'preference') preferences.push(rec.record);
  }
  return { entries, skills, preferences, links };
}

export function countStored(all) {
  const out = {
    entries: {},
    facts: 0,
    links: all.links.length,
    sources: 0,
    skills: 0,
    preferences: 0,
  };
  for (const e of all.entries) {
    out.entries[e.category] = (out.entries[e.category] ?? 0) + 1;
    out.facts += e.facts.length;
    out.sources += e.sources.length;
  }
  out.skills = all.skills.length;
  out.preferences = all.preferences.length;
  return out;
}
