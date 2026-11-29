import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { once } from 'node:events';

const execute = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/cv-to-pdf.js', import.meta.url));
let fixture;

before(async () => {
  const tempBase = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Temp', 'opencode') : tmpdir();
  await mkdir(tempBase, { recursive: true });
  fixture = await mkdtemp(join(tempBase, 'cv-cli-test-'));
  await mkdir(join(fixture, 'input resumes'));
});

after(async () => {
  if (fixture) await rm(fixture, { recursive: true, force: true });
});

async function run(args) {
  try {
    const result = await execute(process.execPath, [cli, ...args], { cwd: fixture, timeout: 120_000 });
    return { ...result, code: 0 };
  } catch (error) {
    return { stdout: error.stdout, stderr: error.stderr, code: error.code };
  }
}

function pageCount(pdf) {
  return (pdf.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
}

test('CLI documents its arguments and returns nonzero exit codes for invalid invocations', async () => {
  const help = await run(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage: cv-to-pdf/);
  assert.match(help.stdout, /--output/);
  for (const args of [[], ['input.md'], ['first.md', 'second.md', '-o', 'cv.pdf'], ['--unknown']]) {
    const result = await run(args);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Error:/);
  }
});

test('CLI validates files and options before launching a browser or writing output', async () => {
  await writeFile(join(fixture, 'valid.md'), '# Example');
  await writeFile(join(fixture, 'empty.md'), ' \n');
  await writeFile(join(fixture, 'binary.md'), Buffer.from([0, 1, 2]));
  await writeFile(join(fixture, 'invalid-utf8.md'), Buffer.from([0xff]));
  await writeFile(join(fixture, 'large.md'), Buffer.alloc(1024 * 1024 + 1, 'x'));
  const cases = [
    [['missing.md', '-o', 'invalid.pdf'], /not found/],
    [['empty.md', '-o', 'invalid.pdf'], /empty/],
    [['binary.md', '-o', 'invalid.pdf'], /UTF-8/],
    [['invalid-utf8.md', '-o', 'invalid.pdf'], /UTF-8/],
    [['large.md', '-o', 'invalid.pdf'], /1 MB/],
    [['valid.md', '-o', 'invalid.txt'], /\.pdf extension/],
    [['valid.md', '-o', 'invalid.pdf', '--style', 'unknown'], /Style must/],
    [['valid.md', '-o', 'invalid.pdf', '--spacing', 'unknown'], /Spacing must/],
    [['valid.md', '-o', 'invalid.pdf', '--browser', 'unknown'], /Browser must/],
  ];
  for (const [args, message] of cases) {
    const result = await run([...args, '--json']);
    assert.equal(result.code, 1, JSON.stringify(args));
    assert.equal(result.stdout, '');
    assert.match(JSON.parse(result.stderr).error, message);
  }
  assert(!(await readdir(fixture)).includes('invalid.pdf'));
});

test('CLI creates a real one-page CV PDF, handles spaces/Unicode, and protects existing output', async () => {
  const original = await readFile(new URL('../src/example.md', import.meta.url));
  const input = 'input resumes/fictional résumé.md';
  const output = 'pdf output/first cv.pdf';
  await writeFile(join(fixture, input), original);
  const result = await run([input, '-o', output, '--style', 'modern', '--spacing', 'compact', '--json']);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, '');
  const metadata = JSON.parse(result.stdout);
  assert.equal(await realpath(metadata.output), await realpath(join(fixture, output)));
  assert.equal(metadata.style, 'modern');
  assert.equal(metadata.spacing, 'compact');
  assert(['edge', 'chrome', 'chromium'].includes(metadata.browser));
  const pdf = await readFile(join(fixture, output));
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.equal(metadata.bytes, pdf.length);
  assert.equal(pageCount(pdf), 1);
  assert.match(pdf.toString('latin1'), /\/StructTreeRoot/);
  assert.deepEqual(await readFile(join(fixture, input)), original);

  const refused = await run([input, '-o', output]);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /already exists/);
  assert.deepEqual(await readFile(join(fixture, output)), pdf);

  const replaced = await run([input, '-o', output, '--overwrite', '--json']);
  assert.equal(replaced.code, 0, replaced.stderr);
  assert.equal(JSON.parse(replaced.stdout).style, 'editorial');
  assert.equal(JSON.parse(replaced.stdout).spacing, 'standard');
  assert.equal(pageCount(await readFile(join(fixture, output))), 1);
  assert.deepEqual(await readFile(join(fixture, input)), original);
  assert(!(await readdir(join(fixture, 'pdf output'))).some((name) => name.endsWith('.tmp')));
});

test('CLI prints long documents across pages without fetching embedded URLs', async () => {
  let requests = 0;
  const remote = createServer((request, response) => { requests += 1; response.end('not an asset'); });
  remote.listen(0, '127.0.0.1');
  await once(remote, 'listening');
  try {
    const url = `http://127.0.0.1:${remote.address().port}`;
    const source = `# Long Fictional CV\n\n![Tracker](${url}/pixel)\n\n<img src="${url}/html-pixel">\n\n<script>fetch('${url}/script')</script>\n\n## Experience\n\n` + '- A fictional contribution with enough detail to verify natural pagination.\n'.repeat(100);
    await writeFile(join(fixture, 'long.md'), source);
    const result = await run(['long.md', '-o', 'long.pdf', '--json']);
    assert.equal(result.code, 0, result.stderr);
    assert(pageCount(await readFile(join(fixture, 'long.pdf'))) > 1);
    assert.equal(requests, 0);
    assert.equal(await readFile(join(fixture, 'long.md'), 'utf8'), source);
  } finally {
    remote.closeAllConnections();
    await new Promise((resolve) => remote.close(resolve));
  }
});

test('cv-fit reports fit, overflow and per-section sizes, and rejects bad input', async () => {
  const fit = fileURLToPath(new URL('../bin/cv-fit.js', import.meta.url));
  const example = fileURLToPath(new URL('../src/example.md', import.meta.url));
  const fitRun = async (args) => {
    try {
      return { ...(await execute(process.execPath, [fit, ...args], { cwd: fixture, timeout: 120_000 })), code: 0 };
    } catch (error) {
      return { stdout: error.stdout, stderr: error.stderr, code: error.code };
    }
  };
  const short = await fitRun([example, '--json']);
  assert.equal(short.code, 0);
  const ok = JSON.parse(short.stdout);
  assert.equal(ok.fits, true);
  assert.equal(ok.pages, 1);
  assert(ok.overflowMm < 0 && ok.freeLines >= 0);
  assert(ok.sections.some((s) => s.title === 'Experience'));

  const body = await readFile(example, 'utf8');
  await writeFile(join(fixture, 'long.md'), `${body}\n${body.split('\n').slice(1).join('\n').repeat(3)}`);
  const long = await fitRun(['long.md', '--json']);
  assert.equal(long.code, 2);
  const over = JSON.parse(long.stdout);
  assert.equal(over.fits, false);
  assert(over.pages > 1 && over.overflowMm > 0 && over.overflowLines > 0);

  const bad = await fitRun(['missing.md', '--json']);
  assert.equal(bad.code, 1);
  assert.match(JSON.parse(bad.stderr).error, /not found/);
});
