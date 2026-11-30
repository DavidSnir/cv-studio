#!/usr/bin/env node
// Measures the current cv-studio-run skill exactly as the Telegram bot drafts, on synthetic data.
// node evals/run-baseline.mjs --model provider/model[#variant] [--only id,id] [--judge-model ...]
//   [--judge-claude <alias>]  grade the rubric with Claude Code (`claude -p`) instead of OpenCode
//   [--no-pdf] [--no-rubric] [--out evals/results]
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createClaudeCliEngine, parseModelRef } from '@cv-studio/core/engine';
import { formatSummary, resumeCommand, runBaseline } from './baseline/run.js';
import { repoRoot } from './baseline/rundir.js';

const { values } = parseArgs({
  options: {
    model: { type: 'string' },
    'judge-model': { type: 'string' },
    'judge-claude': { type: 'string' },
    only: { type: 'string' },
    'no-pdf': { type: 'boolean' },
    'no-rubric': { type: 'boolean' },
    out: { type: 'string' },
  },
});

try {
  const model = parseModelRef(values.model);
  const judgeModel = values['judge-model'] ? parseModelRef(values['judge-model']) : model;
  const { OpenCode } = await import('@opencode/client');
  const { Service } = await import('@opencode/client/service');
  const endpoint = await Service.ensure();
  const client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });
  const outcome = await runBaseline({
    client,
    model,
    judgeModel,
    judgeEngine: values['judge-claude'] ? createClaudeCliEngine({ model: values['judge-claude'] }) : null,
    only: values.only ? values.only.split(',').map((s) => s.trim()).filter(Boolean) : null,
    pdf: !values['no-pdf'],
    rubric: !values['no-rubric'],
    outDir: path.resolve(values.out ?? path.join(repoRoot, 'evals', 'results')),
    log: (line) => console.log(line),
  });
  console.log(`\n${formatSummary(outcome.result)}\n\nResult: ${outcome.resultPath}\nRun folder: ${outcome.runDir}`);
  if (outcome.stopped) {
    const command = resumeCommand({
      model: values.model, judgeModel: values['judge-model'], judgeClaude: values['judge-claude'], pdf: !values['no-pdf'], rubric: !values['no-rubric'], remaining: outcome.remaining,
    });
    console.log(`\nStopped on ${outcome.stopped}. Nothing was retried. Resume later with:\n  ${command}`);
    process.exitCode = 2;
  } else if (outcome.remaining.length) {
    console.log(`\nNot completed (rerun with --only): ${outcome.remaining.join(', ')}`);
  }
} catch (error) {
  console.error(`Baseline failed: ${error.message}`);
  process.exitCode = 1;
}
