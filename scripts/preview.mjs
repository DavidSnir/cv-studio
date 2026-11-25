import { createServer } from '../cv-preview/node_modules/vite/dist/node/index.js';

const server = await createServer({
  root: process.cwd(),
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
});
process.on('SIGINT', () => {
  void server.close().then(() => process.exit(0));
});
await server.listen();
server.printUrls();
