import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createClaudeFallback, withClaudeFallback } from '../src/claude-fallback.js';

const request = { targetDirectory: 'resumes/acme-junior-dev/v1' };
const text = 'Draft a job-specific resume.\nSecond line.';

test('fallback opens one herdr tab with claude and the same prompt, then closes it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-'));
  const agentDir = join(root, 'agent');
  const calls = [];
  const run = createClaudeFallback({
    agentDir, pollMs: 5, settleMs: 5,
    exec: async (file, args) => {
      calls.push([file, ...args]);
      if (args[1] === 'tab.new') {
        const dir = join(agentDir, request.targetDirectory);
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, 'resume.md'), '# r');
        await writeFile(join(dir, 'gaps.md'), '# g');
        return { stdout: '{"space":"s1","tab":"tb1","terminal":"t9"}' };
      }
      return { stdout: '' };
    },
  });
  const result = await run({ text, request });
  assert.equal(result.state, 'completed');
  const open = calls.find((c) => c[2] === 'tab.new');
  assert.equal(open[0], 'herdr-app');
  assert.equal(open[open.indexOf('--task') + 1], text, 'the same prompt is the first message');
  assert.equal(open[open.indexOf('--folder') + 1], agentDir);
  assert.deepEqual(JSON.parse(open[open.indexOf('--argv') + 1]), ['claude', '--permission-mode', 'acceptEdits']);
  assert.ok(!open.includes('--focus'), 'the tab is shown, not hidden');
  assert.ok(calls.some((c) => c[1] === 'kill' && c[2] === 't9'));
  assert.ok(calls.some((c) => c[2] === 'tab.close' && c.includes('tb1')));
});

test('fallback times out and closes the tab', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fb-'));
  const calls = [];
  const run = createClaudeFallback({
    agentDir: join(root, 'agent'), pollMs: 5, timeoutMs: 20,
    exec: async (file, args) => { calls.push(args.join(' ')); return { stdout: '{"tab":"tb1","terminal":"t9"}' }; },
  });
  assert.equal((await run({ text, request })).state, 'timed_out');
  assert.ok(calls.some((c) => c.startsWith('kill')) && calls.some((c) => c.includes('tab.close')));
});

test('only a quota failure of a draft request is handed to the fallback', async () => {
  const seen = [];
  const fallback = async () => { seen.push('claude'); return { state: 'completed' }; };
  const agentWith = (result) => ({ runTurn: async () => result });
  const quota = { state: 'failed', code: 'quota' };
  assert.equal((await withClaudeFallback({ agent: agentWith(quota), fallback }).runTurn({ request })).state, 'completed');
  assert.equal((await withClaudeFallback({ agent: agentWith(quota), fallback }).runTurn({})).state, 'failed'); // chat turn
  assert.equal((await withClaudeFallback({ agent: agentWith({ state: 'failed' }), fallback }).runTurn({ request })).state, 'failed');
  assert.deepEqual(seen, ['claude']);
});

test('the Claude copy of the cv-studio-run skill is the OpenCode one with paths made relative to agent/', async () => {
  const agent = new URL('../../agent/', import.meta.url);
  const [a, b] = await Promise.all(['.opencode', '.claude'].map((dir) => readFile(new URL(`${dir}/skills/cv-studio-run/SKILL.md`, agent), 'utf8')));
  // Claude Code resolves skill paths from the working directory and asks before reading outside it.
  const expected = a
    .replace("Paths below are relative to this skill's directory. The application root is `../../..`.", 'Paths below are relative to the current working directory, which is the application root (`agent/`).')
    .replaceAll('../../../', '');
  assert.equal(b, expected);
});
