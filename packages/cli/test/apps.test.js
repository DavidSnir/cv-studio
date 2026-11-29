// `cvs apps import` on synthetic stores: the sources default to repo folders, so every one is overridden.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { run } from '../src/main.js';
import { tempDir } from './_helpers.js';

test('--commit builds a fresh database and only --replace rebuilds it, keeping the old one', async (t) => {
  const dir = tempDir(t);
  const resumes = path.join(dir, 'resumes', 'acme-dev', 'v1');
  fs.mkdirSync(resumes, { recursive: true });
  for (const file of ['resume.md', 'gaps.md']) fs.writeFileSync(path.join(resumes, file), 'x');
  const target = path.join(dir, 'out', 'studio.sqlite3');
  const cvs = async (...extra) => {
    let out = '';
    let err = '';
    const args = ['apps', 'import', '--db', target, '--jobhub', path.join(dir, 'none'), '--telegram', path.join(dir, 'none'),
      '--attempts', path.join(dir, 'none'), '--resumes', path.join(dir, 'resumes'), ...extra];
    const code = await run(args, { out: (s) => (out += s), err: (s) => (err += s), env: {} });
    return { code, out, err };
  };
  assert.equal((await cvs()).code, 0);
  assert.equal(fs.existsSync(target), false);
  assert.equal((await cvs('--commit')).code, 0);
  assert.ok(fs.existsSync(target));
  const again = await cvs('--commit');
  assert.equal(again.code, 1);
  assert.match(again.err, /--replace/);
  const rebuilt = await cvs('--commit', '--replace');
  assert.equal(rebuilt.code, 0, rebuilt.err);
  assert.match(rebuilt.out, /applications: 1/);
  const left = fs.readdirSync(path.dirname(target));
  assert.equal(left.filter((name) => name.startsWith('studio.sqlite3.old-')).length, 1);
  assert.equal(left.some((name) => name.startsWith('.cvs-apps-')), false);
});
