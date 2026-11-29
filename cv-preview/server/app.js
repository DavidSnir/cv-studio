// The local server `make on` runs: the built UI from dist plus the same API handlers Vite uses in
// development. Cross-cutting checks happen here once; each handler keeps its own CSRF header check.
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveStudioPath, studioExists } from '@cv-studio/core/apps';
import { resolveMemoryPath } from '@cv-studio/core/memory';
import { createInventoryLibrary } from './inventory-library.js';
import { createApplicationLibrary, createApplicationService } from './job-application.js';
import { createJobSearchLibrary, createJobSearchRunner } from './job-search.js';
import { createMemoryGraphReader, createMemoryLibrary, memoryExists } from './memory-library.js';
import { createResumeLibrary } from './resume-library.js';

const previewDirectory = fileURLToPath(new URL('../', import.meta.url));
const rootDirectory = resolve(previewDirectory, '..');
const loopbackHosts = ['127.0.0.1', 'localhost', '[::1]'];
const loopbackAddresses = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.md': 'text/markdown; charset=utf-8',
};

/** The handlers of the running studio and what must be stopped with it. */
export function studioHandlers({ studioPath = resolveStudioPath() } = {}) {
  const applications = createApplicationService(join(previewDirectory, '.local'), { studioPath });
  const jobHub = join(rootDirectory, 'job-hub');
  const search = createJobSearchLibrary(jobHub, { run: createJobSearchRunner(jobHub, { studioPath }) });
  const python = join(jobHub, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  return {
    handlers: [
      createResumeLibrary(join(rootDirectory, 'agent', 'resumes')),
      createInventoryLibrary(join(rootDirectory, 'agent', 'inventory'), { memoryGraph: createMemoryGraphReader() }),
      createMemoryLibrary(),
      search,
      createApplicationLibrary(join(previewDirectory, '.local'), { service: applications }),
    ],
    health: () => ({ memory: memoryExists(resolveMemoryPath()), applications: studioExists(studioPath), job_search: existsSync(python) }),
    async close() {
      search.close();
      await applications.shutdown();
    },
  };
}

function reject(response, status, message) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify({ error: message }));
}

// Refuses anything that is not this computer asking for this computer (DNS rebinding included).
function isLocal(request) {
  if (!loopbackAddresses.includes(request.socket.remoteAddress)) return false;
  try {
    const host = new URL(`http://${request.headers.host}`);
    return loopbackHosts.includes(host.hostname) && !host.username && !host.password && host.pathname === '/';
  } catch {
    return false;
  }
}

function serveFile(root, pathname, request, response) {
  if (!['GET', 'HEAD'].includes(request.method)) return reject(response, 405, 'Method not allowed.');
  let relative;
  try { relative = decodeURIComponent(pathname); } catch { return reject(response, 400, 'Bad path.'); }
  const file = resolve(root, `.${relative === '/' ? '/index.html' : relative}`);
  let info;
  if (file.startsWith(root + sep) && !relative.includes('\0')) {
    try { info = statSync(file); } catch { /* reported as not found */ }
  }
  if (!info?.isFile()) return reject(response, 404, 'Not found.');
  response.writeHead(200, {
    'Content-Type': types[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': info.size,
    // Vite names assets after their content; everything else may change between starts.
    'Cache-Control': relative.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-store',
  });
  if (request.method === 'HEAD') return response.end();
  createReadStream(file).on('error', () => response.destroy()).pipe(response);
}

export function createStudioServer({ dist = join(previewDirectory, 'dist'), handlers = [], health = () => ({}) } = {}) {
  const root = resolve(dist);
  return createServer((request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'no-referrer');
    if (!isLocal(request)) return reject(response, 403, 'CV Studio is available on this computer only.');
    let pathname;
    try { pathname = new URL(request.url, 'http://localhost').pathname; } catch { return reject(response, 400, 'Bad request.'); }
    if (pathname === '/__cv-preview/health') {
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return response.end(JSON.stringify({ ok: true, ...health() }));
    }
    // async, so a handler that throws is answered below instead of crashing the server
    const dispatch = async (index) => {
      const handler = handlers[index];
      if (handler) return handler(request, response, () => dispatch(index + 1));
      if (pathname.startsWith('/__cv-preview/')) return reject(response, 404, 'Unknown operation.');
      return serveFile(root, pathname, request, response);
    };
    dispatch(0).catch((error) => {
      console.error(`Request failed: ${error.message}`);
      if (!response.headersSent) reject(response, 500, 'The request failed.');
      else response.destroy();
    });
  }).on('clientError', (error, socket) => socket.destroy());
}
