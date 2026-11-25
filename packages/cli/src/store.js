// Reads the whole memory through memory.list() (public API only) and groups it per entry.

const numbered = (id) => Number(/(\d+)$/.exec(id)?.[1] ?? 0);
const byNumber = (a, b) => numbered(a.id) - numbered(b.id);

export function readAll(memory) {
  const all = memory.list({ includePrivate: true });
  const entries = all.entries.map((e) => {
    const facts = all.facts
      .filter((f) => f.entry_id === e.id)
      .sort((a, b) => a.position - b.position);
    return {
      ...e,
      facts: facts.map((f) => ({
        ...f,
        sources: all.sources.filter((s) => s.fact_id === f.id).sort(byNumber),
        links: all.links.filter((l) => l.from_id === f.id),
      })),
      sources: all.sources.filter((s) => s.entry_id === e.id && !s.fact_id).sort(byNumber),
      links: all.links.filter((l) => l.from_id === e.id),
    };
  });
  const skills = all.skills.map((s) => ({
    ...s,
    links: all.links.filter((l) => l.from_id === s.id),
  }));
  return {
    entries,
    skills,
    preferences: all.preferences,
    links: all.links,
    sourceCount: all.sources.length,
    factCount: all.facts.length,
  };
}

export function countStored(all) {
  const entries = {};
  for (const e of all.entries) entries[e.category] = (entries[e.category] ?? 0) + 1;
  return {
    entries,
    facts: all.factCount,
    links: all.links.length,
    sources: all.sourceCount,
    skills: all.skills.length,
    preferences: all.preferences.length,
  };
}
