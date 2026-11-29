// `cvs` entry point: parses the command line and dispatches. Exit codes: 0 ok, 1 errors, 2 usage.

import { MemoryError } from '@cv-studio/core/memory';
import { exportCommand } from './commands/export.js';
import { generateCommand } from './commands/generate.js';
import { historyCommand } from './commands/history.js';
import { importCommand } from './commands/import.js';
import { snapshotCommand } from './commands/snapshot.js';
import { CliError, UsageError, parse } from './cli.js';

const TOP_HELP = `cvs: CV Studio command line

Usage: cvs memory <command> [options]
       cvs generate <vacancy file> [options]

Commands:
  memory import <dir>   Map a YAML inventory into memory (dry run unless --commit)
  memory export         Write a read-only YAML + Markdown mirror of memory
  memory snapshot       Print the whole memory as Markdown
  memory history        Print the change history

Run "cvs memory <command> --help" for a command's options.
Exit codes: 0 ok, 1 errors, 2 usage.
`;

const COMMANDS = {
  import: importCommand,
  export: exportCommand,
  snapshot: snapshotCommand,
  history: historyCommand,
};

// io: { out(text), err(text), env } so tests can run the CLI in-process.
export async function run(argv, io) {
  try {
    const [group, name, ...rest] = argv;
    if (group === undefined || group === '--help' || group === '-h' || group === 'help') {
      io.out(TOP_HELP);
      return group === undefined ? 2 : 0;
    }
    if (group === 'generate') {
      const parsed = parse(generateCommand.spec, argv.slice(1));
      if (parsed.values.help) {
        io.out(generateCommand.spec.help);
        return 0;
      }
      return await generateCommand.run(parsed, io);
    }
    if (group !== 'memory') throw new UsageError(`Unknown command "${group}".`);
    if (name === undefined || name === '--help' || name === '-h') {
      io.out(TOP_HELP);
      return name === undefined ? 2 : 0;
    }
    const command = COMMANDS[name];
    if (!command) throw new UsageError(`Unknown command "memory ${name}".`);
    const parsed = parse(command.spec, rest);
    if (parsed.values.help) {
      io.out(command.spec.help);
      return 0;
    }
    return await command.run(parsed, io);
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`cvs: ${e.message}\nRun "cvs memory --help" for usage.\n`);
      return 2;
    }
    if (e instanceof CliError || e instanceof MemoryError) {
      io.err(`cvs: ${e.message}\n`);
      return 1;
    }
    // Expected file system problems (missing, locked or protected files) get no stack trace.
    if (typeof e?.code === 'string' && /^E[A-Z]+$/.test(e.code) && e.syscall) {
      const target = e.path ? ` (${e.path})` : '';
      io.err(`cvs: ${e.code}: cannot ${e.syscall}${target}.\n`);
      return 1;
    }
    throw e;
  }
}
