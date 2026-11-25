import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const cli = path.join(repoRoot, 'cv-preview', 'bin', 'cv-to-pdf.js');

/**
 * Count pages in raw PDF bytes: the larger of the page objects (`/Type /Page`, not `/Type /Pages`)
 * and the `/Count` of the page-tree dictionaries (`/Type /Pages`). Plain page dictionaries (Chromium
 * output) are counted directly; the `/Count` covers a tree whose pages are not individually visible.
 * Pages hidden in compressed object streams (`/ObjStm`) are not detected by either.
 */
export function countPdfPages(buffer) {
  const text = buffer.toString('latin1');
  const objects = (text.match(/\/Type\s*\/Page(?![A-Za-z])/g) ?? []).length;
  let counted = 0;
  for (const dict of text.match(/<<[^<>]*\/Type\s*\/Pages(?![A-Za-z])[^<>]*>>/g) ?? []) {
    const m = /\/Count\s+(\d+)/.exec(dict);
    if (m) counted = Math.max(counted, Number(m[1]));
  }
  return Math.max(objects, counted);
}

/**
 * Export a resume Markdown file with the CV Preview CLI and count its pages.
 * Writes one uniquely named PDF under `outDir` (removed afterwards), so parallel calls can share an
 * `outDir`. Returns `{ pages }`, or `{ pages: null, error }` when the export fails
 * (no browser, missing CV Preview dependencies, bad input).
 */
export async function pageCount(resumeMdPath, { outDir } = {}) {
  if (!outDir) throw new TypeError('pageCount needs { outDir }');
  const input = path.resolve(resumeMdPath);
  const outDirAbs = path.resolve(outDir);
  const output = path.join(outDirAbs, `${randomUUID()}.pdf`);
  try {
    await mkdir(outDirAbs, { recursive: true });
    await run(
      process.execPath,
      [cli, input, '--output', output, '--overwrite', '--json'],
      { cwd: repoRoot, timeout: 120_000, windowsHide: true },
    );
    const pages = countPdfPages(await readFile(output));
    if (pages < 1) return { pages: null, error: 'No pages found in the exported PDF' };
    return { pages };
  } catch (error) {
    const stderr = String(error.stderr ?? '').trim();
    let message = stderr;
    try {
      message = JSON.parse(stderr).error ?? stderr;
    } catch {
      /* plain text */
    }
    return { pages: null, error: (message || error.message || 'export failed').split('\n')[0] };
  } finally {
    await rm(output, { force: true });
  }
}
