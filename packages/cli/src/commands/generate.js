import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createClaudeCliEngine, createOpenCodeEngine, parseModelRef } from '@cv-studio/core/engine';
import { resolveStudioPath, studioExists, withStudio } from '@cv-studio/core/apps';
import { generate } from '@cv-studio/core/generate';
import { CliError, UsageError, dbPathFrom, openExisting } from '../cli.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

const help = `Usage: cvs generate <vacancy file> [options]

Writes <out>/<company-role>/v<N>/resume.md and gaps.md for one job, from public memory only.
The vacancy file is JSON ({ company, role, text, posting_url, changes }) or plain text with --company and --role.
Use - to read it from stdin, so no copy of the posting is saved.

  --company <name>    Company (overrides the file)
  --role <name>       Role (overrides the file)
  --url <url>         Posting URL
  --engine <name>     opencode (default) or claude-cli (sends public facts to Claude)
  --model <ref>       opencode: provider/model[#variant] (default OPENCODE_MODEL); claude-cli: alias such as sonnet
  --out <dir>         Output root (default: <repo>/agent/resumes)
  --previous <dir>    Revise this version folder; writes the next version beside it
  --changes <text>    Requested changes for a revision
  --no-fit            Skip the one-page measurement (needs CV Preview's browser)
  --db <path>         Memory database
  --json              Print the result as JSON

Exit codes: 0 written, 1 rejected or failed, 2 usage.
`;

function frontMatter(directory) {
  const values = {};
  try {
    const text = fs.readFileSync(path.join(directory, 'gaps.md'), 'utf8').replace(/\r\n/g, '\n');
    for (const line of /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1].split('\n') ?? []) {
      const at = line.indexOf(': ');
      try { values[line.slice(0, at)] = JSON.parse(line.slice(at + 2)); } catch { /* not a JSON value */ }
    }
  } catch { /* the pipeline reports a missing previous version */ }
  return values;
}

export function readVacancy(file, values = {}) {
  let raw = '';
  if (file) {
    try { raw = fs.readFileSync(file === '-' ? 0 : file, 'utf8'); } catch { throw new CliError(`Cannot read the vacancy file ${file}.`); }
  }
  let data = { text: raw };
  if (raw.trimStart().startsWith('{')) {
    try { data = JSON.parse(raw); } catch { throw new CliError('The vacancy file is not valid JSON.'); }
  }
  // A revision keeps the application's identity from the previous gap report unless overridden.
  const old = values.previous ? frontMatter(values.previous) : {};
  const vacancy = {
    company: values.company ?? data.company ?? old.company ?? 'unknown company',
    role: values.role ?? data.role ?? old.role ?? 'unspecified role',
    text: data.text ?? '',
    posting_url: values.url ?? data.posting_url ?? data.url ?? old.posting_url ?? undefined,
    job_identity: data.job_identity ?? old.job_identity ?? undefined,
    changes: data.changes,
  };
  if (!vacancy.text.trim() && !values.previous) throw new CliError('The vacancy has no text.');
  return vacancy;
}

export async function createEngine(values, env) {
  const name = values.engine ?? 'opencode';
  if (name === 'claude-cli') return createClaudeCliEngine({ model: values.model ?? null });
  if (name !== 'opencode') throw new UsageError('--engine must be opencode or claude-cli.');
  const model = parseModelRef(values.model ?? env.OPENCODE_MODEL);
  const { OpenCode } = await import('@opencode/client');
  const { Service } = await import('@opencode/client/service');
  let endpoint;
  try { endpoint = await Service.ensure(); } catch {
    throw new CliError('OpenCode is not reachable. Start it with "opencode serve --service", or use --engine claude-cli.');
  }
  const client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });
  return createOpenCodeEngine({ client, model });
}

// Only versions in the studio's own resume folder are tracked; scratch output stays out.
function record(result, vacancy, outRoot, engineName, io) {
  const studioPath = resolveStudioPath(io.env);
  if (outRoot !== path.join(REPO_ROOT, 'agent', 'resumes') || !studioExists(studioPath)) return;
  const folder = path.resolve(result.directory);
  const version = Number(/^v(\d+)$/.exec(path.basename(folder))?.[1]);
  try {
    withStudio(studioPath, (studio) => studio.transaction(() => {
      const id = studio.ensureApplication({
        job_identity: null, slug: path.basename(path.dirname(folder)), company: vacancy.company, role: vacancy.role,
      });
      studio.addVersion(id, {
        version, resume_path: path.join(folder, 'resume.md'), gaps_path: path.join(folder, 'gaps.md'), engine: engineName,
      });
    }));
  } catch (error) {
    io.err(`The resume was written but not recorded in the application database: ${error.message}\n`);
  }
}

async function loadMeasureFit() {
  const module = await import(pathToFileURL(path.join(REPO_ROOT, 'cv-preview', 'cli', 'measure-fit.js')).href);
  return ({ markdown }) => module.measureFit({ markdown });
}

export const generateCommand = {
  spec: {
    options: {
      company: { type: 'string' }, role: { type: 'string' }, url: { type: 'string' }, engine: { type: 'string' },
      model: { type: 'string' }, out: { type: 'string' }, previous: { type: 'string' }, changes: { type: 'string' },
      'no-fit': { type: 'boolean' }, db: { type: 'string' }, json: { type: 'boolean' },
    },
    positionals: { max: 1 },
    help,
  },
  async run({ values, positionals }, io) {
    if (!positionals[0] && !values.previous) throw new UsageError('Give a vacancy file (or --previous for a revision).');
    const vacancy = readVacancy(positionals[0], values);
    const outRoot = path.resolve(values.out ?? path.join(REPO_ROOT, 'agent', 'resumes'));
    let measureFit = null;
    if (!values['no-fit']) {
      try { measureFit = io.measureFit ?? await loadMeasureFit(); } catch {
        io.err('Page length was not checked: CV Preview is not installed.\n');
      }
    }
    const engine = io.engine ?? await createEngine(values, io.env);
    const memory = openExisting(dbPathFrom(values, io.env), { readOnly: true });
    let result;
    try {
      result = await generate({
        memory, vacancy, engine, outRoot, measureFit, previous: values.previous ? path.resolve(values.previous) : null,
        changes: values.changes ?? vacancy.changes ?? '', log: (m) => { if (!values.json) io.err(`${m}\n`); },
      });
    } catch (error) {
      if (!error?.code) throw error;
      result = { status: 'failed', code: error.code, errors: [{ code: error.code, message: error.message }] };
    } finally {
      memory.close();
    }
    if (result.status === 'ok') record(result, vacancy, outRoot, values.engine ?? 'opencode', io);
    if (values.json) io.out(`${JSON.stringify(result)}\n`);
    else if (result.status === 'ok') {
      io.out(`Written: ${result.directory}\n`);
      for (const w of result.warnings) io.out(`Check: ${w.message}\n`);
    } else {
      for (const e of result.errors) io.err(`${e.message}\n`);
      io.err('Nothing was written.\n');
    }
    return result.status === 'ok' ? 0 : 1;
  },
};
