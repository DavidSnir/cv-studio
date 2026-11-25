import { UsageError, dbPathFrom, openExisting } from '../cli.js';

const help = `Usage: cvs memory history [--id <id>] [--limit <n>] [--db <path>]

Prints the change history, newest first: change number, time, actor, operation, target and
note. Record contents are not printed (history keeps private content).

  --id <id>     Only changes to this entry, fact, skill or preference.
  --limit <n>   How many changes to show (default 50).
  --db <path>   Memory database (default: <CV_STUDIO_DATA or <repo>/data>/memory.sqlite3).
`;

export const historyCommand = {
  spec: {
    options: { id: { type: 'string' }, limit: { type: 'string' }, db: { type: 'string' } },
    positionals: { max: 0 },
    help,
  },
  run({ values }, io) {
    let limit = 50;
    if (values.limit !== undefined) {
      if (!/^[1-9]\d*$/.test(values.limit))
        throw new UsageError('--limit must be a positive integer.');
      limit = Number(values.limit);
    }
    const memory = openExisting(dbPathFrom(values, io.env));
    try {
      const changes = memory.history({ targetId: values.id, limit });
      if (changes.length === 0) io.out('No changes.\n');
      for (const c of changes) {
        const note = c.note ? `  ${c.note}` : '';
        io.out(`#${c.id}  ${c.at}  ${c.actor}  ${c.op}  ${c.target_id}${note}\n`);
      }
    } finally {
      memory.close();
    }
    return 0;
  },
};
