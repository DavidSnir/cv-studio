import assert from 'node:assert/strict';
import { mkdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import {
  applicationSlug, exportPdf, hashFile, nextVersion, pathExists, pdfName,
  findWritten, slugify, verifyArtifacts, versionPaths,
} from '../src/resume.js';
import { identity, temporaryDirectory } from './helpers.js';

const pdfBytes = '%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n';

test('slugify produces stable filesystem-safe names', () => {
  assert.equal(slugify('Acme Corp — DevOps / Platform'), 'acme-corp-devops-platform');
  assert.equal(slugify('  Héllo   Wörld  '), 'hello-world');
  assert.equal(slugify('***'), '');
  assert.equal(slugify('a'.repeat(150)).length, 100);
  assert.equal(slugify(null), '');
});

test('applicationSlug reuses the job slug and resolves collisions predictably', () => {
  const jobIdentity = identity('a');
  const existing = [
    { job_identity: jobIdentity, slug: 'acme-devops' },
    { job_identity: identity('b'), slug: 'other-role' },
  ];
  assert.equal(applicationSlug({
    company: 'Anything', role: 'Else', jobIdentity, existing,
  }), 'acme-devops');
  assert.equal(applicationSlug({
    company: 'Acme', role: 'DevOps', jobIdentity: identity('c'), existing,
  }), 'acme-devops-2');
  assert.equal(applicationSlug({
    company: '', role: '', jobIdentity: identity('d'), existing: [],
  }), 'unknown-company-unspecified-role');
  const long = applicationSlug({
    company: 'a'.repeat(80), role: 'b'.repeat(80), jobIdentity: identity('e'), existing: [],
  });
  assert.ok(long.length <= 100);
});

test('nextVersion and versionPaths stay inside the agent resume tree', async (t) => {
  const agentDir = await temporaryDirectory(t);
  const slug = 'acme-devops';
  assert.equal(await nextVersion(agentDir, slug), 1);
  await mkdir(join(agentDir, 'resumes', slug, 'v1'), { recursive: true });
  await mkdir(join(agentDir, 'resumes', slug, 'v3'), { recursive: true });
  await writeFile(join(agentDir, 'resumes', slug, 'v2.txt'), 'not a version');
  assert.equal(await nextVersion(agentDir, slug), 4);
  assert.deepEqual(versionPaths(agentDir, slug, 4), {
    directory: join(agentDir, 'resumes', slug, 'v4'),
    resume: join(agentDir, 'resumes', slug, 'v4', 'resume.md'),
    gaps: join(agentDir, 'resumes', slug, 'v4', 'gaps.md'),
    pdf: join(agentDir, 'exports', `${slug}-v4.pdf`),
  });
});

test('pdfName is ready to forward: person, company and role, no version', () => {
  const profile = { firstName: 'Dana', lastName: 'Levi' };
  assert.equal(pdfName({ profile, company: 'Acme', title: 'DevOps Engineer' }), 'Dana Levi - Acme - DevOps Engineer.pdf');
  assert.equal(pdfName({ profile, company: 'A/B: "Labs"', title: 'R&D / Platform' }), 'Dana Levi - A B Labs - R D Platform.pdf');
  assert.equal(pdfName({ profile, company: 'Unknown company', title: 'Unspecified role' }), 'Dana Levi.pdf');
  assert.equal(pdfName({ company: 'Acme', title: 'DevOps' }), 'Acme - DevOps.pdf');
  assert.equal(pdfName(), 'resume.pdf');
  assert.ok(pdfName({ profile, company: 'a'.repeat(200) }).length <= 150);
});

test('verifyArtifacts rejects missing, empty, and stale files', async (t) => {
  const agentDir = await temporaryDirectory(t);
  const paths = versionPaths(agentDir, 'acme-devops', 1);
  await mkdir(paths.directory, { recursive: true });
  assert.deepEqual(await verifyArtifacts({ resume: paths.resume, gaps: paths.gaps, startedAt: Date.now() }), {
    ok: false, missing: ['resume.md', 'gaps.md'],
  });

  await writeFile(paths.resume, '# Resume\n');
  await writeFile(paths.gaps, '');
  assert.deepEqual(await verifyArtifacts({ resume: paths.resume, gaps: paths.gaps }), {
    ok: false, missing: ['gaps.md'],
  });

  await writeFile(paths.gaps, '# Gaps\n');
  assert.equal((await verifyArtifacts({ resume: paths.resume, gaps: paths.gaps })).ok, true);
  const old = new Date('2026-01-01T00:00:00.000Z');
  await utimes(paths.resume, old, old);
  assert.deepEqual(await verifyArtifacts({ resume: paths.resume, gaps: paths.gaps, startedAt: Date.now() }), {
    ok: false, missing: ['resume.md was not written during this turn'],
  });
});

test('hashFile returns SHA-256 and pathExists distinguishes files', async (t) => {
  const directory = await temporaryDirectory(t);
  const path = join(directory, 'file.txt');
  await writeFile(path, 'hello');
  assert.equal(await hashFile(path), '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
  assert.equal(await pathExists(path), true);
  assert.equal(await pathExists(join(directory, 'missing.txt')), false);
});

test('exportPdf runs the shared CLI without overwriting an existing PDF', async (t) => {
  const directory = await temporaryDirectory(t);
  const input = join(directory, 'resume.md');
  const output = join(directory, 'exports', 'resume-v1.pdf');
  await writeFile(input, '# Resume\n');
  const invocations = [];

  const result = await exportPdf({
    input,
    output,
    cvPreviewDir: join(directory, 'cv-preview'),
    spawnImpl: async (command, args, options) => {
      invocations.push({ command, args, options });
      const target = args[args.indexOf('--output') + 1];
      await mkdir(join(directory, 'exports'), { recursive: true });
      await writeFile(target, pdfBytes);
      return { stdout: `${JSON.stringify({ output: target, bytes: pdfBytes.length })}\n`, stderr: '' };
    },
  });
  assert.equal(result.path, output);
  assert.equal(result.bytes, Buffer.byteLength(pdfBytes));
  assert.equal(result.hash, await hashFile(output));
  assert.equal(invocations.length, 1);
  assert.equal(invocations[0].command, process.execPath);
  assert.ok(invocations[0].args.includes(join(directory, 'cv-preview', 'bin', 'cv-to-pdf.js')));
  assert.equal(invocations[0].options.cwd, join(directory, 'cv-preview'));

  await assert.rejects(exportPdf({
    input, output, cvPreviewDir: join(directory, 'cv-preview'), spawnImpl: async () => {
      throw new Error('must not run');
    },
  }), /Refusing to overwrite/);
});

test('exportPdf rejects missing input and cleans up failed output', async (t) => {
  const directory = await temporaryDirectory(t);
  const input = join(directory, 'resume.md');
  const output = join(directory, 'exports', 'resume-v1.pdf');
  await assert.rejects(exportPdf({
    input, output, cvPreviewDir: join(directory, 'cv-preview'),
  }), /missing or empty/);

  await writeFile(input, '# Resume\n');
  await assert.rejects(exportPdf({
    input,
    output,
    cvPreviewDir: join(directory, 'cv-preview'),
    spawnImpl: async (command, args) => {
      const target = args[args.indexOf('--output') + 1];
      await mkdir(join(directory, 'exports'), { recursive: true });
      await writeFile(target, 'partial');
      throw new Error('exporter crashed');
    },
  }), /exporter crashed/);
  await assert.rejects(stat(output), { code: 'ENOENT' });
});

test('exportPdf rejects empty, malformed, or missing CLI results', async (t) => {
  const directory = await temporaryDirectory(t);
  const input = join(directory, 'resume.md');
  const output = join(directory, 'exports', 'resume-v1.pdf');
  await writeFile(input, '# Resume\n');

  await assert.rejects(exportPdf({
    input, output, cvPreviewDir: join(directory, 'cv-preview'),
    spawnImpl: async () => ({ stdout: '', stderr: '' }),
  }), /returned no result/);
  await assert.rejects(stat(output), { code: 'ENOENT' });

  await assert.rejects(exportPdf({
    input, output, cvPreviewDir: join(directory, 'cv-preview'),
    spawnImpl: async () => ({ stdout: '{not json}\n', stderr: '' }),
  }), /Unexpected token|JSON/);
  await assert.rejects(stat(output), { code: 'ENOENT' });

  await assert.rejects(exportPdf({
    input, output, cvPreviewDir: join(directory, 'cv-preview'),
    spawnImpl: async () => ({ stdout: `${JSON.stringify({ output })}\n`, stderr: '' }),
  }), /PDF was not written/);
});

test('exportPdf refuses invalid PDF bytes and does not keep the output', async (t) => {
  const directory = await temporaryDirectory(t);
  const input = join(directory, 'resume.md');
  const output = join(directory, 'exports', 'resume-v1.pdf');
  await writeFile(input, '# Resume\n');
  await assert.rejects(exportPdf({
    input,
    output,
    cvPreviewDir: join(directory, 'cv-preview'),
    spawnImpl: async (command, args) => {
      const target = args[args.indexOf('--output') + 1];
      await mkdir(join(directory, 'exports'), { recursive: true });
      await writeFile(target, 'tiny');
      return { stdout: `${JSON.stringify({ output: target })}\n`, stderr: '' };
    },
  }), /PDF was not written/);
  await assert.rejects(stat(output), { code: 'ENOENT' });
  assert.equal(await readFile(input, 'utf8'), '# Resume\n');
});

test('findWritten returns the newest complete version folder the agent wrote since a time', async (t) => {
  const agentDir = await temporaryDirectory(t);
  const write = async (slug, version, files) => {
    const dir = join(agentDir, 'resumes', slug, `v${version}`);
    await mkdir(dir, { recursive: true });
    for (const name of files) await writeFile(join(dir, name), 'x');
  };
  assert.equal(await findWritten(agentDir, 0), null); // no resumes folder yet
  await write('partial-role', 1, ['resume.md']); // incomplete: no gaps.md
  await write('Bad Name', 1, ['resume.md', 'gaps.md']); // not a folder name the agent may choose
  assert.equal(await findWritten(agentDir, 0), null);
  await write('acme-devops-engineer', 1, ['resume.md', 'gaps.md']);
  assert.deepEqual(await findWritten(agentDir, 0), { slug: 'acme-devops-engineer', version: 1 });
  await new Promise((resolve) => setTimeout(resolve, 30));
  await write('acme-devops-engineer', 2, ['resume.md', 'gaps.md']);
  assert.deepEqual(await findWritten(agentDir, 0), { slug: 'acme-devops-engineer', version: 2 });
  assert.equal(await findWritten(agentDir, Date.now() + 60_000), null); // nothing written that recently
});
