#!/usr/bin/env node
import { parseArgs } from 'node:util';

const help = `Usage: cv-fit <input.md> [options]
       cv-fit --stdin [options]

Check whether a CV's Markdown fits one A4 page, using CV Studio's own renderer and print styles.
Reports pages, how far over (mm, body lines, % of a page), free space if it fits, and the height
of each section so you know where to cut. Nothing is written; the input is read-only.

Options:
      --stdin             Read Markdown from stdin instead of a file
      --style STYLE       editorial (default) or modern
      --spacing SPACING   standard (default) or compact
      --browser BROWSER   auto (default), edge, chrome, or chromium
      --json              Print a JSON result to stdout (errors go to stderr)
  -h, --help              Show this help

Exit codes: 0 = fits on one page; 2 = renders, but longer than one page; 1 = invalid arguments or failure.
`;

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      stdin: { type: 'boolean', default: false },
      style: { type: 'string', default: 'editorial' },
      spacing: { type: 'string', default: 'standard' },
      browser: { type: 'string', default: 'auto' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    process.stdout.write(help);
  } else {
    if (values.stdin ? positionals.length !== 0 : positionals.length !== 1) throw new Error('Provide one input file, or --stdin. Run with --help for usage.');
    const { measureFit, readStdin } = await import('../cli/measure-fit.js');
    const { style, spacing, browser } = values;
    const result = await measureFit({ input: positionals[0], markdown: values.stdin ? await readStdin() : undefined, style, spacing, browser });
    if (values.json) {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    } else {
      const rows = result.sections.map((s) => `  ${s.title}: ${s.mm} mm (~${s.lines} lines)`).join('\n');
      const free = result.fits ? `Free: ~${result.freeLines} lines\n` : '';
      process.stdout.write(`${result.note}\nPages: ${result.pages} · words: ${result.words} · overflow: ${result.overflowMm} mm (${result.overflowPercent}%)\n${free}Sections:\n${rows}\n`);
    }
    process.exitCode = result.fits ? 0 : 2;
  }
} catch (error) {
  process.stderr.write(process.argv.includes('--json') ? `${JSON.stringify({ error: error.message })}\n` : `Error: ${error.message}\n`);
  process.exitCode = 1;
}
