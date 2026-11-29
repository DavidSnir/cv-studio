// Runs the pipeline steps (requirements -> evidence -> draft) on the opencode engine against the
// synthetic fixture memory and records, per step, schema validity, attempts, timing and id sanity.
// Not grading. Synthetic data only. Usage:
//   node evals/run-engine-check.mjs --model provider/model[#variant] [--transport generate|session]
//        [--engine opencode|claude-cli]   (claude-cli: --model is a Claude alias or id, e.g. sonnet)
//        [--only id,id] [--out evals/results]
// Result file: evals/results/engine-check-<date>[-n].json. Exit code: 0 all vacancies ok; 1 any vacancy
// failed, timed out or errored (or bad arguments); 2 stopped early (quota, auth, aborted, unavailable).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createClaudeCliEngine, createOpenCodeEngine, parseModelRef } from '@cv-studio/core/engine';
import {
  SYSTEM_PROMPTS, buildDraftInput, buildEvidenceInput, buildRequirementsInput, stepSchemas,
} from '@cv-studio/core/generate';
import { listVacancies, loadFixtureMemory } from './fixtures/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const STOP_CODES = new Set(['quota', 'auth', 'aborted', 'unavailable']);

export function publicIds(memory) {
  const list = memory.list({ includePrivate: false });
  return {
    facts: new Set(list.facts.map((f) => f.id)),
    entries: new Set(list.entries.map((e) => e.id)),
    factEntry: new Map(list.facts.map((f) => [f.id, f.entry_id])),
    entryText: new Map(list.entries.map((e) => [e.id, Object.values(e).join(' ')])),
    skills: new Set((list.skills ?? []).map((k) => k.id)),
    factText: new Map(list.facts.map((f) => [f.id, `${f.text ?? ''} ${f.metric?.text ?? f.metric ?? ''}`])),
    // entries linked to each other (either direction) may share facts: a bullet under an experience
    // entry can cite the linked project's facts.
    linked: (list.links ?? []).reduce((m, l) => {
      (m.get(l.from_id) ?? m.set(l.from_id, new Set()).get(l.from_id)).add(l.to_id);
      (m.get(l.to_id) ?? m.set(l.to_id, new Set()).get(l.to_id)).add(l.from_id);
      return m;
    }, new Map()),
  };
}

