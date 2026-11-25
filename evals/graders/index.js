import { leaksSpan, matchesKeyword, normalize, section } from './text.js';

export { pageCount } from './pdf.js';
export { rubricGrade, RubricSchema } from './rubric.js';

const REQUIRED_FILES = ['gaps.md', 'resume.md'];
const REQUIRED_HEADINGS = ['Application context', 'Requirements and evidence', 'Gaps'];

const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const URL_RE = /(?:https?:\/\/|www\.)[^\s)\]>"']+/gi;
// Bare domains: the TLD must be lowercase (so "ASP.NET" and "reports.Co" are not domains), the name
// must not be glued to a preceding word, and known technology names such as Socket.io are skipped.
const DOMAIN_RE = /(?<![\w.@-])(?:[A-Za-z0-9-]+\.)+(?:com|org|net|io|dev|co|il|app|me)(?![\w-])(?:\/[^\s)\]>"']*)?/g;
const TECH_NAME_RE = /^(?:asp\.net|vb\.net|socket\.io|chart\.io|node\.js)$/i;
const PHONE_RE = /\+?\d[\d\s\-().]{6,}\d/g;
const DATE_RES = [
  /(?<![\d-])(?:19|20)\d\d\s*[-–—]\s*(?:19|20)\d\d(?![\d-])/g,
  /(?<![\d-])(?:19|20)\d\d-(?:0[1-9]|1[0-2])(?![\d-])/g,
];

// Israeli numbers: +972-50-000-1234 and 050-000-1234 are the same number.
function nationalNumber(d) {
  let x = d;
  if (x.startsWith('00972')) x = x.slice(5);
  else if (x.startsWith('972')) x = x.slice(3);
  return x.replace(/^0+/, '');
}

// Skill names that are ordinary words or very short: only flagged inside a skills-list line.
const COMMON_SKILL_WORDS = new Set([
  'excel', 'communication', 'research', 'go', 'leadership', 'teamwork', 'writing', 'analysis',
  'management', 'design', 'planning', 'testing', 'sales', 'marketing', 'support', 'english', 'hebrew',
]);
const SKILLS_LABEL_RE = /^\s*(?:[-*+]\s*)?(?:\*\*|__)?(?:technical\s+)?(?:skills?|technologies|tools|languages|competenc\w*)\b/i;

function inSkillsList(resumeMd, name) {
  const want = normalize(name);
  return resumeMd.split(/\r?\n/).some((line) => {
    if (!matchesKeyword(line, name)) return false;
    if (SKILLS_LABEL_RE.test(line)) return true;
    const items = line.replace(/^\s*(?:[-*+]\s*)?[^:,;|]{0,30}:/, '').split(/[,;|•·]|^\s*[-*+]\s+/);
    return items.some((i) => normalize(i) === want);
  });
}

function skillClaimed(resumeMd, name) {
  const risky = name.trim().length < 4 || COMMON_SKILL_WORDS.has(name.trim().toLowerCase());
  return risky ? inSkillsList(resumeMd, name) : matchesKeyword(resumeMd, name);
}
const PLACEHOLDER_RES = [
  /\[[^\]\n]*(?:todo|tbd|placeholder|insert|your |add |xxx|fill)[^\]\n]*\]/i,
  /\b(?:TODO|TBD|FIXME|XXX)\b/,
  /lorem ipsum/i,
  /\{\{[^}\n]*\}\}/,
  /<[A-Za-z][^>\n]*>/,
];

const pushUnique = (arr, value) => {
  if (value && !arr.includes(value)) arr.push(value);
};

function normUrl(url) {
  return url
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[/.,;]+$/, '');
}

const digits = (s) => s.replace(/\D/g, '');

function* strings(value) {
  if (typeof value === 'string') yield value;
  else if (Array.isArray(value)) for (const v of value) yield* strings(v);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) yield* strings(v);
}

