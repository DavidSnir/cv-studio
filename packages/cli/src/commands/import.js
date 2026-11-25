import fs from 'node:fs';
import path from 'node:path';
import { openMemory } from '@cv-studio/core/memory';
import { parseDocument } from 'yaml';
import { CliError, dbPathFrom } from '../cli.js';
import { MARKER } from '../export.js';
import { mapInventory } from '../inventory.js';
import { countStored, readAll } from '../store.js';

const ACTOR = 'cvs-import';

const help = `Usage: cvs memory import <dir> [--commit] [--replace [--force]] [--allow-unmapped] [--db <path>]

Reads a YAML inventory (the format of agent/docs/data-model.md) from <dir> and maps it into
memory. The YAML files are only read, never changed. Only files ending in .yaml or .yml
(lower case) in <dir> itself are read; anything else is listed as ignored.

By default this is a DRY RUN: the mapping is proposed against the database, a report is printed,
and the proposal is discarded. The report has the counts expected from the YAML next to the
counts mapped (entries per category, facts, links, sources, skills, preferences), every item
that could not be mapped, outcomes that read like estimates, ignored files, and all validation
errors and warnings. Duplicate IDs are errors. The import is also simulated in a scratch
database, and the stored counts must equal the mapped counts before anything is committed.

  --commit     Commit the proposal (actor "${ACTOR}"). Only done when the counts match, there
               are no errors and nothing is listed under "Not mapped"; otherwise nothing is
               written and the exit code is 1.
  --allow-unmapped
               Import although some YAML items could not be mapped. They are NOT stored in
               memory (the YAML itself stays untouched), so read the "Not mapped" list first.
  --replace    Import into a database that already has entries: the existing entries, skills
               and preferences are deleted in the same proposal, then the YAML is imported
               (a dry run lists the IDs that would be deleted). Without it the command refuses
               to touch a database that has entries, because importing twice would overwrite
               memory edited since the first import. Fact and source numbers continue where
               they were (IDs are never reused), and edits made since the last import are only
               kept in history. It also refuses when the history has changes by actors other
               than "${ACTOR}", unless --force is given.
  --force      With --replace: go ahead although other actors changed memory.
  --db <path>  Memory database (default: <CV_STUDIO_DATA or <repo>/data>/memory.sqlite3).
               A database file that does not exist yet is created only when a commit succeeds;
               until then everything is checked in a temporary in-memory database.

Estimates: an outcome is marked as an estimate only by an explicit "estimate: true" (or
"estimated" / "approximate") in its mapping. Wording is never interpreted; outcomes whose text
reads like an estimate are listed as candidates for you to mark.

Mapping summary: profile.yaml becomes the entry "profile" (contact fields in extra); other files
become entries whose category is the singular of the file name; skills.yaml becomes explicit
skills; list and text fields become facts (team_context as a context fact with personal: false);
structured outcomes become one outcome fact with a metric; related_ids, evidence_ids and sources
become links and sources. Exit codes: 0 ok, 1 errors or refused, 2 usage.
`;

const where = (e) => {
  const p = e.linePos?.[0];
  return p ? ` at line ${p.line}, column ${p.col}` : '';
};

// Reads the YAML files of <dir>. Errors name the file, position and code, never the content.
function readInventory(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new CliError(`${dir} is not a folder.`);
  }
  const files = [];
  const problems = [];
  const ignored = [];
  for (const entry of fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const base = entry.name;
    if (!entry.isFile()) {
      ignored.push({
        name: base,
        reason: entry.isDirectory() ? 'subfolder' : 'not a regular file',
      });
      continue;
    }
    if (!/\.ya?ml$/.test(base)) {
      ignored.push({
        name: base,
        reason: /\.ya?ml$/i.test(base)
          ? 'extension must be lower case .yaml or .yml'
          : 'not a .yaml or .yml file',
      });
      continue;
    }
    const text = fs.readFileSync(path.join(dir, base), 'utf8');
    const doc = parseDocument(text);
    for (const w of doc.warnings) {
      problems.push({ level: 'warning', message: `${base}: YAML warning ${w.code}${where(w)}.` });
    }
    if (doc.errors.length > 0) {
      for (const e of doc.errors) {
        problems.push({ level: 'error', message: `${base}: YAML error ${e.code}${where(e)}.` });
      }
      continue;
    }
    files.push({
      name: base.replace(/\.ya?ml$/, ''),
      label: base,
      generated: text.replace(/^\uFEFF/, '').startsWith(MARKER),
      data: doc.toJS(),
    });
  }
  return { files, problems, ignored };
}

