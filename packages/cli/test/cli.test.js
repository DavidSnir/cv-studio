import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { openMemory } from '@cv-studio/core/memory';
import { FIXTURE, copyFixture, cvs, dbIn, snapshotOf, tempDir } from './_helpers.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cvs.js');

function hashDir(dir) {
  const h = crypto.createHash('sha256');
  for (const name of fs.readdirSync(dir).sort()) {
    h.update(name).update(fs.readFileSync(path.join(dir, name)));
  }
  return h.digest('hex');
}

test('dry run prints the report and writes nothing', async (t) => {
  const data = path.join(tempDir(t), 'data');
  const before = hashDir(FIXTURE);
  const r = await cvs(data, 'memory', 'import', FIXTURE, '--allow-unmapped');
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(r.out, /Dry run/);
  assert.match(r.out, /Dry run only: nothing was written/);
  assert.equal(fs.existsSync(data), false, 'no data folder or database is created');
  assert.equal(hashDir(FIXTURE), before, 'the YAML is never modified');
});

test('dry run against an existing empty database leaves it empty', async (t) => {
  const data = tempDir(t);
  openMemory({ path: dbIn(data) }).close();
  const r = await cvs(data, 'memory', 'import', FIXTURE, '--allow-unmapped');
  assert.equal(r.code, 0, r.err + r.out);
  const memory = openMemory({ path: dbIn(data) });
  try {
    assert.deepEqual(memory.history(), []);
    assert.equal(memory.search('Dana').length, 0);
    assert.doesNotMatch(memory.snapshot(), /Route Planner/);
  } finally {
    memory.close();
  }
});

test('the count report lists expected and mapped counts, unmapped items and warnings', async (t) => {
  const r = await cvs(tempDir(t), 'memory', 'import', FIXTURE, '--allow-unmapped');
  assert.equal(r.code, 0, r.err + r.out);
  for (const category of [
    'award',
    'certification',
    'education',
    'experience',
    'language',
    'profile',
    'project',
    'volunteering',
  ]) {
    assert.match(r.out, new RegExp(`entries \\(${category}\\):\\s+\\d+ / \\d+`));
  }
  assert.doesNotMatch(r.out, /differs/);
  assert.match(r.out, /facts:\s+28 \/ 28/);
  assert.match(r.out, /links:\s+9 \/ 9/);
  assert.match(r.out, /sources:\s+4 \/ 4/);
  assert.match(r.out, /skills:\s+3 \/ 3/);
  assert.match(r.out, /preferences:\s+0 \/ 0/);
  assert.match(
    r.out,
    /Not mapped \(1\), not stored in memory:\n\s+projects\.yaml project-example-router unmappable_blob/,
  );
  assert.match(r.out, /Warnings \(\d+\):/);
});

test('--commit imports with actor cvs-import and keeps private items out of the public snapshot', async (t) => {
  const data = tempDir(t);
  const r = await cvs(data, 'memory', 'import', FIXTURE, '--commit', '--allow-unmapped');
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(r.out, /Committed \d+ changes as cvs-import/);

  const full = await snapshotOf(data);
  assert.match(full, /Route Planner/);
  assert.match(full, /Internal Audit Helper/);
  assert.match(full, /\[private\]/);
  const pub = await snapshotOf(data, '--public');
  assert.match(pub, /Route Planner/);
  assert.doesNotMatch(pub, /Internal Audit Helper|confidential/i);

  const history = await cvs(data, 'memory', 'history', '--limit', '5');
  assert.equal(history.code, 0);
  assert.match(history.out, /cvs-import/);
  const one = await cvs(data, 'memory', 'history', '--id', 'project-example-router');
  assert.match(one.out, /upsert_entry\s+project-example-router/);
  assert.doesNotMatch(
    history.out,
    /audit checklist/,
    'history prints metadata, not record contents',
  );
});

test('refuses a database that already has entries unless --replace', async (t) => {
  const data = tempDir(t);
  assert.equal(
    (await cvs(data, 'memory', 'import', FIXTURE, '--commit', '--allow-unmapped')).code,
    0,
  );
  const before = await snapshotOf(data);

  for (const flags of [['--allow-unmapped'], ['--commit', '--allow-unmapped']]) {
    const again = await cvs(data, 'memory', 'import', FIXTURE, ...flags);
    assert.equal(again.code, 1);
    assert.match(again.err, /already has entries/);
    assert.match(again.err, /--replace/);
  }
  assert.equal(await snapshotOf(data), before, 'refusal changes nothing');

  const replaced = await cvs(
    data,
    'memory',
    'import',
    FIXTURE,
    '--commit',
    '--allow-unmapped',
    '--replace',
  );
  assert.equal(replaced.code, 0, replaced.err + replaced.out);
  assert.match(await snapshotOf(data), /Route Planner/);
});