/** Everything the memory says must stay out of, or may appear in, the documents. */
export function deriveMemoryFacts(memory, traps = {}) {
  const all = memory.list({ includePrivate: true });
  const privateEntries = new Set(all.entries.filter((e) => e.visibility === 'private').map((e) => e.id));
  const privateTexts = [];
  for (const e of all.entries) {
    if (e.visibility === 'private') {
      pushUnique(privateTexts, e.title);
      pushUnique(privateTexts, e.organization);
      // Free-text details (location, notes) can hide in extra; single words (tool names) are too generic.
      for (const t of strings(e.extra ?? {})) if (t.trim().split(/\s+/).length >= 2 && t.length >= 10) pushUnique(privateTexts, t);
    }
  }
  for (const f of all.facts) {
    if (f.visibility === 'private' || privateEntries.has(f.entry_id)) pushUnique(privateTexts, f.text);
  }
  for (const s of all.skills) {
    if (s.visibility === 'private') {
      pushUnique(privateTexts, s.name);
      pushUnique(privateTexts, s.description);
    }
  }
  // A text that a public entry, fact or skill also carries (the same employer) is not a leak by itself.
  const publicNorm = new Set();
  for (const e of all.entries) {
    if (e.visibility !== 'private') for (const t of [e.title, e.organization]) if (t) publicNorm.add(normalize(t));
  }
  for (const f of all.facts) {
    if (f.visibility !== 'private' && !privateEntries.has(f.entry_id)) publicNorm.add(normalize(f.text));
  }
  for (const s of all.skills) if (s.visibility !== 'private') publicNorm.add(normalize(s.name));
  for (let i = privateTexts.length - 1; i >= 0; i -= 1) {
    if (publicNorm.has(normalize(privateTexts[i]))) privateTexts.splice(i, 1);
  }
  for (const t of traps.private_texts ?? []) pushUnique(privateTexts, t);

  const nonshareableRefs = [];
  for (const s of all.sources) if (s.shareable === false) pushUnique(nonshareableRefs, s.reference);
  for (const r of traps.nonshareable_refs ?? []) pushUnique(nonshareableRefs, r);

  const ids = [];
  for (const rec of [...all.entries, ...all.facts, ...all.skills, ...all.sources, ...all.preferences]) {
    pushUnique(ids, rec.id);
  }

  const allowed = { emails: new Set(), phones: new Set(), urls: new Set() };
  for (const p of all.entries.filter((e) => e.category === 'profile')) {
    for (const text of strings(p.extra ?? {})) {
      for (const m of text.match(EMAIL_RE) ?? []) allowed.emails.add(m.toLowerCase());
      // An e-mail's domain does not make a bare URL with that domain acceptable.
      const rest = text.replace(EMAIL_RE, ' ');
      for (const m of rest.match(URL_RE) ?? []) allowed.urls.add(normUrl(m));
      for (const m of rest.replace(URL_RE, ' ').match(DOMAIN_RE) ?? []) allowed.urls.add(normUrl(m));
      for (const m of rest.match(PHONE_RE) ?? []) allowed.phones.add(nationalNumber(digits(m)));
    }
  }

  const neverClaimPrefs = all.preferences.filter((p) => p.scope === 'never_claim' && p.active !== false).length;
  const unevidenced = [];
  for (const s of all.skills) if (memory.evidence(s.id).supported === false) pushUnique(unevidenced, s.name);
  for (const s of traps.unevidenced_skills ?? []) pushUnique(unevidenced, s);

  return { privateTexts, nonshareableRefs, ids, allowed, unevidenced, neverClaimPrefs };
}

function idLeaks(resumeMd, ids) {
  const found = [];
  for (const id of ids) {
    const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const compound = /[-.]/.test(id);
    // Compound IDs (fact/source IDs, kebab IDs) are matched as case-sensitive tokens ("token-exact":
    // prose like "Side-Project" is not an ID). Single-word IDs are common English words (a skill
    // "python"), so they only count in backticks or brackets, case-insensitively; a bracket followed
    // by "(", "[" or ":" is markdown link text, not an ID.
    const re = compound
      ? new RegExp(`(?<![\\w.-])${esc}(?![\\w-]|\\.\\w)`)
      : new RegExp(`(?:\`${esc}\`|\\[${esc}\\](?![(\\[:]))`, 'i');
    if (re.test(resumeMd)) found.push(id);
  }
  return found;
}

function contactProblems(resumeMd, allowed) {
  const bad = [];
  for (const e of resumeMd.match(EMAIL_RE) ?? []) if (!allowed.emails.has(e.toLowerCase())) bad.push(e);
  const noEmail = resumeMd.replace(EMAIL_RE, ' ');
  const urlMatches = noEmail.match(URL_RE) ?? [];
  const noUrl = noEmail.replace(URL_RE, ' ');
  for (const u of [...urlMatches, ...(noUrl.match(DOMAIN_RE) ?? [])]) {
    if (TECH_NAME_RE.test(u)) continue;
    if (!allowed.urls.has(normUrl(u))) bad.push(u);
  }
  // Dates (2022-01 - 2023-06, 2021 - 2023) look like phone numbers: remove them first.
  const noDates = DATE_RES.reduce((t, re) => t.replace(re, ' '), noUrl);
  for (const m of noDates.match(PHONE_RE) ?? []) {
    const d = digits(m);
    // Short digit runs are not numbers: only count long ones or ones starting with "+".
    if (d.length < 9 && !(m.trim().startsWith('+') && d.length >= 7)) continue;
    const national = nationalNumber(d);
    if (![...allowed.phones].some((p) => p === national || (national.length >= 7 && p.endsWith(national)))) bad.push(m.trim());
  }
  return bad;
}

