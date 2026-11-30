// Builds the isolated run folder for the baseline: a temp memory database, a trimmed copy of
// agent/ and an OpenCode config that points the memory MCP server at that database.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadFixtureMemory } from '../fixtures/index.js';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function isInside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

// realpath of the nearest existing ancestor, with the not-yet-existing tail appended.
async function realResolve(target) {
  let current = path.resolve(target);
  const tail = [];
  for (;;) {
    try { return path.join(await fs.realpath(current), ...tail.reverse()); } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

const blocked = (source) => {
  const name = path.basename(source);
  return name === 'node_modules' || name === '.env' || name.startsWith('.env.') || name.endsWith('.env');
};

export function deriveConfig(base, { memoryBin, dataDir }) {
  const config = structuredClone(base);
  const server = config?.mcp?.servers?.cv_studio;
  if (!server || !Array.isArray(server.command)) throw new Error('agent/opencode.json has no cv_studio MCP command.');
  server.command = [server.command[0], memoryBin, ...server.command.slice(2)];
  server.environment = { ...server.environment, CV_STUDIO_DATA: dataDir };
  return config;
}

/**
 * Creates `<runsRoot>/<name>/` with data/memory.sqlite3, agent/ and an empty agent/resumes/.
 * Only agent/AGENTS.md, agent/docs/ and agent/.opencode/ are copied from the repo.
 */
export async function createRunDir({ runsRoot, name, root = repoRoot }) {
  const runDir = path.resolve(runsRoot, name);
  const localRoot = path.join(root, 'evals', '.local');
  await fs.mkdir(localRoot, { recursive: true });
  if (!isInside(await fs.realpath(localRoot), await realResolve(runDir))) {
    throw new Error('Refusing to run: the run directory is not inside evals/.local.');
  }
  const dataDir = path.join(runDir, 'data');
  const agentDir = path.join(runDir, 'agent');
  if (!isInside(runDir, dataDir)) throw new Error('Refusing to run: the data directory is not inside the run directory.');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(path.join(agentDir, 'resumes'), { recursive: true });

  const source = path.join(root, 'agent');
  await fs.copyFile(path.join(source, 'AGENTS.md'), path.join(agentDir, 'AGENTS.md'));
  await fs.cp(path.join(source, 'docs'), path.join(agentDir, 'docs'), { recursive: true, filter: (s) => !blocked(s) });
  await fs.cp(path.join(source, '.opencode'), path.join(agentDir, '.opencode'), { recursive: true, filter: (s) => !blocked(s) });

  const base = JSON.parse(await fs.readFile(path.join(source, 'opencode.json'), 'utf8'));
  const config = deriveConfig(base, { memoryBin: path.join(root, 'packages', 'memory-mcp', 'bin.js'), dataDir });
  const configured = config.mcp.servers.cv_studio.environment.CV_STUDIO_DATA;
  if (!isInside(runDir, configured)) throw new Error('Refusing to run: CV_STUDIO_DATA is not inside the run directory.');
  await fs.writeFile(path.join(agentDir, 'opencode.json'), `${JSON.stringify(config, null, 2)}\n`);

  // The MCP server opens this file itself, so close it before any session starts.
  loadFixtureMemory({ path: path.join(dataDir, 'memory.sqlite3') }).close();
  return { runDir, dataDir, agentDir };
}
