// When OpenCode reports a usage limit, a draft or revision is handed to a regular Claude Code agent
// in a visible herdr tab (`herdr-app do tab.new`, working directory agent/). Its first message is the very
// same prompt text OpenCode got, and it works with the same tools (agent/.mcp.json) and skill
// (agent/.claude/skills/cv-studio-run, a copy of the OpenCode one). The bot verifies the two files as usual.
import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

async function exists(path) {
  try { await access(path); return true; } catch { return false; }
}

export function createClaudeFallback({
  agentDir, hc = process.env.HC_BIN || 'hc', herdrApp = process.env.HERDR_APP_BIN || 'herdr-app',
  exec = (file, args, options) => run(file, args, options),
  timeoutMs = 20 * 60_000, pollMs = 3000, settleMs = 4000, now = () => Date.now(),
  permissionMode = 'acceptEdits', logger = console,
}) {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const call = (file, args, timeout = 15_000) => exec(file, args, { windowsHide: true, timeout });

  async function close({ terminal, tab }) {
    try { await call(hc, ['kill', terminal], 10_000); } catch {}
    try { await call(herdrApp, ['do', 'tab.close', '--id', tab, '--confirmed', 'true'], 10_000); } catch {}
    try { await call(hc, ['rm', terminal], 10_000); } catch {}
  }

  return async function runTurn({ text, request, onStatus = () => {}, signal }) {
    const startedAt = now();
    const name = `cv-claude-${startedAt.toString(36)}`;
    const target = join(agentDir, request.targetDirectory);
    const files = [join(target, 'resume.md'), join(target, 'gaps.md')];
    let worker = null;
    try {
      onStatus({ label: 'Switching to Claude', elapsedMs: 0 });
      // One call opens the tab, starts Claude in agent/ and types the prompt once it is ready.
      const started = await call(herdrApp, [
        'do', 'tab.new', '--name', name, '--folder', agentDir,
        '--argv', JSON.stringify(['claude', '--permission-mode', permissionMode]), '--task', text,
      ], 30_000);
      worker = JSON.parse(String(started?.stdout || '{}'));
      if (!worker.terminal || !worker.tab) throw new Error('herdr-app returned no terminal.');

      for (;;) {
        if (signal?.aborted) { await close(worker); return { state: 'interrupted', startedAt }; }
        if (now() - startedAt > timeoutMs) { await close(worker); return { state: 'timed_out', startedAt }; }
        await sleep(pollMs);
        onStatus({ label: 'Claude is writing the resume', elapsedMs: now() - startedAt });
        if ((await Promise.all(files.map(exists))).every(Boolean)) {
          await sleep(settleMs); // let the second file finish being written
          await close(worker);
          return { state: 'completed', startedAt, text: null, messageId: null };
        }
      }
    } catch (error) {
      logger.warn?.('Claude fallback failed.', String(error?.stderr || error?.message || error).slice(0, 300));
      if (worker?.terminal) await close(worker);
      return { state: 'failed', startedAt, error: 'Could not open Claude in herdr. Nothing was retried automatically.' };
    }
  };
}

/** Wraps an agent service: a draft or revision that fails on a usage limit is handed to `fallback`. */
export function withClaudeFallback({ agent, fallback, logger = console }) {
  return {
    ...agent,
    async runTurn(input) {
      const result = await agent.runTurn(input);
      if (!input.request || result.state !== 'failed' || result.code !== 'quota') return result;
      logger.warn?.('OpenCode usage limit reached; handing the draft to Claude.');
      return fallback(input);
    },
  };
}
