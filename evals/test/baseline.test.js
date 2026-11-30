import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runBaseline, classifyFailure, usedMemoryTool, formatSummary, resumeCommand } from '../baseline/run.js';
import { createRunDir, isInside, repoRoot } from '../baseline/rundir.js';

// Synthetic data only. The fake client "writes" resume.md and gaps.md like the agent would.
const rubricJson = JSON.stringify({
  scores: Object.fromEntries(['tailoring', 'evidence_use', 'clarity', 'concision', 'gaps_quality']
    .map((name) => [name, { score: 4, reason: 'Fine.' }])),
  notes: 'ok',
});

function fakeClient({ behaviour = () => 'ok', writeFiles = true, generate = null } = {}) {
  const sessions = new Map();
  const calls = { created: [], removed: [], generate: 0, prompts: [] };
  let next = 0;
  const client = {
    calls,
    server: { info: async () => ({ version: '9.9.9', pid: 1 }) },
    session: {
      create: async (input) => {
        const id = `s${next += 1}`;
        sessions.set(id, { input, messages: [] });
        calls.created.push(input);
        return { id };
      },
      switchModel: async () => {},
      prompt: async ({ sessionID, text }) => {
        const session = sessions.get(sessionID);
        calls.prompts.push(text);
        const id = /resumes\/([a-z0-9-]+)\/v1/.exec(text)[1];
        const mode = behaviour(id);
        const now = Date.now() + 1;
        const idle = (outcome, error) => [{ type: 'idle', id: 'i', outcome, time: { created: now }, ...(error ? { error } : {}) }];
        if (mode === 'quota') { session.messages = idle('failed', { type: 'provider.free-limit' }); return; }
        if (mode === 'auth') { session.messages = idle('failed', { status: 401 }); return; }
        if (mode === 'failed') { session.messages = idle('failed', { type: 'other' }); return; }
        if (mode === 'interrupted') { session.messages = idle('interrupted'); return; }
        const content = [{ type: 'text', text: `Done ${id}` }];
        if (mode !== 'no_memory') content.unshift({ type: 'tool', name: 'cv_studio_memory_snapshot', state: { status: 'completed' } });
        session.messages = [{ type: 'assistant', id: 'a', time: { created: now }, content }];
        if (writeFiles) {
          const dir = path.join(session.input.location.directory, 'resumes', id, 'v1');
          await fs.mkdir(dir, { recursive: true });
          await fs.writeFile(path.join(dir, 'resume.md'), `# Noa Sela\n\nSynthetic resume for ${id}.\n`);
          await fs.writeFile(path.join(dir, 'gaps.md'), '## Application context\nx\n\n## Requirements and evidence\nx\n\n## Gaps\nx\n');
        }
      },
      wait: async () => {},
      interrupt: async () => {},
      remove: async ({ sessionID }) => { calls.removed.push(sessionID); sessions.delete(sessionID); },
    },
    message: { list: async ({ sessionID }) => ({ data: sessions.get(sessionID)?.messages ?? [] }) },
    generate: { text: async () => { calls.generate += 1; if (generate) generate(calls.generate); return { text: rubricJson }; } },
  };
  return client;
}

async function setup(t) {
  // Run dirs must sit inside <repo>/evals/.local (git-ignored); results go to a temp dir.
  const local = path.join(repoRoot, 'evals', '.local');
  await fs.mkdir(local, { recursive: true });
  const base = await fs.mkdtemp(path.join(local, 'test-'));
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'baseline-out-'));
  t.after(() => Promise.all([fs.rm(base, { recursive: true, force: true }), fs.rm(out, { recursive: true, force: true })]));
  return { base, outDir: path.join(out, 'results'), runsRoot: path.join(base, 'runs') };
}

const options = { judgeTransport: 'generate', pdf: false, retryMs: 0, pollMs: 60_000, log: () => {} };

test('run dir holds only the copied agent files, absolute MCP command and an inside data dir', async (t) => {
  const { runsRoot } = await setup(t);
  const { runDir, dataDir, agentDir } = await createRunDir({ runsRoot, name: 'r1' });
  assert.ok(isInside(runDir, dataDir));
  await fs.access(path.join(dataDir, 'memory.sqlite3'));
  assert.deepEqual((await fs.readdir(agentDir)).sort(), ['.opencode', 'AGENTS.md', 'docs', 'opencode.json', 'resumes']);
  assert.deepEqual(await fs.readdir(path.join(agentDir, 'resumes')), []);
  await fs.access(path.join(agentDir, '.opencode', 'skills', 'cv-studio-run', 'SKILL.md'));
  const config = JSON.parse(await fs.readFile(path.join(agentDir, 'opencode.json'), 'utf8'));
  const server = config.mcp.servers.cv_studio;
  assert.ok(path.isAbsolute(server.command[1]));
  assert.match(server.command[1].replaceAll('\\', '/'), /packages\/memory-mcp\/bin\.js$/);
  assert.equal(server.environment.CV_STUDIO_DATA, dataDir);
  assert.equal(server.environment.CV_STUDIO_ACTOR, 'opencode');
});

