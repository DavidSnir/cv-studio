// Runs the generation pipeline (requirements -> evidence -> draft) for ONE vacancy against the REAL memory,
// read-only and public snapshot only (private facts are excluded). Writes only under evals/.local/real/.
//   node evals/try-real.mjs <vacancy.json> --engine claude-cli --model sonnet
//   node evals/try-real.mjs <vacancy.json> --engine opencode --model provider/model[#variant]
// vacancy.json: { id, company, role, text }. Never touches agent/resumes or the memory database contents.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createClaudeCliEngine, createOpenCodeEngine, parseModelRef } from '@cv-studio/core/engine';
import {
  SYSTEM_PROMPTS, buildDraftInput, buildEvidenceInput, buildRequirementsInput, stepSchemas,
} from '@cv-studio/core/generate';
import { openMemory, resolveMemoryPath } from '@cv-studio/core/memory';
import { checkIds, groundingWarnings, publicIds } from './run-engine-check.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { engine: { type: 'string', default: 'claude-cli' }, model: { type: 'string' } },
});
const file = positionals[0];
if (!file) { console.error('Usage: node evals/try-real.mjs <vacancy.json> [--engine claude-cli|opencode] [--model ...]'); process.exit(1); }
const vacancy = JSON.parse(fs.readFileSync(file, 'utf8'));
const outDir = path.resolve(path.dirname(file));
const allowedRoot = path.resolve(import.meta.dirname, '.local', 'real') + path.sep;
if (!`${outDir}${path.sep}`.startsWith(allowedRoot)) throw new Error('Keep the vacancy file under evals/.local/real/<name>/; output goes next to it.');

let engine;
if (values.engine === 'claude-cli') {
  engine = createClaudeCliEngine({ model: values.model ?? null });
} else {
  const { OpenCode } = await import('@opencode/client');
  const { Service } = await import('@opencode/client/service');
  const endpoint = await Service.ensure();
  const client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });
  engine = createOpenCodeEngine({ client, model: parseModelRef(values.model), transport: 'session' });
}

const memory = openMemory({ path: resolveMemoryPath(), readOnly: true });
try {
  const ids = publicIds(memory);
  const data = {};
  const inputs = {
    requirements: () => buildRequirementsInput({ vacancy }),
    evidence: () => buildEvidenceInput({ memory, vacancy, requirements: data.requirements }),
    draft: () => buildDraftInput({ memory, vacancy, requirements: data.requirements, evidence: data.evidence }),
  };
  const problems = [];
  for (const name of ['requirements', 'evidence', 'draft']) {
    const t0 = Date.now();
    const r = await engine.complete({ system: SYSTEM_PROMPTS[name], prompt: inputs[name](), schema: stepSchemas[name], name });
    data[name] = r.data;
    const reqIds = new Set(data.requirements.requirements.map((x) => x.id));
    problems.push(...checkIds(name, r.data, ids, reqIds));
    fs.writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify(r.data, null, 2));
    console.log(`${name}: ok (${r.usage.attempts} attempt(s), ${Math.round((Date.now() - t0) / 1000)} s)`);
  }

  const lines = [`# ${vacancy.role} - ${vacancy.company}`, ''];
  for (const section of data.draft.sections) {
    lines.push(`## ${section.title}`, '');
    for (const item of section.items) {
      const head = [item.heading, item.subheading, item.dates].filter(Boolean).join(' | ');
      if (head) lines.push(`### ${head}`, '');
      for (const b of item.bullets) lines.push(`- ${b.text}  <!-- ${b.fact_ids.join(', ')} -->`);
      lines.push('');
    }
  }
  lines.push('## Skills', '', data.draft.skills.map((s) => s.name).join(', '), '');
  fs.writeFileSync(path.join(outDir, 'resume.md'), lines.join('\n'));

  const gaps = ['# Requirement match', '', '| Requirement | Priority | Match | Rationale |', '|---|---|---|---|'];
  const reqById = new Map(data.requirements.requirements.map((r) => [r.id, r]));
  for (const i of data.evidence.items) {
    const r = reqById.get(i.requirement_id);
    gaps.push(`| ${r?.text ?? i.requirement_id} | ${r?.priority ?? ''} | ${i.match} | ${String(i.rationale).replace(/\|/g, '/')} |`);
  }
  const warnings = groundingWarnings(data.draft, ids);
  const listed = warnings.map((w) => `- ${w}`).join(String.fromCharCode(10));
  gaps.push('', `Grounding warnings (terms/numbers in a bullet missing from its cited facts; review by hand): ${warnings.length ? String.fromCharCode(10) + listed : 'none'}`);
  gaps.push('', `ID checks: ${problems.length ? problems.join('; ') : 'all cited ids exist in the public memory'}`);
  fs.writeFileSync(path.join(outDir, 'gaps.md'), gaps.join('\n'));
  console.log(`\nWrote resume.md, gaps.md and step JSON to ${outDir}\nID problems: ${problems.length}, grounding warnings: ${warnings.length}`);
} finally {
  memory.close?.();
}
