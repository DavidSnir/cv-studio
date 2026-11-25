// Test helpers. Synthetic data only; every test works in its own temp folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../src/main.js';

export const FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'inventory',
);

export function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cvs-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Runs the CLI in-process with CV_STUDIO_DATA pointing at `dataDir`.
export async function cvs(dataDir, ...args) {
  let out = '';
  let err = '';
  const code = await run(args, {
    out: (s) => (out += s),
    err: (s) => (err += s),
    env: { CV_STUDIO_DATA: dataDir },
  });
  return { code, out, err };
}

export const dbIn = (dataDir) => path.join(dataDir, 'memory.sqlite3');

export function copyFixture(t) {
  const dir = path.join(tempDir(t), 'inventory');
  fs.cpSync(FIXTURE, dir, { recursive: true });
  return dir;
}

export const snapshotOf = async (dataDir, ...flags) => {
  const r = await cvs(dataDir, 'memory', 'snapshot', ...flags);
  if (r.code !== 0) throw new Error(`snapshot failed: ${r.err}`);
  return r.out;
};
