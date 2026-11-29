import { PLACEHOLDER_RES, contactProblems, deriveMemoryFacts, idLeaks } from '@cv-studio/core/generate';
import { leaksSpan, matchesKeyword, normalize, section } from './text.js';

export { deriveMemoryFacts };

export { pageCount } from './pdf.js';
export { rubricGrade, RubricSchema } from './rubric.js';

const REQUIRED_FILES = ['gaps.md', 'resume.md'];
const REQUIRED_HEADINGS = ['Application context', 'Requirements and evidence', 'Gaps'];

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
