#!/usr/bin/env node
// stdio entry point: cv-studio-memory-mcp. Logs go to stderr only; stdout is the MCP channel.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { openMemory, resolveMemoryPath } from '@cv-studio/core/memory';
import { createServer } from './server.js';

const actor = process.env.CV_STUDIO_ACTOR || 'opencode';
let memory;
try {
  memory = openMemory({ path: resolveMemoryPath() });
} catch (e) {
  console.error(`cv-studio-memory-mcp: ${e?.code ?? 'error'}: ${e?.message ?? e}`);
  process.exit(1);
}
const server = createServer({ memory, actor });

let closing = false;
function shutdown(code) {
  if (closing) return;
  closing = true;
  Promise.resolve(server.close())
    .catch(() => {})
    .finally(() => {
      try {
        memory.close();
      } catch {
        // already closed
      }
      process.exit(code);
    });
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => shutdown(0));
process.stdin.on('end', () => shutdown(0));
process.stdin.on('close', () => shutdown(0));

try {
  await server.connect(new StdioServerTransport());
} catch (e) {
  console.error(`cv-studio-memory-mcp: ${e?.code ?? 'error'}: ${e?.message ?? e}`);
  shutdown(1);
}
