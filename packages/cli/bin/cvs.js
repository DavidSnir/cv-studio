#!/usr/bin/env node
// Hide only node:sqlite's ExperimentalWarning; every other warning still prints. The filter must
// be in place before the modules that load node:sqlite, hence the dynamic import.
const emit = process.emitWarning;
process.emitWarning = function (warning, ...args) {
  const type = typeof args[0] === 'string' ? args[0] : args[0]?.type;
  if (type === 'ExperimentalWarning' && /SQLite/i.test(String(warning?.message ?? warning))) return;
  return emit.call(this, warning, ...args);
};

const { run } = await import('../src/main.js');

process.exitCode = await run(process.argv.slice(2), {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  env: process.env,
});
