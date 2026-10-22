#!/usr/bin/env node
import { parseArgs } from 'node:util';

const help = `Usage: cv-to-pdf <input.md> --output <output.pdf> [options]

Render Markdown using CV Studio's shared CV renderer and A4 print styles.
No window, print dialog, app server, or running editor is required.
Paths are relative to your current working directory. Parent output folders are created.

Options:
  -o, --output PATH       Required PDF destination
      --style STYLE       editorial (default) or modern
      --spacing SPACING   standard (default) or compact
      --browser BROWSER   auto (default), edge, chrome, or chromium
      --overwrite         Explicitly allow replacing an existing PDF
      --json              Print a JSON result to stdout (errors go to stderr)
  -h, --help              Show this help

Exit codes: 0 = success; 1 = invalid arguments or export failure.
Input files are read-only. Existing PDFs are preserved unless --overwrite is set.
`;

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      output: { type: 'string', short: 'o' },
      style: { type: 'string', default: 'editorial' },
      spacing: { type: 'string', default: 'standard' },
      browser: { type: 'string', default: 'auto' },
      overwrite: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    process.stdout.write(help);
  } else {
    if (positionals.length !== 1 || !values.output) throw new Error('Provide one input file and --output PDF path. Run with --help for usage.');
    const { exportPdf } = await import('../cli/export-pdf.js');
    const result = await exportPdf({ input: positionals[0], ...values });
    process.stdout.write(values.json ? `${JSON.stringify(result)}\n` : `PDF saved: ${result.output}\n`);
  }
} catch (error) {
  process.stderr.write(process.argv.includes('--json') ? `${JSON.stringify({ error: error.message })}\n` : `Error: ${error.message}\n`);
  process.exitCode = 1;
}
