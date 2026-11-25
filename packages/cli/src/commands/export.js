import path from 'node:path';
import { buildExport, writeExport } from '../export.js';
import { dbPathFrom, openExisting } from '../cli.js';
import { readAll } from '../store.js';

const help = `Usage: cvs memory export [--out <dir>] [--db <path>]

Writes a read-only mirror of memory: one YAML file per category in the shape "cvs memory import"
reads, plus memory.md (the full snapshot, private items included). Every file starts with a
comment saying it is generated and must not be edited. Edits are overwritten and never imported.

  --out <dir>  Target folder (default: <data folder>/export/). Earlier generated files that
               are no longer part of the export are removed; other files are left alone.
  --db <path>  Memory database (default: <CV_STUDIO_DATA or <repo>/data>/memory.sqlite3).

The mirror contains private data. Keep it inside the git-ignored data folder.
`;

export const exportCommand = {
  spec: {
    options: { out: { type: 'string' }, db: { type: 'string' } },
    positionals: { max: 0 },
    help,
  },
  run({ values }, io) {
    const dbPath = dbPathFrom(values, io.env);
    const outDir = path.resolve(values.out ?? path.join(path.dirname(dbPath), 'export'));
    const memory = openExisting(dbPath);
    let built;
    let snapshot;
    try {
      built = buildExport(readAll(memory));
      snapshot = memory.snapshot({ includePrivate: true });
    } finally {
      memory.close();
    }
    const written = writeExport(outDir, { files: built.files, snapshot });
    for (const w of new Set(built.warnings)) io.err(`warning: ${w}\n`);
    io.out(`Wrote ${written.length} files to ${outDir}\n`);
    for (const name of written) io.out(`  ${name}\n`);
    return 0;
  },
};