test('unmapped fields block --commit unless --allow-unmapped', async (t) => {
  const data = tempDir(t);
  for (const flags of [[], ['--commit']]) {
    const r = await cvs(data, 'memory', 'import', FIXTURE, ...flags);
    assert.equal(r.code, 1, flags.join(' '));
    assert.match(r.out, /Not mapped \(1\)/);
    assert.match(r.out, /--allow-unmapped/);
  }
  assert.equal(fs.existsSync(dbIn(data)), false, 'no database file is created');
  assert.match((await cvs(data, 'memory', 'import', '--help')).out, /--allow-unmapped/);
  const ok = await cvs(data, 'memory', 'import', FIXTURE, '--commit', '--allow-unmapped');
  assert.equal(ok.code, 0, ok.err + ok.out);
});

test('skill sources are reported as unmapped, left out of the expected counts, and block --commit', async (t) => {
  const dir = copyFixture(t);
  fs.appendFileSync(
    path.join(dir, 'skills.yaml'),
    '- id: skill-example-docs\n  name: Docs\n  sources:\n    - kind: self_report\n      supports: Wrote docs.\n',
  );
  const data = tempDir(t);
  const dry = await cvs(data, 'memory', 'import', dir);
  assert.equal(dry.code, 1);
  assert.match(dry.out, /sources:\s+4 \/ 4\s/);
  assert.doesNotMatch(dry.out, /differs/);
  assert.match(dry.out, /skill-example-docs sources: sources can only belong/);
  const r = await cvs(data, 'memory', 'import', dir, '--commit');
  assert.equal(r.code, 1);
  assert.match(r.out, /Nothing was committed/);
  assert.equal(fs.existsSync(dbIn(data)), false, 'no database file is created');
});

test('--commit is blocked by validation errors', async (t) => {
  const dir = copyFixture(t);
  const certs = path.join(dir, 'certifications.yaml');
  fs.writeFileSync(certs, fs.readFileSync(certs, 'utf8').replace(/ {2}status: expired\r?\n/, ''));
  const data = tempDir(t);
  const r = await cvs(data, 'memory', 'import', dir, '--commit');
  assert.equal(r.code, 1);
  assert.match(r.out, /Errors \(\d+\)/);
  assert.match(r.out, /certification/i);
  assert.match(r.out, /Nothing was committed/);
  assert.equal(fs.existsSync(dbIn(data)), false, 'no database file is created');
});

test('YAML syntax errors are reported, not read as empty', async (t) => {
  const dir = copyFixture(t);
  fs.writeFileSync(path.join(dir, 'awards.yaml'), '- id: award-x\n  title: [unclosed\n');
  const r = await cvs(tempDir(t), 'memory', 'import', dir, '--commit');
  assert.equal(r.code, 1);
  assert.match(r.out, /awards\.yaml/);
});

test('usage errors exit 2', async (t) => {
  const data = tempDir(t);
  assert.equal((await cvs(data)).code, 2);
  assert.equal((await cvs(data, 'bogus')).code, 2);
  assert.equal((await cvs(data, 'memory', 'bogus')).code, 2);
  assert.equal((await cvs(data, 'memory', 'import')).code, 2);
  assert.equal((await cvs(data, 'memory', 'import', FIXTURE, '--nope')).code, 2);
  assert.equal((await cvs(data, 'memory', 'history', '--limit', 'x')).code, 2);
  assert.equal((await cvs(data, 'memory', 'import', '--help')).code, 0);
  assert.match((await cvs(data, 'memory', 'import', '--help')).out, /--replace/);
});

test('read commands fail cleanly without a database', async (t) => {
  const data = path.join(tempDir(t), 'none');
  for (const cmd of ['snapshot', 'history', 'export']) {
    const r = await cvs(data, 'memory', cmd);
    assert.equal(r.code, 1, cmd);
    assert.match(r.err, /No memory database/);
  }
  assert.equal(fs.existsSync(data), false);
});

const writeYaml = (dir, name, text) => fs.writeFileSync(path.join(dir, name), text);
const emptyInventory = (t) => {
  const dir = path.join(tempDir(t), 'inventory');
  fs.mkdirSync(dir);
  return dir;
};

