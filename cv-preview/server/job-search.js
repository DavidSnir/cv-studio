import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

const prefix = '/__cv-preview/jobs';
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const configuration = new Set(['SERPER_API_KEY', 'JOBHUB_DATABASE', 'SERPER_COUNTRY', 'SERPER_LANGUAGE',
  'SERPER_REQUEST_INTERVAL', 'JOBHUB_FETCH_INTERVAL', 'JOBHUB_QUERY_TEMPLATES']);

async function environment(directory, studioPath) {
  let values = {};
  try { values = parseEnv(await readFile(join(directory, '.env'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw fail(503, 'configuration', 'Check job-hub/.env locally.'); }
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !configuration.has(key)));
  // Only documented settings can come from .env; never PYTHONPATH, executables, or arbitrary env.
  for (const key of configuration) {
    if (key in process.env) inherited[key] = process.env[key];
    else if (key in values) inherited[key] = values[key];
  }
  // Set only by this server, never by .env or the shell: Job Hub tracks there once the file exists.
  delete inherited.JOBHUB_STUDIO;
  if (studioPath) inherited.JOBHUB_STUDIO = studioPath;
  return { ...inherited, PYTHONUNBUFFERED: '1' };
}

export function createJobSearchRunner(directory, { studioPath = null } = {}) {
  return async (operation, payload, { signal } = {}) => {
    const env = await environment(directory, studioPath);
    if (signal?.aborted) throw fail(409, 'interrupted', 'Search connection closed. Reload saved jobs before retrying.');
    return new Promise((resolve, reject) => {
      const python = join(directory, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
      // Fixed executable/module. A browser request never selects a command, path, or environment.
      const child = spawn(python, ['-m', 'job_hub.preview'], { cwd: directory, env,
        shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      const chunks = [];
      let bytes = 0;
      let settled = false;
      const finish = (error, data) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', interrupt);
        if (error) { child.kill(); reject(error); }
        else resolve(data);
      };
      const interrupt = () => finish(fail(409, 'interrupted', 'Search connection closed. Reload saved jobs before retrying.'));
      const timer = setTimeout(() => finish(fail(504, 'timeout',
        'Search timed out before a final report. Reload saved jobs before retrying.')), ['search', 'boards'].includes(operation) ? 600_000 : 30_000);
      signal?.addEventListener('abort', interrupt, { once: true });
      if (signal?.aborted) interrupt();
      child.on('error', () => finish(fail(503, 'python_missing', 'Run uv sync in job-hub/ to install the local backend.')));
      child.stdout.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > 8_000_000) finish(fail(502, 'response_limit', 'Job data exceeds the response limit. Reload saved jobs.'));
        else if (!settled) chunks.push(chunk);
      });
      child.stdin.on('error', () => {});
      child.once('close', (code) => {
        if (settled) return;
        try {
          if (code !== 0) throw new Error();
          const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (result.ok === true) finish(null, result.data);
          else if (result.ok === false && Number.isInteger(result.status) && result.status >= 400 && result.status <= 599) {
            finish(fail(result.status, result.code || 'backend_error', result.error || 'Job search failed.'));
          } else throw new Error();
        } catch { finish(fail(503, 'python_unavailable', 'Job search could not start. Run uv sync in job-hub/ and retry.')); }
      });
      child.stdin.end(JSON.stringify({ operation, payload }));
    });
  };
}

async function readBody(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 8000) throw fail(413, 'request_limit', 'Job-search options are too large.');
    chunks.push(chunk);
  }
  try {
    const result = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
    return result;
  } catch { throw fail(400, 'invalid_json', 'Send a JSON object from Job search.'); }
}

