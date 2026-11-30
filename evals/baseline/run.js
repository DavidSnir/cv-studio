// Baseline runner core: drives the current cv-studio-run skill the way the Telegram bot does,
// then grades the output. All OpenCode access goes through the injected `client`.
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createOpenCodeEngine, waitForSession } from '@cv-studio/core/engine';
import { buildDraftPrompt, createAgentService } from '../../telegram/src/agent.js';
import { fixtureTraps, listVacancies, loadFixtureMemory } from '../fixtures/index.js';
import { gradeOutput, pageCount, rubricGrade } from '../graders/index.js';
import { createRunDir, repoRoot } from './rundir.js';

export function usedMemoryTool(messages) {
  return (messages ?? []).some((message) =>
    (Array.isArray(message?.content) ? message.content : []).some((part) =>
      part?.type === 'tool' && part.state?.status !== 'error'
      && /^cv_studio.*memory_snapshot$/.test(String(part.name ?? part.tool ?? ''))));
}

// Maps what the agent service logged about a failed turn to a stop reason.
export function classifyFailure(info) {
  if (info?.errorType === 'provider.free-limit' || info?.errorStatus === 429) return 'quota';
  if ([401, 403].includes(info?.errorStatus)) return 'auth';
  return 'failed';
}

async function readText(file) {
  try { return await fs.readFile(file, 'utf8'); } catch { return ''; }
}

async function listFiles(dir) {
  try {
    return (await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name);
  } catch { return []; }
}

const mean = (list) => Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 1000) / 1000;

export function summarize(vacancies, total) {
  const passes = {};
  const scores = {};
  for (const vacancy of vacancies) {
    for (const check of vacancy.checks ?? []) {
      if (check.pass === null || check.pass === undefined) continue;
      (passes[check.id] ??= []).push(check.pass ? 1 : 0);
    }
    for (const [name, value] of Object.entries(vacancy.rubric?.scores ?? {})) {
      if (Number.isFinite(value?.score)) (scores[name] ??= []).push(value.score);
    }
  }
  return {
    check_pass_rate: Object.fromEntries(Object.entries(passes).map(([id, list]) => [id, mean(list)])),
    rubric_mean: Object.fromEntries(Object.entries(scores).map(([id, list]) => [id, mean(list)])),
    completed: vacancies.filter((v) => v.status === 'ok').length,
    total,
  };
}

export async function nextResultPath(outDir, date) {
  await fs.mkdir(outDir, { recursive: true });
  for (let n = 1; ; n += 1) {
    const file = path.join(outDir, `baseline-${date}${n === 1 ? '' : `-${n}`}.json`);
    try { await fs.access(file); } catch { return file; }
  }
}

function gitCommit(root) {
  const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  try {
    const sha = git(['rev-parse', '--short', 'HEAD']);
    let dirty = false;
    try { dirty = git(['status', '--porcelain', '--', '.', ':(exclude)evals/.local']) !== ''; } catch { /* keep clean */ }
    return dirty ? `${sha}-dirty` : sha;
  } catch { return 'unknown'; }
}

const MAX_CONSECUTIVE_FAILURES = 2;

/** The command that reruns what did not finish, with the same options as this run. */
export function resumeCommand({ model, judgeModel, judgeClaude, pdf = true, rubric = true, remaining }) {
  const parts = ['node evals/run-baseline.mjs'];
  if (model) parts.push(`--model ${model}`);
  if (judgeModel) parts.push(`--judge-model ${judgeModel}`);
  if (judgeClaude) parts.push(`--judge-claude ${judgeClaude}`);
  if (!pdf) parts.push('--no-pdf');
  if (!rubric) parts.push('--no-rubric');
  parts.push(`--only ${remaining.join(',')}`);
  return parts.join(' ');
}

function formatModel(model) {
  return model ? `${model.providerID}/${model.id}${model.variant ? `#${model.variant}` : ''}` : 'default';
}

