#!/usr/bin/env node
// Baseline of the current cv-studio-run skill run by Claude Code instead of OpenCode, on synthetic data only.
//   node evals/run-baseline-claude.mjs [--model sonnet] [--only id,id] [--out evals/results]
// Claude gets the same draft prompt as the Telegram bot, the skill text, the read-only memory tools, and file
// access limited to the isolated run folder (writes only under resumes/). Compare only with Claude pipeline runs.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createClaudeCliEngine } from '@cv-studio/core/engine';
import { buildDraftPrompt } from '../telegram/src/agent.js';
import { formatSummary, grade, nextResultPath, summarize } from './baseline/run.js';
import { createRunDir, repoRoot } from './baseline/rundir.js';
import { listVacancies, loadFixtureMemory } from './fixtures/index.js';
import { pageCount } from './graders/index.js';

const { values } = parseArgs({
  options: { model: { type: 'string', default: 'sonnet' }, only: { type: 'string' }, out: { type: 'string' } },
});
const only = values.only?.split(',').map((s) => s.trim()).filter(Boolean);
const selected = listVacancies().filter((v) => !only || only.includes(v.id));
if (!selected.length) throw new Error('No vacancies selected.');

const started = new Date();
const { runDir, agentDir, dataDir } = await createRunDir({
  runsRoot: path.join(repoRoot, 'evals', '.local', 'runs'), name: `baseline-claude-${started.toISOString().replace(/[:.]/g, '-')}`,
});
const mcpConfig = path.join(runDir, 'mcp.json');
await fs.writeFile(mcpConfig, JSON.stringify({ mcpServers: { cv_studio: {
  command: 'node', args: [path.join(repoRoot, 'packages', 'memory-mcp', 'bin.js')],
  env: { CV_STUDIO_DATA: dataDir, CV_STUDIO_ACTOR: 'eval-claude' },
} } }));
const instructions = path.join(runDir, 'instructions.md');
await fs.writeFile(instructions, [
  await fs.readFile(path.join(agentDir, 'AGENTS.md'), 'utf8'),
  'The cv-studio-run skill is already loaded below. Memory tools are named mcp__cv_studio__memory_*.',
  await fs.readFile(path.join(agentDir, '.opencode', 'skills', 'cv-studio-run', 'SKILL.md'), 'utf8'),
].join('\n\n'));

const MEMORY_TOOLS = ['snapshot', 'get', 'search', 'evidence'].map((n) => `mcp__cv_studio__memory_${n}`);

function draft(prompt) {
  const args = [
    '-p', '--output-format', 'stream-json', '--verbose', '--model', values.model,
    '--setting-sources', '', '--strict-mcp-config', '--mcp-config', mcpConfig,
    '--append-system-prompt-file', instructions, '--disable-slash-commands', '--no-session-persistence',
    '--permission-mode', 'dontAsk', '--tools', 'Read,Write,Edit,Glob,Grep',
    '--allowedTools', 'Read(./**)', 'Glob', 'Grep', 'Edit(./resumes/**)', ...MEMORY_TOOLS,
  ];
  return new Promise((resolve) => {
    const child = spawn('claude', args, {
      cwd: agentDir, windowsHide: true, timeout: 20 * 60_000,
      env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
    });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { err = (err + d).slice(-2000); });
    child.on('error', (e) => resolve({ code: -1, out, err: e.message }));
    child.on('close', (code) => resolve({ code, out, err }));
    child.stdin.end(prompt);
  });
}

const grading = loadFixtureMemory();
const publicSnapshot = grading.snapshot({ includePrivate: false });
const judge = createClaudeCliEngine({ model: values.model });
const entries = [];
try {
  for (const vacancy of selected) {
    console.log(`running ${vacancy.id}`);
    const t0 = Date.now();
    const entry = { id: vacancy.id, status: 'failed', elapsed_ms: 0 };
    const target = `resumes/${vacancy.id}/v1`;
    const run = await draft(buildDraftPrompt({
      company: vacancy.company, role: vacancy.role, postingUrl: vacancy.posting_url,
      description: vacancy.text, requirements: '', targetDirectory: target,
    }));
    await fs.mkdir(path.join(runDir, 'outputs'), { recursive: true });
    await fs.writeFile(path.join(runDir, 'outputs', `${vacancy.id}.stream.jsonl`), run.out);
    const events = run.out.split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
    const result = events.find((e) => e.type === 'result');
    const usedMemory = events.some((e) => e.type === 'assistant'
      && e.message?.content?.some((c) => c.type === 'tool_use' && c.name === MEMORY_TOOLS[0]));
    if (run.code !== 0 || !result || result.is_error) {
      entry.error = String(result?.result ?? run.err).slice(0, 200);
      if (/limit|quota/i.test(entry.error)) entry.status = 'quota';
    } else if (!usedMemory) {
      entry.status = 'no_memory';
    } else {
      entry.status = 'ok';
      await grade({ entry, vacancy, agentDir, target, grading, publicSnapshot, judge, pdf: true, pageCountFn: pageCount, runDir });
    }
    entry.elapsed_ms = Date.now() - t0;
    entries.push(entry);
    console.log(`${vacancy.id}: ${entry.status} (${Math.round(entry.elapsed_ms / 1000)} s)`);
    if (entry.status === 'quota') break;
  }
} finally {
  grading.close();
}

const report = {
  kind: 'baseline', engine: 'claude-code', created: started.toISOString(), model: values.model,
  vacancies: entries, summary: summarize(entries, selected.length),
};
const file = await nextResultPath(path.resolve(values.out ?? path.join(repoRoot, 'evals', 'results')), started.toISOString().slice(0, 10));
await fs.writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
console.log(`\n${formatSummary(report)}\n\nResult: ${file}\nRun folder: ${runDir}`);
