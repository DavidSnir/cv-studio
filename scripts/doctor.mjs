// `make doctor`: what the studio needs on this computer. Prints no settings values and no career data.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const python = process.platform === 'win32' ? 'job-hub/.venv/Scripts/python.exe' : 'job-hub/.venv/bin/python';
let problems = 0;

function report(level, name, hint = '') {
  if (level === 'FAIL') problems += 1;
  console.log(`${level.padEnd(5)} ${name}${level === 'ok' || !hint ? '' : ` - ${hint}`}`);
}
const need = (path, name, hint) => report(existsSync(join(root, path)) ? 'ok' : 'FAIL', name, hint);
const optional = (found, name, hint) => report(found ? 'ok' : 'warn', name, hint);

function onPath(command) {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [command], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const [major, minor] = process.versions.node.split('.').map(Number);
report(major > 22 || (major === 22 && minor >= 14) ? 'ok' : 'FAIL', `Node.js ${process.versions.node}`, 'install 22.14 or newer');
need('node_modules/zod', 'root packages', 'npm install');
need('cv-preview/node_modules/vite', 'CV Preview packages', 'npm install in cv-preview/');
need('telegram/node_modules/grammy', 'Telegram packages', 'npm install in telegram/');
need(python, 'Job Hub environment', 'uv sync in job-hub/');
optional(existsSync(join(root, 'job-hub', '.env')), 'Serper key file (job-hub/.env)', 'needed for new job searches only');

try {
  const { loadConfig } = await import('../telegram/src/config.js');
  loadConfig();
  report('ok', 'Telegram settings');
} catch (error) {
  report('FAIL', 'Telegram settings', error.problems?.join(' ') ?? 'could not be checked');
}

try {
  const { resolveMemoryPath } = await import('../packages/core/memory/index.js');
  const { resolveStudioPath } = await import('../packages/core/apps/index.js');
  optional(existsSync(resolveMemoryPath()), 'career memory', 'cvs memory import');
  optional(existsSync(resolveStudioPath()), 'application database', 'cvs apps import --commit');
} catch {
  report('FAIL', 'core packages', 'npm install');
}

try {
  const { chromium } = await import('../cv-preview/node_modules/playwright/index.mjs');
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' });
  await browser.close();
  report('ok', 'browser for PDF export and applications');
} catch {
  report('warn', 'browser for PDF export and applications', 'Microsoft Edge could not be started');
}

optional(onPath('opencode'), 'OpenCode (default drafting engine)', 'drafting from Telegram needs it');
optional(onPath('claude'), 'Claude Code (cvs generate --engine claude-cli)', 'optional');

try {
  const response = await fetch(`http://127.0.0.1:${Number(process.env.CV_STUDIO_PORT) || 5173}/__cv-preview/health`, { signal: AbortSignal.timeout(2000) });
  const health = await response.json();
  report(health.ok ? 'ok' : 'warn', 'running studio', 'unexpected health reply');
} catch {
  report('warn', 'running studio', 'not answering; start it with make on');
}

console.log(problems ? `\n${problems} problem(s) to fix.` : '\nNo blocking problems.');
process.exitCode = problems ? 1 : 0;
