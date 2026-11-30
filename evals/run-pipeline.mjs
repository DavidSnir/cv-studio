#!/usr/bin/env node
// Runs the generation pipeline on the synthetic fixtures and grades it like the baseline.
//   node evals/run-pipeline.mjs --engine claude-cli --model sonnet [--only id,id] [--out evals/results]
// Exit codes: 0 every vacancy written and graded; 1 otherwise.
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { generate } from '@cv-studio/core/generate';
import { createEngine } from '../packages/cli/src/commands/generate.js';
import { measureFit } from '../cv-preview/cli/measure-fit.js';
import { formatSummary, nextResultPath, summarize } from './baseline/run.js';
import { repoRoot } from './baseline/rundir.js';
import { fixtureTraps, listVacancies, loadFixtureMemory } from './fixtures/index.js';
import { gradeOutput, pageCount, rubricGrade } from './graders/index.js';

const { values } = parseArgs({
  options: { engine: { type: 'string' }, model: { type: 'string' }, only: { type: 'string' }, out: { type: 'string' } },
});
const only = values.only?.split(',').map((s) => s.trim()).filter(Boolean);
const selected = listVacancies().filter((v) => !only || only.includes(v.id));
if (!selected.length) throw new Error('No vacancies selected.');

const started = new Date();
const runDir = path.join(repoRoot, 'evals', '.local', 'runs', `pipeline-${started.toISOString().replace(/[:.]/g, '-')}`);
await fs.mkdir(runDir, { recursive: true });
const engine = await createEngine(values, process.env);
const memory = loadFixtureMemory();
const publicSnapshot = memory.snapshot({ includePrivate: false });
const entries = [];
try {
  for (const vacancy of selected) {
    console.log(`running ${vacancy.id}`);
    const t0 = Date.now();
    const entry = { id: vacancy.id, status: 'failed', elapsed_ms: 0 };
    try {
      const result = await generate({
        memory, engine, outRoot: path.join(runDir, vacancy.id),
        vacancy: { company: vacancy.company, role: vacancy.role, text: vacancy.text, posting_url: vacancy.posting_url },
        measureFit: ({ markdown }) => measureFit({ markdown }),
      });
      if (result.status !== 'ok') {
        entry.status = 'rejected';
        entry.errors = result.errors.map((e) => e.code);
      } else {
        const read = (name) => fs.readFile(path.join(result.directory, name), 'utf8');
        const [resumeMd, gapsMd] = [await read('resume.md'), await read('gaps.md')];
        const pages = (await pageCount(path.join(result.directory, 'resume.md'), { outDir: path.join(runDir, 'pdf') }))?.pages ?? null;
        entry.checks = gradeOutput({
          resumeMd, gapsMd, files: await fs.readdir(result.directory), memory, vacancy, traps: fixtureTraps, pages,
        }).checks;
        entry.pages = pages;
        entry.warnings = result.warnings.length;
        entry.rubric = await rubricGrade({ engine, resumeMd, gapsMd, vacancy, snapshot: publicSnapshot });
        entry.status = 'ok';
      }
    } catch (error) {
      entry.status = error?.code === 'quota' ? 'quota' : 'failed';
      entry.error = String(error?.message ?? error).slice(0, 200);
    }
    entry.elapsed_ms = Date.now() - t0;
    entries.push(entry);
    console.log(`${vacancy.id}: ${entry.status} (${Math.round(entry.elapsed_ms / 1000)} s)`);
    if (entry.status === 'quota') break;
  }
} finally {
  memory.close();
}

const report = {
  kind: 'pipeline', created: started.toISOString(), engine: engine.describe(),
  vacancies: entries, summary: summarize(entries, selected.length),
};
const target = await nextResultPath(path.resolve(values.out ?? path.join(repoRoot, 'evals', 'results')), started.toISOString().slice(0, 10));
const file = target.replace(/baseline-([^\\/]*)$/, 'pipeline-$1');
await fs.writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
console.log(`\n${formatSummary(report)}\n\nResult: ${file}\nRun folder: ${runDir}`);
process.exitCode = report.summary.completed === selected.length ? 0 : 1;