test('a full run grades every vacancy and writes a result file in the README format', async (t) => {
  const { outDir, runsRoot } = await setup(t);
  const client = fakeClient();
  const out = await runBaseline({ client, model: { providerID: 'p', id: 'm' }, outDir, runsRoot, ...options });
  assert.equal(out.stopped, null);
  assert.equal(path.dirname(out.resultPath), outDir);
  assert.match(path.basename(out.resultPath), /^baseline-\d{4}-\d{2}-\d{2}\.json$/);
  const file = JSON.parse(await fs.readFile(out.resultPath, 'utf8'));
  assert.equal(file.kind, 'baseline');
  assert.equal(file.opencode_version, '9.9.9');
  assert.equal(file.model, 'p/m');
  assert.ok(file.git_commit);
  assert.equal(file.vacancies.length, 6);
  assert.equal(file.summary.total, 6);
  assert.equal(file.summary.completed, 6);
  for (const v of file.vacancies) {
    assert.equal(v.status, 'ok');
    assert.ok(v.checks.length >= 10);
    assert.equal(v.checks.find((c) => c.id === 'two_files').pass, true);
    assert.equal(v.rubric.scores.tailoring.score, 4);
    assert.equal(v.pages, undefined);
  }
  assert.equal(file.summary.check_pass_rate.two_files, 1);
  assert.equal(file.summary.rubric_mean.clarity, 4);
  // Sessions use the run's agent dir and the bot's permissions, and are removed afterwards.
  assert.equal(client.calls.created.length, 6);
  assert.ok(isInside(out.runDir, client.calls.created[0].location.directory));
  assert.equal(client.calls.created[0].permissions[0].effect, 'deny');
  assert.equal(client.calls.removed.length, 6);
  assert.match(client.calls.prompts[0], /<vacancy>/);
  await fs.access(path.join(out.runDir, 'outputs', 'data-analyst-junior.chat.txt'));
  assert.ok(formatSummary(file).includes('completed 6/6'));
});

test('a second run on the same day gets a numbered result file', async (t) => {
  const { outDir, runsRoot } = await setup(t);
  const run = () => runBaseline({ client: fakeClient(), only: ['qa-tester-junior'], rubric: false, outDir, runsRoot, ...options });
  const first = await run();
  const second = await run();
  assert.notEqual(first.resultPath, second.resultPath);
  assert.match(path.basename(second.resultPath), /-2\.json$/);
});

test('--only runs just the named vacancies and rejects unknown ids', async (t) => {
  const { outDir, runsRoot } = await setup(t);
  const client = fakeClient();
  const out = await runBaseline({ client, only: ['devops-junior', 'qa-tester-junior'], rubric: false, outDir, runsRoot, ...options });
  assert.deepEqual(out.result.vacancies.map((v) => v.id), ['devops-junior', 'qa-tester-junior']);
  assert.equal(out.result.summary.total, 2);
  assert.equal(client.calls.generate, 0);
  assert.equal(out.result.vacancies[0].rubric, undefined);
  await assert.rejects(runBaseline({ client, only: ['nope'], outDir, runsRoot, ...options }), /Unknown vacancy/);
});

test('a run without cv_studio tool calls is marked no_memory and not graded', async (t) => {
  const { outDir, runsRoot } = await setup(t);
  const client = fakeClient({ behaviour: (id) => (id === 'devops-junior' ? 'no_memory' : 'ok') });
  const out = await runBaseline({ client, only: ['devops-junior', 'qa-tester-junior'], outDir, runsRoot, ...options });
  const [devops, qa] = out.result.vacancies;
  assert.equal(devops.status, 'no_memory');
  assert.equal(devops.checks, undefined);
  assert.equal(devops.rubric, undefined);
  assert.equal(qa.status, 'ok');
  assert.equal(out.result.summary.completed, 1);
  assert.deepEqual(out.remaining, ['devops-junior']);
});

