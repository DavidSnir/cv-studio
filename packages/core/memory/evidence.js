const MAX_PATHS = 100;

// Each skill is expanded at most once, so cycles are ignored and a layered graph of skills costs
// one visit per skill, not one per path. A skill reached by several routes shows under the first.
function linkPaths(ix, skill, restrict) {
  const out = [];
  const expanded = new Set([skill.id]);
  function walk(node, path) {
    for (const l of ix.out(node)) {
      if (l.type !== 'demonstrates' || out.length >= MAX_PATHS) continue;
      const to = l.to_id;
      if (restrict && ix.isPrivate(to)) continue;
      if (ix.skills.has(to)) {
        if (expanded.has(to)) continue;
        expanded.add(to);
        walk(to, [...path, to]);
      } else if (ix.entries.has(to) || ix.facts.has(to)) {
        out.push({ via: 'link', ids: [...path, to] });
      }
    }
  }
  walk(skill.id, [skill.id]);
  return out;
}

function toolPaths(ix, skill, restrict) {
  const names = new Set([skill.name.toLowerCase(), skill.id.toLowerCase()]);
  const out = [];
  for (const e of ix.state.entries) {
    const tools = e.extra?.tools;
    if (!Array.isArray(tools)) continue;
    if (restrict && ix.isPrivate(e.id)) continue;
    if (tools.some((t) => typeof t === 'string' && names.has(t.toLowerCase()))) {
      out.push({ via: 'tools', ids: [skill.id, e.id] });
    }
  }
  return out;
}

function collect(ix, skill, restrict) {
  return [...linkPaths(ix, skill, restrict), ...toolPaths(ix, skill, restrict)];
}

// Evidence for one skill. A public skill is supported by public entries and facts only.
export function evidenceFor(ix, skill) {
  const restrict = skill.visibility !== 'private';
  const paths = collect(ix, skill, restrict);
  const warnings = [];
  if (paths.length === 0) {
    warnings.push({
      code: 'skill_no_evidence',
      message: `Skill "${skill.name}" has no evidence: no demonstrates link or entry tools reach a fact or entry.`,
      target_id: skill.id,
    });
    if (restrict && collect(ix, skill, false).length > 0) {
      warnings.push({
        code: 'private_evidence_only',
        message: `Skill "${skill.name}" is public but only private entries or facts support it.`,
        target_id: skill.id,
      });
    }
  }
  return { paths, warnings };
}
