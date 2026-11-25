import { dbPathFrom, openExisting } from '../cli.js';

const help = `Usage: cvs memory snapshot [--public] [--db <path>]

Prints the whole memory as Markdown, as the model reads it.

  --public     Leave out private entries, facts, sources and skills.
  --db <path>  Memory database (default: <CV_STUDIO_DATA or <repo>/data>/memory.sqlite3).
`;

export const snapshotCommand = {
  spec: {
    options: { public: { type: 'boolean' }, db: { type: 'string' } },
    positionals: { max: 0 },
    help,
  },
  run({ values }, io) {
    const memory = openExisting(dbPathFrom(values, io.env));
    try {
      const text = memory.snapshot({ includePrivate: !values.public });
      io.out(text.endsWith('\n') ? text : `${text}\n`);
    } finally {
      memory.close();
    }
    return 0;
  },
};