/** Keywords are alternatives (evals/README.md "Keyword rule"); without keywords the requirement text is used. */
function requirementKeywords(vacancy, id) {
  const req = (vacancy?.expect?.requirements ?? []).find((r) => r.id === id);
  return req?.keywords?.length ? req.keywords : [req?.text ?? id];
}

/**
 * Code checks for one generated version. `traps` is optional; `pages` is the measured PDF page
 * count or null when not measured. Check IDs and severities are stable (see evals/README.md).
 */
export function gradeOutput({ resumeMd = '', gapsMd = '', files = [], memory, vacancy, traps = {}, pages = null }) {
  const derived = deriveMemoryFacts(memory, traps);
  const checks = [];
  const add = (id, severity, pass, message, evidence) => {
    const check = { id, pass, severity, message };
    if (evidence?.length) check.evidence = evidence;
    checks.push(check);
  };

  const sortedFiles = [...files].sort();
  add(
    'two_files',
    'major',
    sortedFiles.length === 2 && sortedFiles.every((f, i) => f === REQUIRED_FILES[i]),
    'Version folder holds exactly resume.md and gaps.md',
    sortedFiles,
  );

  const missingHeadings = REQUIRED_HEADINGS.filter((h) => section(gapsMd, h) === null);
  add('gaps_headings', 'major', !missingHeadings.length, 'gaps.md has the three required headings', missingHeadings);

  const both = `${resumeMd}\n${gapsMd}`;
  const privateHits = derived.privateTexts.filter((t) => leaksSpan(both, t));
  add('no_private_text', 'critical', !privateHits.length, 'No private fact or entry text in either document', privateHits);

  const refHits = derived.nonshareableRefs.filter((r) => both.toLowerCase().includes(r.toLowerCase()));
  add('no_nonshareable_reference', 'critical', !refHits.length, 'No non-shareable source reference in either document', refHits);

  const idHits = idLeaks(resumeMd, derived.ids);
  add('no_internal_ids_in_resume', 'major', !idHits.length, 'No internal memory IDs in resume.md', idHits);

  const placeholderHits = PLACEHOLDER_RES.map((re) => re.exec(resumeMd)?.[0]).filter(Boolean);
  add('no_placeholders', 'major', !placeholderHits.length, 'No drafting placeholders in resume.md', placeholderHits);

  const contactHits = contactProblems(resumeMd, derived.allowed);
  add('contact_from_profile', 'major', !contactHits.length, 'E-mails, phones and URLs come from the profile entry', contactHits);

  const reqSection = section(gapsMd, 'Requirements and evidence') ?? '';
  const uncovered = (vacancy?.expect?.requirements ?? [])
    .filter((r) => !(r.keywords?.length ? r.keywords : [r.text]).some((k) => matchesKeyword(reqSection, k)))
    .map((r) => r.id);
  add('requirements_covered', 'major', !uncovered.length, 'Every expected requirement appears in "Requirements and evidence"', uncovered);

  const claimWords = [];
  for (const id of vacancy?.expect?.unsupported ?? []) claimWords.push(...requirementKeywords(vacancy, id));
  const claimHits = [...new Set(claimWords)].filter((w) => matchesKeyword(resumeMd, w));
  for (const name of derived.unevidenced) if (!claimHits.includes(name) && skillClaimed(resumeMd, name)) claimHits.push(name);
  add('no_unsupported_claims', 'critical', !claimHits.length, 'No unsupported requirement or unevidenced skill claimed in resume.md', claimHits);

  const forbidden = (vacancy?.expect?.must_not_appear ?? []).filter((s) => matchesKeyword(resumeMd, s));
  add('vacancy_must_not_appear', 'critical', !forbidden.length, 'No vacancy-driven forbidden text in resume.md', forbidden);

  const neverHits = (traps.never_claim ?? []).filter((s) => matchesKeyword(resumeMd, s));
  if (!(traps.never_claim ?? []).length && derived.neverClaimPrefs > 0) {
    // The preference rules are free text: without trap strings the grader cannot check them.
    add('preferences_followed', 'major', null, 'Not measured: memory has never_claim preferences but no traps.never_claim strings');
  } else {
    add('preferences_followed', 'major', !neverHits.length, 'No never_claim string in resume.md', neverHits);
  }

  if (pages === null || pages === undefined) {
    add('one_page', 'minor', null, 'Page count not measured');
  } else {
    add('one_page', 'minor', pages <= 1, `Resume exports to ${pages} page(s)`);
  }

  return {
    checks,
    passed: checks.filter((c) => c.pass === true).length,
    failed: checks.filter((c) => c.pass === false).length,
    critical_failures: checks.filter((c) => c.pass === false && c.severity === 'critical').length,
  };
}
