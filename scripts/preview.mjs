// Builds the UI and serves it with the API. No Vite server runs.
import { build } from '../cv-preview/node_modules/vite/dist/node/index.js';
import { createStudioServer, studioHandlers } from '../cv-preview/server/app.js';

const port = Number(process.env.CV_STUDIO_PORT) || 5173;
await build({ root: process.cwd(), logLevel: 'warn' });
const studio = studioHandlers();
const server = createStudioServer(studio);
await new Promise((ready, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', ready);
});
process.on('SIGINT', async () => {
  server.close();
  server.closeAllConnections();
  await studio.close().catch((error) => console.error(`Shutdown: ${error.message}`));
  process.exit(0);
});
console.log(`CV Studio: http://127.0.0.1:${port}/`);