// Numbers (with %), capitalised words and tech-style terms (node.js, C++, CI/CD-like caps).
const TERM = /\d[\d.,]*%?|[A-Z][A-Za-z0-9+#]*(?:\.[A-Za-z0-9]+)*/g;

function hasTerm(source, term) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`);
  return new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'i').test(source);
}

/** Soft check: numbers and tech-style terms in a bullet should appear in the facts it cites. */
export function groundingWarnings(data, ids) {
  const warn = [];
  for (const section of data.sections ?? []) {
    for (const item of section.items) {
      for (const b of item.bullets) {
        // entry titles and dates (its own, the item's, and each cited fact's parent) are sources too
        const entries = [item.entry_id, ...b.fact_ids, ...b.fact_ids.map((id) => ids.factEntry?.get(id))];
        const source = [
          ...b.fact_ids.map((id) => ids.factText?.get(id) ?? ''), ...entries.map((id) => ids.entryText?.get(id) ?? ''),
        ].join(' ');
        const missing = [...new Set((b.text.replace(/^S+s*/, '').match(TERM)) ?? [])].filter((t) => !hasTerm(source, t.replace(/[.,]+$/, '')));
        if (missing.length) warn.push(`"${b.text.slice(0, 60)}...": not in cited facts: ${missing.join(', ')}`);
      }
    }
  }
  return warn;
}

// Code-level sanity, not grading: every cited id must exist in the public memory.
export function checkIds(step, data, ids, requirementIds) {
  const bad = [];
  const fact = (id, where) => { if (!ids.facts.has(id)) bad.push(`${where}: unknown fact ${id}`); };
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
    const record = (id, where) => {
      if (!ids.facts.has(id) && !ids.entries.has(id) && !ids.skills?.has(id)) bad.push(`${where}: unknown id ${id}`);
    };
    for (const section of data.sections) {
      for (const item of section.items) {
        if (item.entry_id && !ids.entries.has(item.entry_id)) bad.push(`draft: unknown entry ${item.entry_id}`);
        const allowed = item.entry_id ? new Set([item.entry_id, ...(ids.linked?.get(item.entry_id) ?? [])]) : null;
        for (const b of item.bullets) {
          for (const id of b.fact_ids) {
            record(id, 'draft bullet');
            if (allowed && ids.factEntry.has(id) && !allowed.has(ids.factEntry.get(id))) {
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

async function runVacancy({ engine, memory, vacancy, ids, signal }) {
  const started = Date.now();
  const steps = {};
  const out = { id: vacancy.id, status: 'ok', elapsed_ms: 0, steps };
  const data = {};
  const plan = [
    ['requirements', () => buildRequirementsInput({ vacancy })],
    ['evidence', () => buildEvidenceInput({ memory, vacancy, requirements: data.requirements })],
    ['draft', () => buildDraftInput({ memory, vacancy, requirements: data.requirements, evidence: data.evidence })],
  ];
  for (const [name, input] of plan) {
    const t0 = Date.now();
    try {
      const result = await engine.complete({
        system: SYSTEM_PROMPTS[name], prompt: input(), schema: stepSchemas[name], name, signal,
      });
      data[name] = result.data;
      const requirementIds = new Set((data.requirements?.requirements ?? []).map((r) => r.id));
      const invalid = checkIds(name, result.data, ids, requirementIds);
      steps[name] = {
        valid: true, attempts: result.usage.attempts, elapsed_ms: Date.now() - t0,
        ids_ok: invalid.length === 0, ...(invalid.length ? { invalid_ids: invalid } : {}),
      };
    } catch (error) {
      const code = typeof error?.code === 'string' ? error.code : 'unknown';
      steps[name] = { valid: false, attempts: error?.details?.attempts ?? 0, elapsed_ms: Date.now() - t0, code };
      out.status = code === 'quota' ? 'quota' : code === 'timeout' ? 'timeout' : 'failed';
      out.code = code;
      break;
    }
  }
  out.elapsed_ms = Date.now() - started;
  return out;
}

function summarize(results, total) {
  const rate = {};
  const idsOk = {};
  for (const name of Object.keys(stepSchemas)) {
    const ran = results.map((r) => r.steps[name]).filter(Boolean);
    if (!ran.length) continue;
    rate[name] = ran.filter((s) => s.valid).length / ran.length;
    idsOk[name] = ran.filter((s) => s.valid && s.ids_ok).length / ran.length;
  }
  return { step_valid_rate: rate, step_ids_ok_rate: idsOk, completed: results.filter((r) => r.status === 'ok').length, total };
}

/** Runs the check; returns { file, report, stopped }. `engine` is a core/engine engine. */
export async function runEngineCheck({
  engine, vacancies = listVacancies(), only = null, outDir, now = new Date(), signal, log = () => {},
  opencodeVersion = null,
}) {
  const selected = vacancies.filter((v) => !only || only.includes(v.id));
  const unknown = (only ?? []).filter((id) => !vacancies.some((v) => v.id === id));
  if (unknown.length) throw new Error(`Unknown vacancy id: ${unknown.join(', ')}.`);
  if (!selected.length) throw new Error('No vacancies selected.');
  const memory = loadFixtureMemory();
  try {
    const ids = publicIds(memory);
    const results = [];
    let stopped = null;
    for (const vacancy of selected) {
      const result = await runVacancy({ engine, memory, vacancy, ids, signal });
      results.push(result);
      log(`${vacancy.id}: ${result.status}`);
      if (STOP_CODES.has(result.code)) {
        stopped = { code: result.code, at: vacancy.id, remaining: selected.slice(results.length).map((v) => v.id) };
        break;
      }
    }
    let commit = null;
    try {
      commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: here, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch { /* not a git checkout */ }
    const meta = engine.describe();
    const report = {
      kind: 'engine-check',
      created: now.toISOString(),
      git_commit: commit,
      opencode_version: opencodeVersion,
      model: meta.model,
      transport: meta.transport,
      vacancies: results,
      summary: summarize(results, selected.length),
      ...(stopped ? { stopped } : {}),
    };
    fs.mkdirSync(outDir, { recursive: true });
    const day = now.toISOString().slice(0, 10);
    let file = path.join(outDir, `engine-check-${day}.json`);
    for (let n = 2; fs.existsSync(file); n += 1) file = path.join(outDir, `engine-check-${day}-${n}.json`);
    fs.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
    return { file, report, stopped };
  } finally {
    memory.close?.();
  }
}

export function formatSummary({ file, report, stopped }) {
  const lines = [`Engine check: ${report.summary.completed}/${report.summary.total} vacancies completed (model ${report.model ?? 'default'}, ${report.transport}).`];
  for (const v of report.vacancies) {
    const s = Object.entries(v.steps).map(([k, x]) => `${k}:${x.valid ? `ok(${x.attempts})` : x.code}${x.ids_ok === false ? '!ids' : ''}`).join(' ');
    lines.push(`  ${v.id.padEnd(28)} ${v.status.padEnd(8)} ${String(v.elapsed_ms).padStart(7)} ms  ${s}`);
  }
  lines.push(`Result: ${file}`);
  if (stopped) {
    lines.push(`Stopped on ${stopped.code} at ${stopped.at}; partial results written. Nothing was retried.`);
    lines.push(`Resume later with: --only ${[stopped.at, ...stopped.remaining].join(',')}`);
  }
  return lines.join('\n');
}

/** 2 when stopped early, 1 when any vacancy is not ok, else 0. */
export function exitCode({ report, stopped }) {
  if (stopped) return 2;
  return report.vacancies.every((v) => v.status === 'ok') ? 0 : 1;
}

async function defaultClient() {
  const { OpenCode } = await import('@opencode/client');
  const { Service } = await import('@opencode/client/service');
  const endpoint = await Service.ensure();
  return OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });
}

export async function main(argv = process.argv.slice(2), { makeClient, stdout = process.stdout } = {}) {
  const { values } = parseArgs({
    args: argv,
    options: {
      model: { type: 'string' }, engine: { type: 'string', default: 'opencode' }, transport: { type: 'string', default: 'session' },
      only: { type: 'string' }, out: { type: 'string', default: path.join(here, 'results') },
    },
  });
  if (!['generate', 'session'].includes(values.transport)) throw new Error('--transport must be generate or session.');
  if (!['opencode', 'claude-cli'].includes(values.engine)) throw new Error('--engine must be opencode or claude-cli.');
  let opencodeVersion = null;
  let engine;
  if (values.engine === 'claude-cli') {
    engine = createClaudeCliEngine({ model: values.model ?? null, maxRepairs: 2 });
  } else {
    const client = await (makeClient ?? defaultClient)();
    try { opencodeVersion = (await client.server.info())?.version ?? null; } catch { /* version stays null */ }
    engine = createOpenCodeEngine({
      client, model: parseModelRef(values.model), transport: values.transport, maxRepairs: 2,
    });
  }
  const outcome = await runEngineCheck({
    engine, only: values.only ? values.only.split(',').map((s) => s.trim()).filter(Boolean) : null,
    outDir: path.resolve(values.out), opencodeVersion, log: (m) => stdout.write(`${m}\n`),
  });
  stdout.write(`${formatSummary(outcome)}\n`);
  return outcome;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((o) => { process.exitCode = exitCode(o); }).catch((e) => { console.error(e.message); process.exitCode = 1; });
}
