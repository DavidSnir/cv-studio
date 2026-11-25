import { statSync } from 'node:fs';
import { MemoryError, openMemory, resolveMemoryPath } from '@cv-studio/core/memory';

// Career memory (SQLite) for the inventory graph and its editor. The database is reached only
// through @cv-studio/core/memory. Every change goes propose -> user approval -> commit.
const prefix = '/__cv-preview/memory';
const actor = 'cv-preview';
const maxBody = 256 * 1024;
const maxNodes = 1000;
const maxOperations = 50;
const idPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const proposalPattern = /^[A-Za-z0-9-]{1,64}$/;
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

// Entry and skill IDs are kebab-case, so each contains at least one of these characters.
// The public API has no "list everything" call yet, so we search each character.
const idCharacters = 'abcdefghijklmnopqrstuvwxyz0123456789';

export function memoryExists(path) {
  try {
    return statSync(path).isFile() && statSync(path).size > 0;
  } catch {
    return false;
  }
}

// Open an existing database only. A missing file is never created by reading or proposing.
function withMemory(path, work) {
  if (!memoryExists(path)) {
    throw fail(409, 'no_memory', 'Memory is not imported yet.');
  }
  let memory;
  try {
    memory = openMemory({ path });
    return work(memory);
  } catch (error) {
    throw describe(error);
  } finally {
    try { memory?.close(); } catch { /* already closed */ }
  }
}

const memoryStatus = {
  not_found: 404, proposal_unknown: 404, proposal_not_open: 409, proposal_stale: 409,
  empty_proposal: 400, invalid_note: 400, invalid_actor: 400,
};
// Expose coded, SQL-free module messages; hide anything unexpected behind one uniform message.
function describe(error) {
  if (error?.status) return error;
  if (error instanceof MemoryError && memoryStatus[error.code]) {
    return fail(memoryStatus[error.code], error.code, error.message);
  }
  return fail(500, 'unavailable', 'The memory database could not be used. Reload and try again.');
}

function listIds(memory) {
  const entries = new Set();
  const skills = new Set();
  for (const character of idCharacters) {
    for (const hit of memory.search(character, { limit: 100000 })) {
      if (hit.type === 'entry') entries.add(hit.id);
      else if (hit.type === 'skill') skills.add(hit.id);
    }
  }
  return { entries: [...entries].sort(), skills: [...skills].sort() };
}

// Preferences appear in the snapshot as "- <id> [<scope>]: <rule>"; the record comes from get().
function listPreferences(memory) {
  const preferences = [];
  let inside = false;
  for (const line of memory.snapshot({ includePrivate: true }).split('\n')) {
    if (line.startsWith('## ')) inside = line === '## Preferences';
    else if (inside) {
      const id = /^- ([a-z0-9]+(?:-[a-z0-9]+)*) \[/.exec(line)?.[1];
      const found = id && memory.get(id);
      if (found?.type === 'preference') preferences.push(found.record);
    }
  }
  return preferences;
}

export function buildMemoryGraph(memory) {
  const ids = listIds(memory);
  if (ids.entries.length + ids.skills.length > maxNodes + 1) {
    throw fail(413, 'too_large', 'The memory graph supports up to 1,000 entries and skills.');
  }
  const nodes = [];
  const owner = new Map();
  const rawLinks = [];
  const collect = (links) => { for (const link of links.out) rawLinks.push(link); };
  for (const id of ids.entries) {
    if (id === 'profile') continue; // contact details never enter the graph
    const found = memory.get(id);
    if (found?.type !== 'entry') continue;
    const record = found.record;
    nodes.push({
      id, kind: 'entry', category: record.category, factCount: found.facts.length,
      label: [record.title, record.organization].find((value) => typeof value === 'string' && value.trim()) || id,
      entry: { ...record, extra: record.extra ?? {} },
    });
    collect(found.links);
    for (const fact of found.facts) {
      owner.set(fact.id, id);
      collect(memory.get(fact.id).links);
    }
  }
  for (const id of ids.skills) {
    const found = memory.get(id);
    if (found?.type !== 'skill') continue;
    nodes.push({ id, kind: 'skill', category: 'skills', label: found.record.name || id, entry: found.record });
    collect(found.links);
  }
  if (nodes.length > maxNodes) throw fail(413, 'too_large', 'The memory graph supports up to 1,000 entries and skills.');
  const known = new Set(nodes.map((node) => node.id));
  const edges = new Map();
  for (const link of rawLinks) {
    // A link from or to a fact is drawn on the fact's entry.
    const source = owner.get(link.from_id) ?? link.from_id;
    const target = owner.get(link.to_id) ?? link.to_id;
    if (known.has(source) && known.has(target)) edges.set(`${source}\0${target}\0${link.type}`, { source, target, kind: link.type });
  }
  const { errors, warnings } = memory.validate();
  const issues = [...errors, ...warnings].map((issue) => `${issue.code}: ${issue.message}`);
  return { source: 'memory', nodes, edges: [...edges.values()], preferences: listPreferences(memory), issues };
}

// Used by the inventory endpoint: null when memory is not imported, so the YAML reader runs.
export function createMemoryGraphReader(memoryPath = () => resolveMemoryPath()) {
  return () => {
    const path = typeof memoryPath === 'function' ? memoryPath() : memoryPath;
    if (!memoryExists(path)) return null;
    return withMemory(path, buildMemoryGraph);
  };
}

async function readJson(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) throw fail(415, 'content_type', 'Send JSON from the memory editor.');
  if (Number(request.headers['content-length']) > maxBody) throw fail(413, 'request_limit', 'That change is too large.');
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBody) throw fail(413, 'request_limit', 'That change is too large.');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch { throw fail(400, 'invalid_json', 'Send a JSON object from the memory editor.'); }
}