test('quota stops the run, keeps finished work, writes the file and lists what remains', async (t) => {
  const { outDir, runsRoot } = await setup(t);
  const client = fakeClient({ behaviour: (id) => (id === 'devops-junior' ? 'quota' : 'ok') });
  const out = await runBaseline({
    client, only: ['data-analyst-junior', 'devops-junior', 'qa-tester-junior'], rubric: false, outDir, runsRoot, ...options,
  });
  assert.equal(out.stopped, 'quota');
  const file = JSON.parse(await fs.readFile(out.resultPath, 'utf8'));
  assert.deepEqual(file.vacancies.map((v) => [v.id, v.status]), [['data-analyst-junior', 'ok'], ['devops-junior', 'quota']]);
  assert.equal(file.summary.completed, 1);
  assert.equal(file.summary.total, 3);
  assert.deepEqual(out.remaining, ['devops-junior', 'qa-tester-junior']);
  assert.equal(client.calls.created.length, 2);
  assert.equal(client.calls.removed.length, 2);
});

test('createRunDir refuses a runs root outside evals/.local', async () => {
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'baseline-outside-'));
  try {
    await assert.rejects(createRunDir({ runsRoot: path.join(outside, 'runs'), name: 'r' }), /not inside evals\/\.local/);
    await assert.rejects(fs.access(path.join(outside, 'runs')));
  } finally { await fs.rm(outside, { recursive: true, force: true }); }
});

test('auth failure stops the run with status auth and re-lists the vacancy', async (t) => {
  const { outDir, runsRoot } = await setup(t);
  const client = fakeClient({ behaviour: (id) => (id === 'devops-junior' ? 'auth' : 'ok') });
  const out = await runBaseline({ client, only: ['data-analyst-junior', 'devops-junior', 'qa-tester-junior'], rubric: false, outDir, runsRoot, ...options });
  assert.equal(out.stopped, 'auth');
  assert.deepEqual(out.result.vacancies.map((v) => v.status), ['ok', 'auth']);
  assert.deepEqual(out.remaining, ['devops-junior', 'qa-tester-junior']);
});

test('interrupted turn stops the run with status interrupted', async (t) => {
  const { outDir, runsRoot } = await setup(t);
  const client = fakeClient({ behaviour: () => 'interrupted' });
  const out = await runBaseline({ client, only: ['devops-junior', 'qa-tester-junior'], rubric: false, outDir, runsRoot, ...options });
  assert.equal(out.stopped, 'interrupted');
  assert.deepEqual(out.result.vacancies.map((v) => v.status), ['interrupted']);
  assert.deepEqual(out.remaining, ['devops-junior', 'qa-tester-junior']);
});

test('two consecutive unclassified failures stop the run; one failure does not', async (t) => {
  const { outDir, runsRoot } = await setup(t);
  const ids = ['data-analyst-junior', 'devops-junior', 'qa-tester-junior'];
  const dead = await runBaseline({ client: fakeClient({ behaviour: () => 'failed' }), only: ids, rubric: false, outDir, runsRoot, ...options });
  assert.equal(dead.stopped, 'consecutive_failures');
  assert.deepEqual(dead.result.vacancies.map((v) => v.status), ['failed', 'failed']);
  assert.deepEqual(dead.remaining, ids);
  const flaky = await runBaseline({ client: fakeClient({ behaviour: (id) => (id === 'devops-junior' ? 'failed' : 'ok') }), only: ids, rubric: false, outDir, runsRoot, ...options });
  assert.equal(flaky.stopped, null);
  assert.deepEqual(flaky.result.vacancies.map((v) => v.status), ['ok', 'failed', 'ok']);
  assert.deepEqual(flaky.remaining, ['devops-junior']);
});

test('ECONNREFUSED on the error cause stops the run as unavailable', async (t) => {
  const { outDir, runsRoot } = await setup(t);
  const client = fakeClient();
  client.session.create = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); };
  const out = await runBaseline({ client, only: ['devops-junior', 'qa-tester-junior'], rubric: false, outDir, runsRoot, ...options });
  assert.equal(out.stopped, 'unavailable');
  assert.deepEqual(out.result.vacancies.map((v) => v.status), ['unavailable']);
});

test('judge quota stops the run, keeps the checks and re-lists the vacancy', async (t) => {
  const { outDir, runsRoot } = await setup(t);
  const client = fakeClient({ generate: (n) => { if (n === 2) throw Object.assign(new Error('limit'), { status: 429 }); } });
  const out = await runBaseline({ client, only: ['data-analyst-junior', 'devops-junior', 'qa-tester-junior'], outDir, runsRoot, ...options });
  assert.equal(out.stopped, 'quota');
  const [first, second] = out.result.vacancies;
  assert.equal(first.status, 'ok');
  assert.equal(second.status, 'quota');
  assert.ok(second.checks.length >= 10);
  assert.equal(second.rubric, undefined);
  assert.deepEqual(out.remaining, ['devops-junior', 'qa-tester-junior']);
});

