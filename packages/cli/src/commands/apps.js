import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importAttempts, importJobHub, importTelegram, openStudio, resolveStudioPath } from '@cv-studio/core/apps';
import { CliError } from '../cli.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

const help = `Usage: cvs apps import [--commit] [options]

Copies the application history of Job Hub, the Telegram bot and CV Preview's attempt files into
studio.sqlite3. The sources are only read. Without --commit it imports into a temporary database,
prints the counts and discards it.

  --jobhub <db>     Job Hub database (default job-hub/data/jobs.sqlite3)
  --telegram <db>   Telegram state database (default telegram/.local/telegram.sqlite3)
  --attempts <dir>  Attempt files (default cv-preview/.local)
  --db <path>       Target database (default <CV_STUDIO_DATA or data>/studio.sqlite3)
  --commit          Write the target database
`;

export const appsImportCommand = {
  spec: {
    options: {
      jobhub: { type: 'string' }, telegram: { type: 'string' }, attempts: { type: 'string' }, db: { type: 'string' },
      commit: { type: 'boolean' },
    },
    positionals: { max: 0 },
    help,
  },
  run({ values }, io) {
    const sources = [
      ['Job Hub', values.jobhub ?? path.join(REPO_ROOT, 'job-hub', 'data', 'jobs.sqlite3'), importJobHub],
      ['Telegram', values.telegram ?? path.join(REPO_ROOT, 'telegram', '.local', 'telegram.sqlite3'), importTelegram],
      ['Attempts', values.attempts ?? path.join(REPO_ROOT, 'cv-preview', '.local'), importAttempts],
    ];
    const scratch = values.commit ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'cvs-apps-'));
    const target = scratch ? path.join(scratch, 'studio.sqlite3') : path.resolve(values.db ?? resolveStudioPath(io.env));
    try {
      const studio = openStudio({ path: target });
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
      io.out(values.commit ? `Written: ${target}\n` : 'Dry run only: nothing was written. Repeat with --commit.\n');
      return 0;
    } finally {
      if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
    }
  },
};