function onlyKeys(body, allowed) {
  if (Object.keys(body).some((key) => !allowed.includes(key))) throw fail(400, 'option', 'Unsupported option.');
}

export function createMemoryLibrary(memoryPath = () => resolveMemoryPath()) {
  return async (request, response, next) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) return next();
    function send(status, body) {
      if (response.destroyed || response.writableEnded) return;
      response.removeHeader('Access-Control-Allow-Origin');
      response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
      });
      response.end(JSON.stringify(body));
    }
    try {
      let origin;
      try {
        const host = new URL(`http://${request.headers.host}`);
        if (!['127.0.0.1', 'localhost', '[::1]'].includes(host.hostname) || host.username || host.password || host.pathname !== '/') throw new Error();
        origin = host.origin;
      } catch { throw fail(403, 'local_only', 'The memory editor is available on the loopback host only.'); }
      if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress)) throw fail(403, 'local_only', 'Use the memory editor on this computer.');
      if (request.headers['x-cv-studio'] !== 'memory' || request.headers['sec-fetch-site'] === 'cross-site' ||
          (request.headers.origin && request.headers.origin !== origin) ||
          (request.method === 'POST' && request.headers.origin !== origin)) throw fail(403, 'same_origin', 'Open the memory editor from local CV Preview.');
      if (!['GET', 'POST'].includes(request.method)) throw fail(405, 'method', 'Use the memory editor controls.');
      const route = url.pathname.slice(prefix.length);
      const path = typeof memoryPath === 'function' ? memoryPath() : memoryPath;
      if (request.method === 'GET') {
        const id = url.searchParams.get('id');
        if (route !== '/entry' || [...url.searchParams.keys()].some((key) => key !== 'id') || !id || !idPattern.test(id) || id === 'profile') {
          throw fail(route === '/entry' ? 400 : 404, 'route', 'That memory operation is unavailable.');
        }
        const result = withMemory(path, (memory) => {
          const found = memory.get(id);
          if (!found || !['entry', 'skill'].includes(found.type)) throw fail(404, 'not_found', 'That entry was not found.');
          // Sources are not shown here: a source reference may be private.
          return { type: found.type, record: found.record, facts: found.facts ?? [], links: found.links };
        });
        return send(200, result);
      }
      if (!['/propose', '/commit', '/discard'].includes(route) || url.search) throw fail(404, 'route', 'That memory operation is unavailable.');
      const body = await readJson(request);
      if (route === '/propose') {
        onlyKeys(body, ['changes', 'note']);
        if (!Array.isArray(body.changes) || !body.changes.length || body.changes.length > maxOperations) throw fail(400, 'changes', `Send between 1 and ${maxOperations} changes.`);
        if (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 500)) throw fail(400, 'note', 'The note must be text of up to 500 characters.');
        const result = withMemory(path, (memory) => memory.propose(body.changes, { actor, ...(body.note ? { note: body.note } : {}) }));
        return send(result.ok ? 200 : 422, result);
      }
      onlyKeys(body, ['proposal_id']);
      if (typeof body.proposal_id !== 'string' || !proposalPattern.test(body.proposal_id)) throw fail(400, 'proposal', 'Send the proposal to act on.');
      if (route === '/commit') return send(200, withMemory(path, (memory) => memory.commit(body.proposal_id, { actor })));
      withMemory(path, (memory) => memory.discard(body.proposal_id, { actor }));
      send(200, { ok: true });
    } catch (error) {
      const known = describe(error);
      send(known.status, { code: known.code || 'unavailable', error: known.message });
    }
  };
}

export function memoryLibraryPlugin(memoryPath) {
  return {
    name: 'local-memory-library',
    configureServer(server) { server.middlewares.use(createMemoryLibrary(memoryPath)); },
    configurePreviewServer(server) { server.middlewares.use(createMemoryLibrary(memoryPath)); },
  };
}