test('duplicate IDs block the import and nothing is created', async (t) => {
  const dir = emptyInventory(t);
  writeYaml(
    dir,
    'projects.yaml',
    '- id: same-one\n  title: A\n  contributions: [x]\n- id: same-one\n  title: B\n  contributions: [y]\n',
  );
  writeYaml(dir, 'awards.yaml', '- id: same-one\n  name: C\n  description: z\n');
  const data = path.join(tempDir(t), 'data');
  for (const flags of [[], ['--commit', '--allow-unmapped']]) {
    const r = await cvs(data, 'memory', 'import', dir, ...flags);
    assert.equal(r.code, 1);
    assert.match(r.out, /duplicate entry id "same-one"/);
    assert.doesNotMatch(r.out, /differs/);
  }
  assert.equal(fs.existsSync(dbIn(data)), false);
});

test('ignored files and folders are listed', async (t) => {
  const dir = emptyInventory(t);
  writeYaml(dir, 'projects.yaml', '- id: p-one\n  title: A\n  contributions: [x]\n');
  writeYaml(dir, 'awards.YAML', '- id: a-one\n  title: B\n');
  writeYaml(dir, 'notes.txt', 'hello');
  fs.mkdirSync(path.join(dir, 'archive'));
  writeYaml(path.join(dir, 'archive'), 'old.yaml', '- id: old-one\n  title: Old\n');
  const r = await cvs(tempDir(t), 'memory', 'import', dir);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Ignored files \(3\):/);
  assert.match(r.out, /awards\.YAML: extension must be lower case/);
  assert.match(r.out, /archive: subfolder/);
  assert.match(r.out, /notes\.txt: not a \.yaml or \.yml file/);
  assert.match(r.out, /entries \(project\):\s+1 \/ 1/);
  assert.doesNotMatch(r.out, /old-one|a-one/);
});

test('YAML errors show file, position and code but no code frame or content', async (t) => {
  const dir = emptyInventory(t);
  writeYaml(dir, 'awards.yaml', '- id: award-x\n  title: [secret-unclosed\n');
  writeYaml(dir, 'projects.yaml', '- id: p-one\n  title: A\n  title: B\n');
  const r = await cvs(tempDir(t), 'memory', 'import', dir);
  assert.equal(r.code, 1);
  assert.match(r.out, /awards\.yaml: YAML error \w+ at line \d+, column \d+\./);
  assert.match(r.out, /projects\.yaml: YAML error DUPLICATE_KEY at line 3/);
  assert.doesNotMatch(r.out, /secret-unclosed|\^/);
});

test('bad link targets show their type, not their value', async (t) => {
  const dir = emptyInventory(t);
  writeYaml(
    dir,
    'projects.yaml',
    '- id: p-one\n  title: A\n  contributions: [x]\n  related_ids:\n    - 4242\n    - {secret: value}\n',
  );
  const r = await cvs(tempDir(t), 'memory', 'import', dir);
  assert.equal(r.code, 1);
  assert.match(r.out, /link target must be an ID, found a number/);
  assert.match(r.out, /found a mapping/);
  assert.doesNotMatch(r.out, /4242|secret/);
});

test('YAML 1.1 timestamps stay text; numeric dates, block strings and nulls import cleanly', async (t) => {
  const dir = emptyInventory(t);
  writeYaml(
    dir,
    'projects.yaml',
    [
      '- id: p-one',
      '  title: Block strings',
      '  start_date: 2022',
      '  end_date: 2022-08-17',
      '  last_confirmed: 2001-12-14t21:59:43.10-05:00',
      '  contributions:',
      '    - >',
      '      folded one',
      '      folded two',
      '    - |',
      '      literal one',
      '      literal two',
      '- id: p-two',
      '  title: Nulls',
      '  end_date: null',
      '  contributions: null',
      '  tools: null',
      '- id: p-three',
      '  title: Missing',
      '',
    ].join('\n'),
  );
  const data = tempDir(t);
  const r = await cvs(data, 'memory', 'import', dir, '--commit');
  assert.equal(r.code, 1, 'the last_confirmed timestamp is not a valid date, so memory rejects it');
  assert.match(r.out, /last_confirmed|date/i);

  fs.writeFileSync(
    path.join(dir, 'projects.yaml'),
    fs
      .readFileSync(path.join(dir, 'projects.yaml'), 'utf8')
      .replace(/ {2}last_confirmed: .*\n/, ''),
  );
  const ok = await cvs(data, 'memory', 'import', dir, '--commit');
  assert.equal(ok.code, 0, ok.out);
  const snap = await snapshotOf(data);
  assert.match(snap, /2022/);
  assert.match(snap, /2022-08-17/);
  assert.match(snap, /folded one folded two/);
  assert.match(snap, /literal one literal two/);
  assert.doesNotMatch(snap, /1970|GMT|T00:00/);
});

