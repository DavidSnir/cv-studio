import { open, readdir, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { parseDocument } from 'yaml';

const maxBytes = 1024 * 1024;
const fail = (status, message) => Object.assign(new Error(message), { status });
const isMapping = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// Parse only inventory data. Never follow supporting-source paths or URLs.
export function buildInventoryGraph(files) {
  const nodes = [];
  const ids = new Map();
  const issues = [];
  for (const { name, text } of files) {
    let entries;
    try {
      const document = parseDocument(text, { uniqueKeys: true });
      if (document.errors.length || document.warnings.length) throw new Error();
      entries = document.toJS({ maxAliasCount: 50 });
      // Keep details JSON-safe, reject recursive aliases, and bound alias expansion.
      const serialized = JSON.stringify(entries);
      if (serialized.length > 5 * maxBytes) throw new Error();
      entries = JSON.parse(serialized);
    } catch {
      issues.push(`${name}: invalid or unsupported YAML; file not shown.`);
      continue;
    }
    if (!Array.isArray(entries)) {
      issues.push(`${name}: expected a list of entries; file not shown.`);
      continue;
    }
    for (const [index, entry] of entries.entries()) {
      if (!isMapping(entry) || typeof entry.id !== 'string' || !entry.id.trim()) {
        issues.push(`${name}: entry ${index + 1} needs a nonempty string id; entry not shown.`);
        continue;
      }
      if (nodes.length >= 1000) throw fail(413, 'The inventory graph supports up to 1,000 entries.');
      const node = {
        id: entry.id,
        label: [entry.title, entry.name, entry.qualification, entry.institution, entry.organization]
          .find((value) => typeof value === 'string' && value.trim()) || entry.id,
        category: name.replace(/\.yaml$/i, ''),
        file: name,
        entry,
      };
      nodes.push(node);
      ids.set(node.id, (ids.get(node.id) || 0) + 1);
    }
  }
  for (const [id, count] of ids) {
    if (count > 1) issues.push(`Duplicate id "${id}": all entries with this id and their links are omitted.`);
  }
  const uniqueNodes = nodes.filter((node) => ids.get(node.id) === 1);
  const index = new Map(uniqueNodes.map((node) => [node.id, node]));
  const edges = [];
  for (const node of uniqueNodes) {
    for (const kind of ['related_ids', 'evidence_ids']) {
      const references = node.entry[kind];
      if (references === undefined) continue;
      if (!Array.isArray(references) || references.some((id) => typeof id !== 'string' || !id.trim())) {
        issues.push(`${node.id}: ${kind} must be a list of nonempty string IDs; links not shown.`);
        continue;
      }
      for (const target of new Set(references)) {
        if (!index.has(target)) {
          issues.push(`${node.id}: ${kind} points to missing or ambiguous id "${target}".`);
        } else {
          edges.push({ source: node.id, target, kind });
        }
      }
    }
  }
  return { nodes: uniqueNodes, edges, issues };
}

// memoryGraph() returns the graph from career memory, or null when memory is not imported yet.
export function createInventoryLibrary(rootDirectory, { memoryGraph } = {}) {
  return async (request, response, next) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname !== '/__cv-preview/inventory') return next();
    function send(status, body) {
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
      if (request.method !== 'GET') throw fail(405, 'Inventory is read-only.');
      if (request.headers['sec-fetch-site'] === 'cross-site' ||
          (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`)) {
        throw fail(403, 'Open inventory from the local CV Preview app.');
      }
      if (url.search) throw fail(400, 'The inventory endpoint does not accept paths or options.');
      const fromMemory = memoryGraph?.(request);
      if (fromMemory) return send(200, fromMemory);
      // A new checkout has no personal inventory yet: show an empty graph, not an error.
      const root = await realpath(rootDirectory).catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
      if (!root) return send(200, { nodes: [], edges: [], issues: [] });
      const files = [];
      let totalBytes = 0;
      for (const entry of (await readdir(root, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name.startsWith('.') || entry.name.toLowerCase() === 'profile.yaml' || !/\.yaml$/i.test(entry.name)) continue;
        // Reject rather than follow category symlinks, including links within the root.
        if (!entry.isFile()) throw fail(403, 'Inventory categories must be regular YAML files, not folders or links.');
        const target = await realpath(join(root, entry.name));
        const path = relative(root, target);
        if (path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)) throw fail(403, 'Inventory files must stay inside agent/inventory.');
        const file = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
        try {
          const info = await file.stat();
          if (!info.isFile()) throw fail(403, 'Inventory categories must be regular YAML files.');
          if (info.size > maxBytes || totalBytes + info.size > 5 * maxBytes) throw fail(413, 'Inventory files must be under 1 MB each and 5 MB in total.');
          // A bounded read also protects against a file growing after stat.
          const buffer = Buffer.alloc(maxBytes + 1);
          let length = 0;
          while (length < buffer.length) {
            const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
            if (!bytesRead) break;
            length += bytesRead;
          }
          totalBytes += length;
          if (length > maxBytes || totalBytes > 5 * maxBytes) throw fail(413, 'Inventory files must be under 1 MB each and 5 MB in total.');
          let text;
          try {
            text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length));
            if (text.includes('\0')) throw new Error();
          } catch { throw fail(400, `${entry.name}: expected UTF-8 YAML text.`); }
          files.push({ name: entry.name, text });
        } finally { await file.close(); }
      }
      send(200, buildInventoryGraph(files));
    } catch (error) {
      const status = error.status || (error.code === 'ENOENT' ? 404 : 500);
      send(status, { error: error.status ? error.message : status === 404 ? 'The inventory folder was not found.' : 'The inventory could not be read.' });
    }
  };
}

export function inventoryLibraryPlugin(rootDirectory, options) {
  return {
    name: 'local-inventory-library',
    configureServer(server) { server.middlewares.use(createInventoryLibrary(rootDirectory, options)); },
    configurePreviewServer(server) { server.middlewares.use(createInventoryLibrary(rootDirectory, options)); },
  };
}
