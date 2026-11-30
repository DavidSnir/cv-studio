import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importAttempts, importJobHub, importResumes, importTelegram, openStudio, resolveStudioPath } from '@cv-studio/core/apps';
import { CliError } from '../cli.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

const help = `Usage: cvs apps import [--commit [--replace]] [options]

Builds studio.sqlite3 from the application history of Job Hub, the Telegram bot, the resume folders
and CV Preview's attempt files. The sources are only read. Without --commit it imports into a temporary
database, prints the counts and discards it.

  --jobhub <db>     Job Hub database (default job-hub/data/jobs.sqlite3)
  --telegram <db>   Telegram state database (default telegram/.local/telegram.sqlite3)
  --attempts <dir>  Attempt files (default cv-preview/.local)
  --resumes <dir>   Resume version folders (default agent/resumes)
  --db <path>       Target database (default <CV_STUDIO_DATA or data>/studio.sqlite3)
  --commit          Write the target database
  --replace         Rebuild an existing target; the old one is kept beside it. Stop the studio first.
                    Only for the switch-over: once the apps use the database, this loses their changes.
`;

// Moves a database with its companions, so each set stays openable.
function move(from, to) {
  for (const suffix of ['', '-wal', '-shm']) {
    if (fs.existsSync(from + suffix)) fs.renameSync(from + suffix, to + suffix);
  }
}

export const appsImportCommand = {
  spec: {
    options: {
      jobhub: { type: 'string' }, telegram: { type: 'string' }, attempts: { type: 'string' }, resumes: { type: 'string' }, db: { type: 'string' },
      commit: { type: 'boolean' }, replace: { type: 'boolean' },
    },
    positionals: { max: 0 },
    help,
  },
  run({ values }, io) {
    const sources = [
      ['Job Hub', values.jobhub ?? path.join(REPO_ROOT, 'job-hub', 'data', 'jobs.sqlite3'), importJobHub],
      ['Telegram', values.telegram ?? path.join(REPO_ROOT, 'telegram', '.local', 'telegram.sqlite3'), importTelegram],
      // after Telegram, so its slugs already name the applications
      ['Resumes', values.resumes ?? path.join(REPO_ROOT, 'agent', 'resumes'), importResumes],
      ['Attempts', values.attempts ?? path.join(REPO_ROOT, 'cv-preview', '.local'), importAttempts],
    ];
    const target = path.resolve(values.db ?? resolveStudioPath(io.env));
    if (values.commit && !values.replace && fs.existsSync(target)) {
      throw new CliError(`${target} already exists. Use --replace to rebuild it (see --help).`);
    }
    // Built aside and moved into place only when every source was read.
    if (values.commit) fs.mkdirSync(path.dirname(target), { recursive: true });
    const scratch = fs.mkdtempSync(path.join(values.commit ? path.dirname(target) : os.tmpdir(), '.cvs-apps-'));
    const building = path.join(scratch, 'studio.sqlite3');
    try {
      const studio = openStudio({ path: building });
      try {
        for (const [name, source, load] of sources) {
          if (!fs.existsSync(source)) {
            io.out(`${name}: not found, skipped.\n`);
            continue;
          }
          try { load(studio, source); } catch (error) { throw new CliError(`${name}: ${error.message}`); }
          io.out(`${name}: read.\n`);
        }
        io.out(`${Object.entries(studio.counts()).map(([k, v]) => `  ${k}: ${v}`).join('\n')}\n`);
      } finally {
        studio.close();
      }
      if (!values.commit) {
        io.out('Dry run only: nothing was written. Repeat with --commit.\n');
        return 0;
      }
      if (fs.existsSync(target)) {
        const kept = `${target}.old-${new Date().toISOString().replace(/[:.]/g, '-')}`;
        try { move(target, kept); } catch { throw new CliError(`${target} is in use. Stop the studio and repeat.`); }
        io.out(`Previous database kept as ${kept}\n`);
      }
      move(building, target);
      io.out(`Written: ${target}\n`);
      return 0;
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  },
};
