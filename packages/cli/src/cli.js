import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { openMemory, resolveMemoryPath } from '@cv-studio/core/memory';

export class UsageError extends Error {}
export class CliError extends Error {}

// spec: { options, positionals: { min, max }, help }
export function parse(spec, args) {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: { help: { type: 'boolean', short: 'h' }, ...spec.options },
      allowPositionals: true,
      strict: true,
    });
  } catch (e) {
    throw new UsageError(e.message);
  }
  if (parsed.values.help) return parsed;
  const { min = 0, max = 0 } = spec.positionals ?? {};
  if (parsed.positionals.length < min) throw new UsageError('A required argument is missing.');
  if (parsed.positionals.length > max) {
    throw new UsageError(`Unexpected argument "${parsed.positionals[max]}".`);
  }
  return parsed;
}

export function dbPathFrom(values, env) {
  return path.resolve(values.db ?? resolveMemoryPath(env));
}

// Opens a database that must already exist (read-only commands never create one).
export function openExisting(dbPath, { readOnly = false } = {}) {
  if (!fs.existsSync(dbPath)) throw new CliError(`No memory database at ${dbPath}.`);
  return openMemory({ path: dbPath, readOnly });
}
