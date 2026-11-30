// Code checks of the pipeline (CONTRACT.md). Pure functions over the model's structured output and the
// rendered documents; nothing here calls a model or writes anything.
import { PLACEHOLDER_RES, contactProblems, deriveMemoryFacts, idLeaks } from './guard.js';
import { leaksSpan } from './text.js';

export function publicIds(memory) {
  const list = memory.list({ includePrivate: false });
  const linked = new Map();
  const link = (a, b) => (linked.get(a) ?? linked.set(a, new Set()).get(a)).add(b);
  for (const l of list.links ?? []) {
    link(l.from_id, l.to_id);
    link(l.to_id, l.from_id);
  }
  // last_confirmed is bookkeeping, not a date of the entry.
  const flat = (e) => Object.entries(e).filter(([k]) => k !== 'last_confirmed')
    .map(([, v]) => (typeof v === 'object' ? JSON.stringify(v) : v)).join(' ');
  return {
    facts: new Set(list.facts.map((f) => f.id)),
    entries: new Set(list.entries.map((e) => e.id)),
    category: new Map(list.entries.map((e) => [e.id, e.category])),
    skills: new Set((list.skills ?? []).map((k) => k.id)),
    factEntry: new Map(list.facts.map((f) => [f.id, f.entry_id])),
    factText: new Map(list.facts.map((f) => [f.id, `${f.text ?? ''} ${f.metric?.text ?? f.metric ?? ''}`])),
    entryText: new Map(list.entries.map((e) => [e.id, flat(e)])),
    entryEnd: new Map(list.entries.map((e) => [e.id, e.end_date])),
    skillName: new Map((list.skills ?? []).map((k) => [k.id, k.name])),
    linked,
  };
}

/** Id sanity for one pipeline step; returns messages. */
export function checkIds(step, data, ids, requirementIds) {
  const bad = [];
  const fact = (id, where) => { if (!ids.facts.has(id)) bad.push(`${where}: unknown fact ${id}`); };
  const record = (id, where) => {
    if (!ids.facts.has(id) && !ids.entries.has(id) && !ids.skills?.has(id)) bad.push(`${where}: unknown id ${id}`);
  };
  if (step === 'requirements') {
    const seen = new Set();
    for (const r of data.requirements) {
      if (seen.has(r.id)) bad.push(`requirements: duplicate id ${r.id}`);
      seen.add(r.id);
    }
  } else if (step === 'evidence') {
    for (const item of data.items) {
      if (!requirementIds.has(item.requirement_id)) bad.push(`evidence: unknown requirement ${item.requirement_id}`);
      for (const id of item.fact_ids) fact(id, 'evidence');
    }
    const covered = new Set(data.items.map((i) => i.requirement_id));
    for (const id of requirementIds) if (!covered.has(id)) bad.push(`evidence: requirement ${id} not covered`);
  } else {
    for (const section of data.sections) {
      for (const item of section.items) {
        if (item.entry_id && !ids.entries.has(item.entry_id)) bad.push(`draft: unknown entry ${item.entry_id}`);
        const allowed = item.entry_id ? new Set([item.entry_id, ...(ids.linked?.get(item.entry_id) ?? [])]) : null;
        for (const b of item.bullets) {
          for (const id of b.fact_ids) {
            // a bullet cites facts, or an entry that has none (a certification); never a skill record
            if (!ids.facts.has(id) && !ids.entries.has(id)) bad.push(`draft bullet: unknown id ${id}`);
            const owner = ids.factEntry.get(id) ?? (ids.entries.has(id) ? id : null);
            if (allowed && owner && !allowed.has(owner)) {
              bad.push(`draft bullet: fact ${id} is not under (or linked to) entry ${item.entry_id}`);
            }
          }
        }
      }
    }
    for (const s of data.skills) for (const id of s.evidence_ids) record(id, 'draft skill');
  }
  return bad;
}

