// The generation pipeline (CONTRACT.md): code controls the flow, the model does the three judgment steps.
import fs from 'node:fs/promises';
import path from 'node:path';
import { checkDocuments, checkDraft, checkIds, publicIds } from './check.js';
import { deriveMemoryFacts } from './guard.js';
import { SYSTEM_PROMPTS, buildDraftInput, buildEvidenceInput, buildRequirementsInput, fence } from './prompts.js';
import { renderGaps, renderResume } from './render.js';
import { stepSchemas } from './schemas.js';
import { leaksSpan } from './text.js';

const MAX_REPAIRS = 2;
const MAX_TRIMS = 2;

function slugPart(value, fallback) {
  const slug = String(value ?? '').toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || fallback;
}

export function applicationSlug({ company, role }) {
  return `${slugPart(company, 'unknown-company')}-${slugPart(role, 'unspecified-role')}`.slice(0, 100).replace(/-+$/, '');
}

async function exists(target) {
  try { await fs.access(target); return true; } catch { return false; }
}

/** Creates the next unused version folder; existing versions are never touched. */
async function createVersionDir(outRoot, vacancy, previous, target) {
  if (target) {
    // The caller chose the version folder (Telegram); it must be new.
    const directory = path.resolve(target);
    const version = Number(/^v(\d+)$/.exec(path.basename(directory))?.[1]);
    if (!version) throw new Error('The target folder must be named v<number>.');
    await fs.mkdir(path.dirname(directory), { recursive: true });
    await fs.mkdir(directory);
    return { directory, version };
  }
  let appDir;
  if (previous) {
    appDir = path.dirname(path.resolve(previous));
    if (path.dirname(appDir) !== path.resolve(outRoot)) throw new Error('The previous version is not inside the output folder.');
  } else {
    const slug = applicationSlug(vacancy);
    appDir = path.resolve(outRoot, slug);
    for (let n = 2; await exists(appDir); n += 1) appDir = path.resolve(outRoot, `${slug}-${n}`);
  }
  await fs.mkdir(appDir, { recursive: true });
  const used = (await fs.readdir(appDir)).flatMap((name) => /^v(\d+)$/.exec(name)?.[1] ?? []).map(Number);
  for (let version = Math.max(0, ...used) + 1; ; version += 1) {
    const directory = path.join(appDir, `v${version}`);
    try {
      await fs.mkdir(directory);
      return { directory, version };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}

// Facts may have become private since that version was written: such lines never reach the model.
async function readPrevious(previous, memory) {
  if (!previous) return null;
  const { privateTexts, nonshareableRefs } = deriveMemoryFacts(memory);
  const clean = (text) => text.split('\n')
    .filter((line) => !privateTexts.some((t) => leaksSpan(line, t)) && !nonshareableRefs.some((r) => line.includes(r)))
    .join('\n');
  return {
    resumeMd: clean(await fs.readFile(path.join(previous, 'resume.md'), 'utf8')),
    gapsMd: clean(await fs.readFile(path.join(previous, 'gaps.md'), 'utf8')),
  };
}

// Last resort for one page, by removal only. Items are ordered by relevance, so cut from the end: first a
// spare bullet, then a whole trailing item of a section that has others. Returns null when nothing is left.
export function dropLast(draft) {
  const sections = structuredClone(draft.sections);
  const items = sections.flatMap((section) => section.items.map((item) => ({ section, item }))).reverse();
  const spare = items.find(({ item }) => item.bullets.length > 1);
  if (spare) {
    spare.item.bullets.pop();
  } else {
    const extra = items.find(({ section }) => section.items.length > 1);
    if (!extra) return null;
    extra.section.items.splice(extra.section.items.indexOf(extra.item), 1);
  }
  return { ...draft, sections };
}

const feedback = (problems) => fence('problems', problems.map((p) => `- ${p.message}`).join('\n'));

// A revision shows the model the earlier resume and the requested changes. Neither is a source of facts.
function revisionBlocks(old, changes) {
  if (!old && !changes) return [];
  return [
    'This is a revision. Apply the requested changes where the memory supports them; never take a fact from the previous resume or the request.',
    ...(old ? [fence('previous_resume', old.resumeMd)] : []),
    ...(changes ? [fence('requested_changes', changes)] : []),
  ];
}

export async function generate({
  memory, vacancy, engine, outRoot, directory: target = null, measureFit = null, previous = null, changes = '', engineName = null,
  now = () => new Date(), signal, log = () => {},
}) {
  // Checked before anything is read or sent, so a wrong path costs no model call.
  if (previous && !target && path.dirname(path.dirname(path.resolve(previous))) !== path.resolve(outRoot)) {
    throw new Error('The previous version is not inside the output folder.');
  }
  const old = await readPrevious(previous, memory);
  // A revision may arrive without the posting; the previous gap report still lists its requirements.
  const text = vacancy.text?.trim() || old?.gapsMd || '';
  if (!text) throw new Error('The vacancy has no text.');
  const posting = { ...vacancy, text };

  const ask = async (name, input) => {
    log(`step ${name}`);
    return (await engine.complete({ system: SYSTEM_PROMPTS[name], prompt: input, schema: stepSchemas[name], name, signal })).data;
  };

  const requirements = await ask('requirements', buildRequirementsInput({ vacancy: posting }));
  const ids = publicIds(memory);
  const requirementIds = new Set(requirements.requirements.map((r) => r.id));

  const evidenceInput = buildEvidenceInput({ memory, vacancy: posting, requirements });
  let evidence = await ask('evidence', evidenceInput);
  for (let round = 0; ; round += 1) {
    const bad = checkIds('evidence', evidence, ids, requirementIds);
    if (!bad.length) break;
    const errors = bad.map((message) => ({ code: 'unknown_id', message }));
    if (round === MAX_REPAIRS) return { status: 'rejected', errors };
    evidence = await ask('evidence', [evidenceInput, fence('previous_answer', JSON.stringify(evidence)), feedback(errors)].join('\n\n'));
  }

  const draftInput = [buildDraftInput({ memory, vacancy: posting, requirements, evidence }), ...revisionBlocks(old, changes)].join('\n\n');
  const created = now().toISOString().slice(0, 10);
  const label = engineName ?? engine.describe?.().model ?? engine.describe?.().engine ?? 'unknown';
  const context = [posting.company, posting.role, posting.text, ...requirements.requirements.map((r) => r.text)].join('\n');
  // Everything a draft must pass, including the documents it renders to.
  const assess = (draft) => {
    const { errors, warnings } = checkDraft({ draft, evidence, requirements, memory });
    const resumeMd = renderResume({ draft, memory });
    const gaps = (version) => renderGaps({ vacancy: posting, requirements, evidence, draft, version, engine: label, created, warnings });
    return { draft, resumeMd, gaps, warnings, errors: [...errors, ...checkDocuments({ resumeMd, gapsMd: gaps(1), memory, context })] };
  };

  let current = assess(await ask('draft', draftInput));
  for (let round = 0; current.errors.length; round += 1) {
    if (round === MAX_REPAIRS) return { status: 'rejected', errors: current.errors };
    log(`repairing ${current.errors.length} problem(s)`);
    current = assess(await ask('draft', [draftInput, fence('previous_answer', JSON.stringify(current.draft)), feedback(current.errors)].join('\n\n')));
  }

  let fit = null;
  const warnings = [];
  // A missing browser must not throw away a finished draft.
  const measure = async (markdown) => {
    try {
      return await measureFit({ markdown });
    } catch {
      warnings.push({ code: 'not_measured', message: 'page length could not be checked' });
      return null;
    }
  };
  if (measureFit) {
    fit = await measure(current.resumeMd);
    for (let round = 0; fit && !fit.fits && round < MAX_TRIMS; round += 1) {
      log(`trimming about ${fit.overflowLines} line(s)`);
      const sizes = (fit.sections ?? []).map((s) => `${s.title}: ~${s.lines} lines`).join('; ');
      const trim = `The resume is longer than one page. Remove at least ${fit.overflowLines + 3} lines: drop the least relevant bullets or items first, never add claims. Section sizes: ${sizes}.`;
      const next = assess(await ask('draft', [draftInput, fence('previous_answer', JSON.stringify(current.draft)), trim].join('\n\n')));
      if (next.errors.length) continue; // keep the last draft that passed
      current = next;
      fit = await measure(current.resumeMd);
    }
    for (let cut = 0; fit && !fit.fits && cut < 12; cut += 1) {
      const shorter = dropLast(current.draft);
      if (!shorter) break;
      const next = assess(shorter);
      if (next.errors.length) break;
      current = next;
      fit = await measure(current.resumeMd);
    }
    if (fit && !fit.fits) warnings.push({ code: 'overflow', message: `about ${fit.overflowLines} line(s) over one page` });
  }

  if (signal?.aborted) throw Object.assign(new Error('Generation was aborted.'), { code: 'aborted' });
  const { directory, version } = await createVersionDir(outRoot, posting, previous, target);
  await fs.writeFile(path.join(directory, 'resume.md'), current.resumeMd, { flag: 'wx' });
  await fs.writeFile(path.join(directory, 'gaps.md'), current.gaps(version), { flag: 'wx' });
  return { status: 'ok', directory, version, warnings: [...current.warnings, ...warnings], pages_fit: fit ? fit.fits : null };
}