const sameCounts = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
function sortKeys(c) {
  return {
    ...c,
    entries: Object.fromEntries(Object.entries(c.entries).sort(([x], [y]) => x.localeCompare(y))),
  };
}

function countReport(expected, mapped) {
  const lines = ['Counts (expected from YAML / mapped):'];
  const row = (label, e, m) =>
    lines.push(
      `  ${`${label}:`.padEnd(28)}${String(e).padStart(4)} / ${String(m).padEnd(4)}${e === m ? '' : '  <-- differs'}`,
    );
  const cats = [
    ...new Set([...Object.keys(expected.entries), ...Object.keys(mapped.entries)]),
  ].sort();
  for (const c of cats) row(`entries (${c})`, expected.entries[c] ?? 0, mapped.entries[c] ?? 0);
  for (const k of ['facts', 'links', 'sources', 'skills', 'preferences'])
    row(k, expected[k], mapped[k]);
  return lines.join('\n');
}

const fmtIssue = (i) =>
  `  ${i.code ?? 'issue'}: ${i.message}${i.target_id ? ` [${i.target_id}]` : ''}${
    i.op_index !== undefined ? ` (op ${i.op_index})` : ''
  }`;

// Imports the mapped operations into a scratch database and counts what is stored. A module
// that merged or dropped something silently shows up here, before anything real is committed.
function simulate(ops) {
  const sim = openMemory({ path: ':memory:' });
  try {
    const p = sim.propose(ops, { actor: ACTOR });
    if (!p.ok) return { ok: false, errors: p.errors };
    sim.commit(p.id, { actor: ACTOR });
    return { ok: true, counts: countStored(readAll(sim)) };
  } finally {
    sim.close();
  }
}

const snippet = (text) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 70 ? `${flat.slice(0, 67)}...` : flat;
};