export function createJobSearchLibrary(directory, { run = createJobSearchRunner(directory) } = {}) {
  let mutating = false;
  let active = 0;
  // A search outlives the request that started it; the page asks for its state until it ends.
  let search = null;
  let stopSearch = null;
  const failure = (error) => ({ code: error.code || 'unavailable',
    error: error.status ? error.message : 'Job search is temporarily unavailable. Reload saved jobs before retrying.' });
  function startSearch(operation, payload) {
    const controller = new AbortController();
    stopSearch = () => controller.abort();
    const current = { id: randomUUID(), state: 'running', started_at: new Date().toISOString() };
    search = current;
    Promise.resolve()
      .then(() => run(operation, payload, { signal: controller.signal }))
      .then((data) => Object.assign(current, { state: 'done', data }),
        (error) => Object.assign(current, { state: 'failed', ...failure(error) }))
      .finally(() => { mutating = false; stopSearch = null; });
    return current;
  }
  async function searchState() {
    if (!search) return { run: null };
    if (search.state !== 'running') return { run: search };
    // Progress is a courtesy: a failed read leaves the run as it is.
    const progress = await run('progress', {}, {}).catch(() => null);
    return { run: search.state === 'running' ? { ...search, progress } : search };
  }
  const library = async (request, response, next) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) return next();
    let counted = false;
    let ownsMutation = false;
    const controller = new AbortController();
    response.once('close', () => { if (!response.writableEnded) controller.abort(); });
    function send(status, body) {
      if (response.destroyed || response.writableEnded) return;
      response.removeHeader('Access-Control-Allow-Origin');
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff' });
      response.end(JSON.stringify(body));
    }
    try {
      let origin;
      try {
        const host = new URL(`http://${request.headers.host}`);
        if (!['127.0.0.1', 'localhost', '[::1]'].includes(host.hostname) || host.username || host.password || host.pathname !== '/') throw new Error();
        origin = host.origin;
      } catch { throw fail(403, 'local_only', 'Job search is available on the loopback host only.'); }
      if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress)) throw fail(403, 'local_only', 'Use Job search on this computer.');
      if (request.headers['x-cv-studio'] !== 'job-search' || request.headers['sec-fetch-site'] === 'cross-site' ||
          (request.headers.origin && request.headers.origin !== origin) ||
          (request.method === 'POST' && request.headers.origin !== origin)) throw fail(403, 'same_origin', 'Open Job search from local CV Preview.');
      if (!['GET', 'POST'].includes(request.method)) throw fail(405, 'method', 'Use the Job search controls.');
      if (active >= 4) throw fail(429, 'busy', 'Job search is busy. Wait for the current request.');
      active += 1; counted = true;
      let operation;
      let payload = {};
      const route = url.pathname.slice(prefix.length);
      if (request.method === 'GET') {
        if (route === '/status' && !url.search) operation = 'status';
        else if (route === '/tracker' && !url.search) operation = 'tracker';
        else if (route === '/run' && !url.search) operation = 'run';
        else if (route === '/funnel') {
          const allowed = new Set(['hours', 'source']);
          if ([...url.searchParams.keys()].some((key) => !allowed.has(key)) || [...allowed].some((key) => url.searchParams.getAll(key).length > 1)) throw fail(400, 'filter', 'Unsupported funnel option.');
          payload = Object.fromEntries(url.searchParams);
          if ('hours' in payload) payload.hours = Number(payload.hours);
          operation = 'funnel';
        }
        else if (route === '/saved') {
          const allowed = new Set(['query', 'company', 'location', 'seniority', 'sort', 'page', 'source']);
          if ([...url.searchParams.keys()].some((key) => !allowed.has(key)) || [...allowed].some((key) => url.searchParams.getAll(key).length > 1)) throw fail(400, 'filter', 'Unsupported saved-job filter.');
          payload = Object.fromEntries(url.searchParams);
          if ('page' in payload) payload.page = Number(payload.page);
          operation = 'saved';
        } else if (/^\/detail\/[a-f0-9]{64}$/.test(route) && !url.search) {
          operation = 'detail'; payload.identity = route.slice('/detail/'.length);
        } else throw fail(404, 'route', 'That job-search operation is unavailable.');
      } else {
        if (!['/search', '/boards', '/remove', '/rename', '/track', '/untrack', '/applications'].includes(route) || url.search) throw fail(404, 'route', 'That job-search operation is unavailable.');
        if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) throw fail(415, 'content_type', 'Send JSON from Job search.');
        if (Number(request.headers['content-length']) > 8000) throw fail(413, 'request_limit', 'Job-search options are too large.');
        payload = await readBody(request);
        operation = route.slice(1);
        const allowed = new Set({ applications: [], remove: ['identity', 'removal_approved'], rename: ['identity', 'title', 'company'], track: ['identity', 'status', 'event_date', 'note'],
          untrack: ['identity', 'event_id'],
          boards: ['keywords', 'location', 'sites', 'results', 'search_approved'] }[operation] || ['keywords', 'country', 'pages', 'max_requests', 'search_approved']);
        if (Object.keys(payload).some((key) => !allowed.has(key))) throw fail(400, 'option', 'Unsupported search option.');
        if (operation === 'remove') {
          if (payload.removal_approved !== true) throw fail(400, 'approval_required', 'Confirm removal of this saved opportunity.');
          if (typeof payload.identity !== 'string' || !/^[a-f0-9]{64}$/.test(payload.identity)) throw fail(400, 'invalid_identity', 'Select a saved job from the list.');
        } else if (operation === 'search' && payload.search_approved !== true) throw fail(400, 'approval_required', 'Approve this credit-using search first.');
        else if (operation === 'boards' && payload.search_approved !== true) throw fail(400, 'approval_required', 'Approve this public search first.');
        // Tracker edits and renames are small independent SQLite writes and may run during a search.
        if (['search', 'boards', 'remove'].includes(operation)) {
          if (mutating) throw fail(409, 'mutation_running', 'A search or removal is already running. Wait before changing saved jobs.');
          mutating = ownsMutation = true;
        }
      }
      if (operation === 'run') return send(200, await searchState());
      if (operation === 'search' || operation === 'boards') {
        ownsMutation = false; // held until the run ends
        return send(202, { run: startSearch(operation, payload) });
      }
      send(200, await run(operation, payload, { signal: controller.signal }));
    } catch (error) {
      send(error.status || 500, failure(error));
    } finally {
      if (ownsMutation) mutating = false;
      if (counted) active -= 1;
    }
  };
  library.close = () => stopSearch?.();
  return library;
}

export function jobSearchPlugin(directory, { studioPath = null } = {}) {
  // Braces matter: Vite calls whatever configureServer returns.
  const configure = (server) => {
    server.middlewares.use(createJobSearchLibrary(directory, { run: createJobSearchRunner(directory, { studioPath }) }));
  };
  return { name: 'local-job-search', configureServer: configure, configurePreviewServer: configure };
}