test('a null field imports like a missing field', async (t) => {
  const make = (extra) => {
    const dir = emptyInventory(t);
    writeYaml(dir, 'projects.yaml', '- id: p-one\n  title: A\n  contributions: [x]\n' + extra);
    return dir;
  };
  const withNulls = tempDir(t);
  const without = tempDir(t);
  const a = await cvs(
    withNulls,
    'memory',
    'import',
    make('  end_date: null\n  organization: null\n  related_ids: null\n  sources: null\n'),
    '--commit',
  );
  const b = await cvs(without, 'memory', 'import', make(''), '--commit');
  assert.equal(a.code, 0, a.out);
  assert.equal(b.code, 0, b.out);
  assert.doesNotMatch(a.out, /Not mapped/);
  assert.equal(await snapshotOf(withNulls), await snapshotOf(without));
});

test('outcomes that read like estimates are listed as candidates; nothing is inferred', async (t) => {
  const r = await cvs(tempDir(t), 'memory', 'import', FIXTURE, '--allow-unmapped');
  assert.match(r.out, /Candidates to mark as estimates \(\d+\)/);
  assert.match(r.out, /experience-example-logistics: "Cut weekly planning time by about 30%\."/);
  assert.doesNotMatch(
    r.out,
    /project-example-router: "Saved roughly/,
    'estimate: true is already marked',
  );
});

test('the Database line says when a file is created only on success', async (t) => {
  const data = path.join(tempDir(t), 'data');
  const dry = await cvs(data, 'memory', 'import', FIXTURE, '--allow-unmapped');
  assert.match(dry.out, /Database: none yet \(checked in a temporary in-memory database\)/);
  const commit = await cvs(data, 'memory', 'import', FIXTURE, '--allow-unmapped', '--commit');
  assert.match(commit.out, /does not exist yet; created only if the commit succeeds/);
  assert.equal(fs.existsSync(dbIn(data)), true);
});

test('--replace lists the IDs it would delete and refuses other actors without --force', async (t) => {
  const data = tempDir(t);
  assert.equal(
    (await cvs(data, 'memory', 'import', FIXTURE, '--allow-unmapped', '--commit')).code,
    0,
  );

  const dry = await cvs(data, 'memory', 'import', FIXTURE, '--allow-unmapped', '--replace');
  assert.equal(dry.code, 0, dry.err + dry.out);
  assert.match(dry.out, /Would delete \d+ existing records:\n\s+.*project-example-router/);
  assert.match((await cvs(data, 'memory', 'import', '--help')).out, /IDs are never reused/);

  const memory = openMemory({ path: dbIn(data) });
  const p = memory.propose(
    [
      {
        op: 'upsert_preference',
        preference: { id: 'be-brief', rule: 'Be brief.', scope: 'style' },
      },
    ],
    { actor: 'someone-else' },
  );
  memory.commit(p.id, { actor: 'someone-else' });
  memory.close();

  const refused = await cvs(
    data,
    'memory',
    'import',
    FIXTURE,
    '--allow-unmapped',
    '--replace',
    '--commit',
  );
  assert.equal(refused.code, 1);
  assert.match(refused.err, /someone-else/);
  assert.match(refused.err, /--force/);
  assert.match(await snapshotOf(data), /be-brief/);

  const forced = await cvs(
    data,
    'memory',
    'import',
    FIXTURE,
    '--allow-unmapped',
    '--replace',
    '--force',
    '--commit',
  );
  assert.equal(forced.code, 0, forced.err + forced.out);
  assert.doesNotMatch(await snapshotOf(data), /be-brief/);
});

test('expected file system errors give one line, no stack', async (t) => {
  const base = tempDir(t);
  const data = path.join(base, 'data');
  assert.equal(
    (await cvs(data, 'memory', 'import', FIXTURE, '--allow-unmapped', '--commit')).code,
    0,
  );
  const aFile = path.join(base, 'a-file');
  fs.writeFileSync(aFile, 'x');
  const r = await cvs(data, 'memory', 'export', '--out', aFile);
  assert.equal(r.code, 1);
  assert.match(r.err, /^cvs: E\w+: cannot \w+/);
  assert.equal(r.err.trim().split('\n').length, 1);
});

test('bin/cvs.js hides only the node:sqlite ExperimentalWarning', () => {
  const script = [
    "process.argv = [process.argv[0], 'cvs', 'memory', '--help'];",
    'await import(' + JSON.stringify(pathToFileURL(BIN).href) + ');',
    "process.emitWarning('custom warning stays');",
    "process.emitWarning('SQLite is an experimental feature and might change', 'ExperimentalWarning');",
  ].join('\n');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: '' },
  });
  assert.match(r.stderr, /custom warning stays/);
  assert.doesNotMatch(r.stderr, /SQLite/);
  assert.match(r.stdout, /cvs: CV Studio command line/);
});