export const importCommand = {
  spec: {
    options: {
      commit: { type: 'boolean' },
      replace: { type: 'boolean' },
      force: { type: 'boolean' },
      'allow-unmapped': { type: 'boolean' },
      db: { type: 'string' },
    },
    positionals: { min: 1, max: 1 },
    help,
  },

  run({ values, positionals }, io) {
    const dir = path.resolve(positionals[0]);
    const { files, problems: readProblems, ignored } = readInventory(dir);
    const mapping = mapInventory(files);
    const problems = [...readProblems, ...mapping.problems];
    const dbPath = dbPathFrom(values, io.env);
    // A missing database is created only by a successful commit: a dry run or a blocked
    // --commit checks everything in a temporary in-memory database first.
    const useTemp = !fs.existsSync(dbPath);
    const memory = openMemory({ path: useTemp ? ':memory:' : dbPath });
    try {
      const existing = readAll(memory);
      const hasData =
        existing.entries.length + existing.skills.length + existing.preferences.length > 0;
      if (hasData && !values.replace) {
        io.err(
          `cvs: ${dbPath} already has entries. Importing again would overwrite memory that may ` +
            'have been edited since. Use --replace to delete them and import afresh.\n',
        );
        return 1;
      }
      if (hasData && !values.force) {
        const actors = new Set(
          memory.history({ limit: Number.MAX_SAFE_INTEGER }).map((c) => c.actor),
        );
        actors.delete(ACTOR);
        if (actors.size > 0) {
          io.err(
            `cvs: the history has changes by ${[...actors].sort().join(', ')}, not only by ${ACTOR}. ` +
              '--replace would remove that work from memory (history keeps it). ' +
              'Use --force if that is intended.\n',
          );
          return 1;
        }
      }
      const deletes = values.replace
        ? [
            ...existing.entries.map((e) => ({ op: 'delete_entry', id: e.id })),
            ...existing.skills.map((s) => ({ op: 'delete_skill', id: s.id })),
            ...existing.preferences.map((p) => ({ op: 'delete_preference', id: p.id })),
          ]
        : [];

      io.out(`${values.commit ? 'Import' : 'Dry run'}: ${files.length} YAML files in ${dir}\n`);
      if (!useTemp) io.out(`Database: ${dbPath}\n`);
      else if (values.commit) {
        io.out(`Database: ${dbPath} (does not exist yet; created only if the commit succeeds)\n`);
      } else io.out('Database: none yet (checked in a temporary in-memory database)\n');
      if (ignored.length) {
        io.out(`\nIgnored files (${ignored.length}):\n`);
        for (const f of ignored) io.out(`  ${f.name}: ${f.reason}\n`);
      }
      if (deletes.length) {
        io.out(
          `\n${values.commit ? 'Deleting' : 'Would delete'} ${deletes.length} existing records:\n`,
        );
        io.out(`  ${deletes.map((d) => d.id).join(', ')}\n`);
      }
      io.out(`\n${countReport(mapping.expected, mapping.mapped)}\n`);

      if (mapping.unmapped.length) {
        io.out(`\nNot mapped (${mapping.unmapped.length}), not stored in memory:\n`);
        for (const u of mapping.unmapped) {
          io.out(`  ${u.file} ${u.id ?? '(no id)'} ${u.field}: ${u.reason}\n`);
        }
      }
      if (mapping.estimateCandidates.length) {
        io.out(
          `\nCandidates to mark as estimates (${mapping.estimateCandidates.length}); the wording ` +
            'suggests it, but only "estimate: true" in the YAML counts:\n',
        );
        for (const c of mapping.estimateCandidates) {
          io.out(`  ${c.file} ${c.id}: "${snippet(c.text)}"\n`);
        }
      }

      let errors = problems.filter((p) => p.level === 'error').map((p) => ({ message: p.message }));
      let warnings = problems
        .filter((p) => p.level === 'warning')
        .map((p) => ({ message: p.message }));
      let proposal = null;
      if (errors.length === 0) {
        const result = memory.propose([...deletes, ...mapping.ops], {
          actor: ACTOR,
          note: `Import from ${path.basename(dir)}`,
        });
        warnings = [...warnings, ...result.warnings];
        if (result.ok) {
          proposal = result;
          const sim = simulate(mapping.ops);
          if (!sim.ok) errors = [...errors, ...sim.errors];
          else if (!sameCounts(sim.counts, mapping.mapped)) {
            errors.push({
              code: 'simulation_mismatch',
              message:
                'a simulated import stores different counts than were mapped (memory merged or dropped items): ' +
                `stored ${JSON.stringify(sortKeys(sim.counts))}, mapped ${JSON.stringify(sortKeys(mapping.mapped))}`,
            });
          }
        } else errors = [...errors, ...result.errors];
      }

      const matches = sameCounts(mapping.expected, mapping.mapped);
      if (errors.length) {
        io.out(`\nErrors (${errors.length}):\n`);
        for (const e of errors) io.out(`${fmtIssue(e)}\n`);
      }
      if (warnings.length) {
        io.out(`\nWarnings (${warnings.length}):\n`);
        for (const w of warnings) io.out(`${fmtIssue(w)}\n`);
      }

      const unmappedBlocks = mapping.unmapped.length > 0 && !values['allow-unmapped'];
      const blocked = errors.length > 0 || !matches || unmappedBlocks;
      if (!blocked && values.commit) {
        let target = memory;
        if (useTemp) {
          // Checked in memory so far; the file is created only now.
          memory.discard(proposal.id, { actor: ACTOR });
          target = openMemory({ path: dbPath });
        }
        try {
          if (useTemp) {
            proposal = target.propose(mapping.ops, {
              actor: ACTOR,
              note: `Import from ${path.basename(dir)}`,
            });
            if (!proposal.ok) {
              io.err(
                'cvs: the proposal was rejected by the new database. Nothing was committed.\n',
              );
              return 1;
            }
          }
          const { changeIds } = target.commit(proposal.id, { actor: ACTOR });
          const stored = countStored(readAll(target));
          if (!sameCounts(stored, mapping.mapped)) {
            io.err(
              'cvs: committed, but the stored counts differ from the mapped counts. Check "cvs memory snapshot".\n',
            );
            return 1;
          }
          io.out(`\nCommitted ${changeIds.length} changes as ${ACTOR}.\n`);
          return 0;
        } finally {
          if (target !== memory) target.close();
        }
      }
      if (proposal) memory.discard(proposal.id, { actor: ACTOR });
      if (blocked) {
        const why = errors.length
          ? `${errors.length} errors`
          : !matches
            ? 'the counts differ (this is a bug in cvs; please report it)'
            : `${mapping.unmapped.length} items are not mapped and would be lost from memory (use --allow-unmapped to import anyway)`;
        io.out(`\nNot ready: ${why}.${values.commit ? ' Nothing was committed.' : ''}\n`);
        return 1;
      }
      io.out('\nDry run only: nothing was written. Run again with --commit to import.\n');
      return 0;
    } finally {
      memory.close();
    }
  },
};
