import { open, readdir, readFile, realpath, rename, stat, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const endpoint = '/__cv-preview/resumes';
const textFile = /\.(md|markdown|txt)$/i;
const maxBytes = 1024 * 1024;

function revision(content) {
  return createHash('sha256').update(content).digest('hex');
}

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        chunks = [];
        reject(fail(413, 'Save a document under 1 MB.'));
      } else {
        chunks.push(chunk);
      }
    });
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

async function checkRevision(target, expectedRevision) {
  const current = await readFile(target);
  if (revision(current) !== expectedRevision) {
    throw fail(409, 'The original file changed outside this editor. Reopen it or download your edits before saving.');
  }
}

async function replaceFile(target, content, expectedRevision, mode) {
  await checkRevision(target, expectedRevision);
  const temporary = join(dirname(target), `.cv-preview-${randomUUID()}.tmp`);
  let created = false;
  try {
    const file = await open(temporary, 'wx', mode);
    created = true;
    try {
      await file.writeFile(content);
      await file.sync();
    } finally {
      await file.close();
    }
    // Commit only a fully written file; a failed write leaves the original untouched.
    await checkRevision(target, expectedRevision);
    await rename(temporary, target);
  } finally {
    if (created) await unlink(temporary).catch(() => {});
  }
}

// Each application folder with the versions that hold a resume.md, newest first.
async function index(root) {
  const folders = async (directory) => (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'));
  return Promise.all((await folders(root)).map(async ({ name: slug }) => {
    const versions = await Promise.all((await folders(join(root, slug)))
      .filter((entry) => /^v\d+$/.test(entry.name))
      .sort((a, b) => Number(b.name.slice(1)) - Number(a.name.slice(1)))
      .map(async ({ name }) => {
        const found = await stat(join(root, slug, name, 'resume.md')).then((info) => info.isFile(), () => false);
        return found ? { name, path: `${slug}/${name}/resume.md` } : null;
      }));
    return { slug, versions: versions.filter(Boolean) };
  }));
}

// Access one configured folder; saving replaces only an existing, revision-matched file.
export function createResumeLibrary(rootDirectory) {
  const writes = new Map();
  return async function resumeLibrary(request, response, next) {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname !== endpoint) return next();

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
      if (!['GET', 'PUT'].includes(request.method)) throw fail(405, 'Only opening and saving existing documents is supported.');
      if (request.headers['sec-fetch-site'] === 'cross-site' ||
          (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`)) {
        throw fail(403, 'Open this folder from the local CV Preview app.');
      }
      if (request.method === 'PUT' && request.headers.origin !== `http://${request.headers.host}`) {
        throw fail(403, 'Save documents from the local CV Preview app.');
      }

      const path = url.searchParams.get('path') || '';
      const segments = path ? path.split('/') : [];
      if (segments.some((segment) => !segment || segment.startsWith('.') || /[\\:\0]/u.test(segment))) {
        throw fail(403, 'Choose a file inside agent/resumes.');
      }

      // A new checkout has no resumes yet: the root lists as an empty folder.
      const root = await realpath(rootDirectory).catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
      if (!root) {
        if (request.method === 'GET' && url.searchParams.has('index')) return send(200, { kind: 'index', resumes: [] });
        if (request.method === 'GET' && !path) return send(200, { kind: 'directory', path, entries: [] });
        throw fail(404, 'This file or folder no longer exists.');
      }
      if (request.method === 'GET' && url.searchParams.has('index')) {
        return send(200, { kind: 'index', resumes: root ? await index(root) : [] });
      }
      const target = await realpath(resolve(root, ...segments));
      const relativePath = relative(root, target);
      // Check real paths too, so symlinks and Windows junctions cannot escape the root.
      if (relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
        throw fail(403, 'Choose a file inside agent/resumes.');
      }

      const info = await stat(target);
      if (request.method === 'PUT') {
        if (!info.isFile() || !textFile.test(target)) throw fail(403, 'Save an existing Markdown or text document.');
        if (!/^text\/plain(?:;|$)/i.test(request.headers['content-type'] || '')) throw fail(415, 'Save plain text only.');
        const expected = /^"([a-f0-9]{64})"$/.exec(request.headers['if-match'] || '')?.[1];
        if (!expected) throw fail(428, 'Reopen this document before saving it.');
        const content = await readBody(request);
        if (content.includes(0)) throw fail(400, 'Save a UTF-8 text document.');
        try { new TextDecoder('utf-8', { fatal: true }).decode(content); }
        catch { throw fail(400, 'Save a UTF-8 text document.'); }

        // Serialize this app's writes so two tabs cannot both overwrite the same revision.
        const previous = writes.get(target) || Promise.resolve();
        const writing = previous.catch(() => {}).then(() => replaceFile(target, content, expected, info.mode));
        writes.set(target, writing);
        try { await writing; }
        finally { if (writes.get(target) === writing) writes.delete(target); }
        send(200, { kind: 'saved', revision: revision(content) });
      } else if (info.isDirectory()) {
        const entries = (await readdir(target, { withFileTypes: true }))
          .filter((entry) => !entry.name.startsWith('.') && !entry.isSymbolicLink() &&
            (entry.isDirectory() || (entry.isFile() && textFile.test(entry.name))))
          .map((entry) => ({ name: entry.name, kind: entry.isDirectory() ? 'directory' : 'file' }))
          .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, 'en', { numeric: true }) : a.kind === 'directory' ? -1 : 1));
        send(200, { kind: 'directory', path, entries });
      } else if (info.isFile() && textFile.test(target)) {
        if (info.size > maxBytes) throw fail(413, 'Choose a document under 1 MB.');
        const content = await readFile(target);
        if (content.length > maxBytes) throw fail(413, 'Choose a document under 1 MB.');
        if (content.includes(0)) throw fail(400, 'This file is not a UTF-8 text document.');
        send(200, { kind: 'file', name: basename(target), text: content.toString('utf8'), revision: revision(content) });
      } else {
        throw fail(403, 'Choose a Markdown or text document.');
      }
    } catch (error) {
      const status = error.status || (['ENOENT', 'ENOTDIR'].includes(error.code) ? 404 : 500);
      send(status, { error: error.status ? error.message : status === 404 ? 'This file or folder no longer exists.' : request.method === 'PUT' ? 'The document could not be saved. Your edits are still in the editor.' : 'The resume folder could not be read.' });
    }
  };
}

export function resumeLibraryPlugin(rootDirectory) {
  return {
    name: 'local-resume-library',
    configureServer(server) { server.middlewares.use(createResumeLibrary(rootDirectory)); },
    configurePreviewServer(server) { server.middlewares.use(createResumeLibrary(rootDirectory)); },
  };
}