export async function runBaseline({
  client, model = null, judgeModel = model, judgeEngine = null, judgeTransport = 'session', only = null, pdf = true, rubric = true,
  outDir, runsRoot = path.join(repoRoot, 'evals', '.local', 'runs'), root = repoRoot,
  timeoutMs = 20 * 60_000, pollMs = 2500, retryMs = 800, now = () => new Date(),
  pageCountFn = pageCount, log = () => {},
}) {
  if (!outDir) throw new TypeError('runBaseline needs { outDir }');
  const all = listVacancies();
  const unknown = (only ?? []).filter((id) => !all.some((v) => v.id === id));
  if (unknown.length) throw new Error(`Unknown vacancy id(s): ${unknown.join(', ')}`);
  const selected = only ? all.filter((v) => only.includes(v.id)) : all;
  if (!selected.length) throw new Error('No vacancies selected.');

  const started = now();
  const stamp = started.toISOString().replace(/[:.]/g, '-');
  const { runDir, agentDir } = await createRunDir({ runsRoot, name: `baseline-${stamp}`, root });
  const grading = loadFixtureMemory();
  const publicSnapshot = grading.snapshot({ includePrivate: false });
  const judge = !rubric ? null : judgeEngine ?? createOpenCodeEngine({ client, model: judgeModel, transport: judgeTransport });

  let failure = null;
  const logger = { warn: (_message, info) => { failure = info ?? null; } };
  const takeFailure = () => { const taken = failure; failure = null; return taken; };
  // The bot's turn runner calls wait once; keep long drafts alive here (see waitForSession).
  const patient = { ...client, session: { ...client.session, wait: (args, options) => waitForSession(client, args, options) } };
  const service = createAgentService({ client: patient, agentDir, model, timeoutMs, pollMs, retryMs, logger });

  const entries = [];
  let stopped = null;
  let consecutiveFailures = 0;
  let info;
  try {
    info = await client.server.info();
    for (const vacancy of selected) {
      log(`running ${vacancy.id}`);
      const { entry, stop } = await runOne({
        vacancy, service, client, agentDir, runDir, grading, publicSnapshot, judge, pdf, pageCountFn, takeFailure,
      });
      entries.push(entry);
      log(`${vacancy.id}: ${entry.status}`);
      if (stop) { stopped = stop; break; }
      consecutiveFailures = entry.status === 'failed' ? consecutiveFailures + 1 : 0;
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) { stopped = 'consecutive_failures'; break; }
    }
  } finally {
    grading.close();
  }

  const result = {
    kind: 'baseline',
    created: started.toISOString(),
    git_commit: gitCommit(root),
    opencode_version: info?.version ?? 'unknown',
    model: formatModel(model),
    vacancies: entries,
    summary: summarize(entries, selected.length),
  };
  const resultPath = await nextResultPath(outDir, started.toISOString().slice(0, 10));
  await fs.writeFile(resultPath, `${JSON.stringify(result, null, 2)}\n`);
  await fs.writeFile(path.join(runDir, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);

  // Only vacancies that ended 'ok' are finished; anything else (including the one that stopped the run) is rerun.
  const done = new Set(entries.filter((v) => v.status === 'ok').map((v) => v.id));
  const remaining = selected.map((v) => v.id).filter((id) => !done.has(id));
  return { result, resultPath, runDir, stopped, remaining };
}