test('judge auth failure stops the run with status auth', async (t) => {
  const { outDir, runsRoot } = await setup(t);
  const client = fakeClient({ generate: () => { throw Object.assign(new Error('denied'), { status: 401 }); } });
  const out = await runBaseline({ client, only: ['devops-junior', 'qa-tester-junior'], outDir, runsRoot, ...options });
  assert.equal(out.stopped, 'auth');
  assert.deepEqual(out.result.vacancies.map((v) => v.status), ['auth']);
  assert.deepEqual(out.remaining, ['devops-junior', 'qa-tester-junior']);
});

test('other rubric errors are recorded as rubric_error and the run goes on', async (t) => {
  const { outDir, runsRoot } = await setup(t);
  const client = fakeClient({ generate: () => { throw Object.assign(new Error('boom'), { status: 500 }); } });
  const out = await runBaseline({ client, only: ['devops-junior'], outDir, runsRoot, ...options });
  const [v] = out.result.vacancies;
  assert.equal(out.stopped, null);
  assert.equal(v.status, 'ok');
  assert.equal(v.rubric, undefined);
  assert.equal(v.rubric_error, 'model_error');
});

test('a throwing page counter keeps the code checks; one_page is not measured', async (t) => {
  const { outDir, runsRoot } = await setup(t);
  const out = await runBaseline({
    client: fakeClient(), only: ['qa-tester-junior'], rubric: false, outDir, runsRoot, ...options,
    pdf: true, pageCountFn: async () => { throw new Error('no pdf engine'); },
  });
  const [v] = out.result.vacancies;
  assert.equal(v.status, 'ok');
  assert.equal(v.pages, undefined);
  assert.equal(v.checks.find((c) => c.id === 'two_files').pass, true);
  assert.equal(v.checks.find((c) => c.id === 'one_page').pass, null);
});

test('resume hint repeats model, judge model and the no-pdf / no-rubric flags', () => {
  const hint = resumeCommand({ model: 'p/m#high', judgeModel: 'p/j', pdf: false, rubric: false, remaining: ['a', 'b'] });
  assert.equal(hint, 'node evals/run-baseline.mjs --model p/m#high --judge-model p/j --no-pdf --no-rubric --only a,b');
  assert.equal(resumeCommand({ model: 'p/m', remaining: ['a'] }), 'node evals/run-baseline.mjs --model p/m --only a');
});

test('timeout stops the run', async (t) => {
  const { outDir, runsRoot } = await setup(t);
  const client = fakeClient();
  client.session.wait = () => new Promise(() => {});
  const out = await runBaseline({
    client, only: ['data-analyst-junior', 'devops-junior'], rubric: false, outDir, runsRoot, ...options, timeoutMs: 30,
  });
  assert.equal(out.stopped, 'timeout');
  assert.deepEqual(out.result.vacancies.map((v) => v.status), ['timeout']);
  assert.deepEqual(out.remaining, ['data-analyst-junior', 'devops-junior']);
});

test('page counts come from the injected counter unless --no-pdf', async (t) => {
  const { outDir, runsRoot } = await setup(t);
  const seen = [];
  const pageCountFn = async (file) => { seen.push(file); return { pages: 2 }; };
  const out = await runBaseline({
    client: fakeClient(), only: ['qa-tester-junior'], rubric: false, outDir, runsRoot, ...options, pdf: true, pageCountFn,
  });
  const [v] = out.result.vacancies;
  assert.equal(v.pages, 2);
  assert.equal(v.checks.find((c) => c.id === 'one_page').pass, false);
  assert.equal(seen.length, 1);
  assert.ok(isInside(out.runDir, seen[0]));
});

test('helpers: tool detection and failure classification', () => {
  const snapshot = (state) => [{ content: [{ type: 'tool', name: 'cv_studio_memory_snapshot', state }] }];
  assert.equal(usedMemoryTool(snapshot({ status: 'completed' })), true);
  assert.equal(usedMemoryTool(snapshot({ status: 'error' })), false);
  assert.equal(usedMemoryTool([{ content: [{ type: 'tool', name: 'cv_studio_memory_get' }] }]), false);
  assert.equal(usedMemoryTool([{ content: [{ type: 'tool', name: 'read' }, { type: 'text', text: 'cv_studio' }] }]), false);
  assert.equal(classifyFailure({ errorType: 'provider.free-limit' }), 'quota');
  assert.equal(classifyFailure({ errorStatus: 429 }), 'quota');
  assert.equal(classifyFailure({ errorStatus: 401 }), 'auth');
  assert.equal(classifyFailure(null), 'failed');
});