// Numbers (with %), capitalised words and tech-style terms (node.js, C++).
const TERM = /\d[\d.,]*%?|[A-Z][A-Za-z0-9+#]*(?:\.[A-Za-z0-9]+)*/g;

function hasTerm(source, term) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`);
  return new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'i').test(source);
}

/** Soft check: numbers and tech-style terms in a bullet should appear in what it cites. */
export function groundingWarnings(draft, ids) {
  const warn = [];
  for (const section of draft.sections ?? []) {
    for (const item of section.items) {
      for (const b of item.bullets) {
        // entry titles and dates (the item's, the cited entries, each cited fact's parent) are sources too
        const entries = [item.entry_id, ...b.fact_ids, ...b.fact_ids.map((id) => ids.factEntry?.get(id))];
        const source = [
          ...b.fact_ids.map((id) => ids.factText?.get(id) ?? ''), ...entries.map((id) => ids.entryText?.get(id) ?? ''),
        ].join(' ');
        const missing = [...new Set(b.text.replace(/^\S+\s*/, '').match(TERM) ?? [])]
          .filter((t) => !hasTerm(source, t.replace(/[.,]+$/, '')));
        if (missing.length) warn.push(`"${b.text.slice(0, 60)}...": not in cited facts: ${missing.join(', ')}`);
      }
    }
  }
  for (const item of (draft.sections ?? []).flatMap((s) => s.items)) {
    if (!item.entry_id) continue;
    const entries = [item.entry_id, ...(ids.linked?.get(item.entry_id) ?? [])];
    const source = entries.map((id) => ids.entryText?.get(id) ?? '').join(' ');
    const missing = [item.heading, item.subheading].filter(Boolean).flatMap((t) => t.match(TERM) ?? [])
      .filter((t) => !hasTerm(source, t.replace(/[.,]+$/, '')));
    if (missing.length) warn.push(`heading "${item.heading ?? item.subheading}": not in its entry: ${[...new Set(missing)].join(', ')}`);
  }
  return warn;
}

// Every employer-facing string the model wrote.
function draftTexts(draft) {
  const items = (s) => s.items.flatMap((i) => [i.heading, i.subheading, i.dates, ...i.bullets.map((b) => b.text)]);
  return [...draft.sections.flatMap((s) => [s.title, ...items(s)]), ...draft.skills.map((s) => s.name)]
    .filter(Boolean).join('\n');
}

const placeholders = (text) => PLACEHOLDER_RES.flatMap((re) => text.match(re)?.[0] ?? []);

export function checkDraft({ draft, evidence, requirements, memory }) {
  const ids = publicIds(memory);
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  const requirementIds = new Set((requirements?.requirements ?? []).map((r) => r.id));
  const idProblems = [
    ...(evidence ? checkIds('evidence', evidence, ids, requirementIds) : []),
    ...checkIds('draft', draft, ids, requirementIds),
  ];
  for (const message of idProblems) add(message.includes('not under') ? 'wrong_entry' : 'unknown_id', message);

  const norm = (t) => String(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  for (const skill of draft.skills) {
    // The shown name must be a cited skill's name, or appear in what the skill cites.
    const named = skill.evidence_ids.some((id) => {
      const name = ids.skillName.get(id);
      return name && (norm(name).includes(norm(skill.name)) || norm(skill.name).includes(norm(name)));
    });
    const sources = norm(skill.evidence_ids.map((id) => `${ids.factText.get(id) ?? ''} ${ids.entryText.get(id) ?? ''}`).join(' '));
    const words = norm(skill.name).split(' ').filter(Boolean);
    if (!named && !words.every((word) => ` ${sources} `.includes(` ${word} `))) {
      add('unevidenced_skill', `skill "${skill.name}" is not named by the evidence it cites`);
    }
    const onlySkills = skill.evidence_ids.every((id) => ids.skills.has(id));
    if (onlySkills && skill.evidence_ids.every((id) => !memory.evidence(id).supported)) {
      add('unevidenced_skill', `skill "${skill.name}" has no supporting fact or entry`);
    }
  }

  // A project is detailed once: its facts' bullets all sit in the same item.
  const places = new Map();
  draft.sections.forEach((section, s) => section.items.forEach((item, i) => {
    const used = [item.entry_id, ...item.bullets.flatMap((b) => b.fact_ids.map((id) => ids.factEntry.get(id) ?? id))];
    for (const entry of used) {
      if (ids.category.get(entry) === 'project') (places.get(entry) ?? places.set(entry, new Set()).get(entry)).add(`${s}.${i}`);
    }
  }));
  for (const [entry, where] of places) {
    if (where.size > 1) add('repeated_project', `project ${entry} is detailed in ${where.size} items; keep one`);
  }

  // Years shown on an item must appear in its entry or a linked one.
  for (const item of draft.sections.flatMap((s) => s.items)) {
    if (!item.entry_id) {
      if (item.heading || item.subheading || item.dates) add('missing_entry', `item "${item.heading ?? item.dates}" has no entry_id`);
      continue;
    }
    if (!item.dates) continue;
    if (/present|current/i.test(item.dates) && ids.entryEnd.get(item.entry_id)
      && ids.entryEnd.get(item.entry_id) < new Date().toISOString().slice(0, 7)) {
      add('wrong_date', `dates "${item.dates}": ${item.entry_id} has already ended`);
    }
    const sources = [item.entry_id, ...(ids.linked.get(item.entry_id) ?? [])].map((id) => ids.entryText.get(id) ?? '').join(' ');
    const wrong = (item.dates.match(/(?:19|20)\d\d/g) ?? []).filter((year) => !sources.includes(year));
    if (wrong.length) add('wrong_date', `dates "${item.dates}": ${wrong.join(', ')} is not recorded for ${item.entry_id}`);
  }

  const text = draftTexts(draft);
  for (const id of idLeaks(text, deriveMemoryFacts(memory).ids)) add('internal_id', `internal id "${id}" appears in resume text`);
  for (const hit of placeholders(text)) add('placeholder', `placeholder "${hit}" in resume text`);

  return { errors, warnings: groundingWarnings(draft, ids).map((message) => ({ code: 'ungrounded_term', message })) };
}

// `context` is the vacancy's own wording: a private title that the posting also uses is not a leak in gaps.md.
export function checkDocuments({ resumeMd, gapsMd, memory, context = '' }) {
  const derived = deriveMemoryFacts(memory);
  const publicList = memory.list({ includePrivate: false });
  // Product names such as "Booking.com" in recorded public facts are not contact details.
  const publicText = [...publicList.facts.map((f) => f.text), ...publicList.entries.map((e) => e.title)].join(' ').toLowerCase();
  const problems = [];
  const add = (code, message) => problems.push({ code, message });
  const both = `${resumeMd}\n${gapsMd}`;
  const leaks = (t) => leaksSpan(resumeMd, t) || (leaksSpan(gapsMd, t) && !leaksSpan(context, t));
  // Messages never quote the private text: they can reach logs and repair prompts.
  const leaked = derived.privateTexts.filter(leaks);
  if (leaked.length) add('private_text', `${leaked.length} private text(s) appear in the documents`);
  const refs = derived.nonshareableRefs.filter((r) => both.toLowerCase().includes(r.toLowerCase()));
  if (refs.length) add('nonshareable_ref', `${refs.length} non-shareable source reference(s) appear in the documents`);
  const bareRecorded = (c) => !/[@/+]/.test(c) && publicText.includes(c.toLowerCase());
  for (const contact of contactProblems(resumeMd, derived.allowed).filter((c) => !bareRecorded(c))) add('foreign_contact', `contact "${contact}" is not in the profile`);
  for (const id of idLeaks(resumeMd, derived.ids)) add('internal_id', `internal id "${id}" in resume.md`);
  for (const hit of placeholders(resumeMd)) add('placeholder', `placeholder "${hit}" in resume.md`);
  return problems;
}