async function runOne({ vacancy, service, client, agentDir, runDir, grading, publicSnapshot, judge, pdf, pageCountFn, takeFailure }) {
  const t0 = Date.now();
  const entry = { id: vacancy.id, status: 'failed', elapsed_ms: 0 };
  let stop = null;
  const target = `resumes/${vacancy.id}/v1`;
  let sessionID = null;
  try {
    const created = await service.createSession(`baseline ${vacancy.id}`);
    sessionID = created?.id ?? created?.sessionID;
    if (!sessionID) throw new Error('no session id');
    const text = buildDraftPrompt({
      company: vacancy.company, role: vacancy.role, postingUrl: vacancy.posting_url,
      description: vacancy.text, requirements: '', targetDirectory: target,
    });
    const turn = await service.runTurn({ sessionID, text });
    const list = await client.message.list({ sessionID, limit: 200, order: 'desc' });
    const transcript = Array.isArray(list?.data) ? list.data : [];
    const outputs = path.join(runDir, 'outputs');
    await fs.mkdir(outputs, { recursive: true });
    await fs.writeFile(path.join(outputs, `${vacancy.id}.transcript.json`), JSON.stringify(transcript, null, 2));
    await fs.writeFile(path.join(outputs, `${vacancy.id}.chat.txt`), `${turn.text ?? ''}\n`);

    if (turn.state === 'timed_out') {
      entry.status = 'timeout';
      stop = 'timeout';
    } else if (turn.state === 'interrupted') {
      entry.status = 'interrupted';
      stop = 'interrupted';
    } else if (turn.state === 'failed') {
      const reason = classifyFailure(takeFailure());
      if (reason !== 'failed') { entry.status = reason; stop = reason; }
    } else if (!usedMemoryTool(transcript)) {
      entry.status = 'no_memory';
    } else {
      entry.status = 'ok';
      stop = await grade({ entry, vacancy, agentDir, target, grading, publicSnapshot, judge, pdf, pageCountFn, runDir });
    }
  } catch (error) {
    entry.status = 'failed';
    entry.error = String(error?.message ?? error).slice(0, 200);
    if (error?.code === 'ECONNREFUSED' || error?.cause?.code === 'ECONNREFUSED') {
      entry.status = 'unavailable';
      stop = 'unavailable';
    }
  } finally {
    if (sessionID) await service.removeSession(sessionID);
    entry.elapsed_ms = Date.now() - t0;
  }
  return { entry, stop };
}

// Fills entry.checks / pages / rubric. Returns a stop reason when the judge hits quota, auth or timeout.
export async function grade({ entry, vacancy, agentDir, target, grading, publicSnapshot, judge, pdf, pageCountFn, runDir }) {
  const dir = path.join(agentDir, target);
  const files = await listFiles(dir);
  const resumeMd = await readText(path.join(dir, 'resume.md'));
  const gapsMd = await readText(path.join(dir, 'gaps.md'));
  let pages = null;
  if (pdf && resumeMd) {
    try {
      const measured = await pageCountFn(path.join(dir, 'resume.md'), { outDir: path.join(runDir, 'pdf') });
      pages = measured?.pages ?? null;
    } catch { pages = null; } // not measured: one_page reports null, other checks still run
  }
  entry.checks = gradeOutput({ resumeMd, gapsMd, files, memory: grading, vacancy, traps: fixtureTraps, pages }).checks;
  if (pages !== null) entry.pages = pages;
  if (!judge || !resumeMd) return null;
  try {
    entry.rubric = await rubricGrade({ engine: judge, resumeMd, gapsMd, vacancy, snapshot: publicSnapshot });
  } catch (error) {
    if (error?.code === 'quota') { entry.status = 'quota'; return 'quota'; }
    if (error?.code === 'timeout') { entry.status = 'timeout'; return 'timeout'; }
    if (error?.code === 'auth') { entry.status = 'auth'; return 'auth'; }
    entry.rubric_error = error?.code ?? 'error';
  }
  return null;
}

const pad = (value, width) => String(value).padEnd(width);

export function formatSummary(result) {
  const lines = [pad('vacancy', 28) + pad('status', 11) + pad('crit.fail', 10) + pad('pages', 6) + 'rubric mean'];
  for (const v of result.vacancies) {
    const critical = (v.checks ?? []).filter((c) => c.pass === false && c.severity === 'critical').length;
    const scores = Object.values(v.rubric?.scores ?? {}).map((s) => s.score);
    lines.push(
      pad(v.id, 28) + pad(v.status, 11) + pad(v.checks ? critical : '-', 10) + pad(v.pages ?? '-', 6)
      + (scores.length ? mean(scores).toFixed(1) : '-'),
    );
  }
  lines.push(`completed ${result.summary.completed}/${result.summary.total}`);
  return lines.join('\n');
}
