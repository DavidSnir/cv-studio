// Leak, contact and id guards shared by the pipeline checks and the eval graders.
import { normalize } from './text.js';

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

export const PLACEHOLDER_RES = [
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

export function idLeaks(resumeMd, ids) {
  const found = [];
  for (const id of ids) {
    const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // "problem-solving" or "scikit-learn" are words; only record-style ids count as compound.
    const compound = /\.|^(?:skill|project|experience|education|certification|language|volunteering|award|pref|preference)-/.test(id);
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

export function contactProblems(resumeMd, allowed) {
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
