import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { access, mkdir, readdir, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const maxSlug = 100;

export function slugify(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, maxSlug)
    .replace(/-+$/g, '');
}

export function applicationSlug({ company, role, jobIdentity, existing = [] }) {
  const baseCompany = slugify(company) || 'unknown-company';
  const baseRole = slugify(role) || 'unspecified-role';
  let base = `${baseCompany}-${baseRole}`.slice(0, maxSlug).replace(/-+$/g, '');
  if (!base) base = 'unknown-company-unspecified-role';
  const sameJob = existing.find((row) => row.job_identity === jobIdentity);
  if (sameJob) return sameJob.slug;
  const taken = new Set(existing.map((row) => row.slug));
  if (!taken.has(base)) return base;
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const tail = `-${suffix}`;
    const candidate = `${base.slice(0, maxSlug - tail.length).replace(/-+$/g, '')}${tail}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error('Could not allocate an application slug.');
}

export async function nextVersion(agentDir, slug) {
  const directory = join(agentDir, 'resumes', slug);
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return 1;
    throw error;
  }
  let highest = 0;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const match = /^v(\d+)$/.exec(entry.name);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return highest + 1;
}

export function versionPaths(agentDir, slug, version) {
  const directory = join(agentDir, 'resumes', slug, `v${version}`);
  return {
    directory,
    resume: join(directory, 'resume.md'),
    gaps: join(directory, 'gaps.md'),
    pdf: join(agentDir, 'exports', `${slug}-v${version}.pdf`),
  };
}

export async function pathExists(path) {
  try { await access(path); return true; } catch { return false; }
}

export async function verifyArtifacts({ resume, gaps, startedAt }) {
  const missing = [];
  for (const [name, path] of [['resume.md', resume], ['gaps.md', gaps]]) {
    try {
      const info = await stat(path);
      if (!info.isFile() || info.size < 1) missing.push(name);
      else if (startedAt && info.mtimeMs + 5000 < startedAt) missing.push(`${name} was not written during this turn`);
    } catch {
      missing.push(name);
    }
  }
  return { ok: missing.length === 0, missing };
}

export async function hashFile(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function run(command, args, { cwd, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error('PDF export timed out.'));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { if (stdout.length < 200_000) stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { if (stderr.length < 200_000) stderr += chunk.toString('utf8'); });
    child.on('error', () => finish(new Error('Could not start the PDF exporter.')));
    child.on('close', (code) => {
      if (code === 0) finish(null, { stdout, stderr });
      else finish(new Error((stderr || stdout || `PDF export exited with code ${code}.`).trim().slice(0, 500)));
    });
  });
}

export async function exportPdf({
  input, output, cvPreviewDir, spawnImpl = run, timeoutMs = 180_000,
}) {
  try {
    const info = await stat(input);
    if (!info.isFile() || info.size < 1) throw new Error('The resume file is missing or empty.');
  } catch {
    throw new Error('The resume file is missing or empty.');
  }
  if (await pathExists(output)) throw new Error('A PDF already exists for this version. Refusing to overwrite it.');
  await mkdir(dirname(output), { recursive: true, mode: 0o700 });
  const existedBefore = await pathExists(output);
  try {
    const result = await spawnImpl(process.execPath, [
      join(cvPreviewDir, 'bin', 'cv-to-pdf.js'), input, '--output', output, '--json',
    ], { cwd: cvPreviewDir, timeoutMs });
    const line = result.stdout.trim().split(/\r?\n/).filter(Boolean).pop();
    if (!line) throw new Error('The PDF exporter returned no result.');
    const parsed = JSON.parse(line);
    if (!parsed || typeof parsed.output !== 'string') throw new Error('The PDF exporter returned an unexpected result.');
    let info;
    try { info = await stat(output); } catch { throw new Error('The PDF was not written.'); }
    if (!info.isFile() || info.size < 10) throw new Error('The PDF was not written.');
    const hash = await hashFile(output);
    return { path: output, hash, bytes: info.size };
  } catch (error) {
    if (!existedBefore) await unlink(output).catch(() => {});
    throw error;
  }
}

export function pdfName(slug, version) {
  return `${slug}-v${version}.pdf`;
}
