import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { studioExists, withStudio } from '@cv-studio/core/apps';
import { applicationError as fail, comeetPosting, openComeetForm } from './comeet-form.js';

const prefix = '/__cv-preview/applications';
export const maxPdfBytes = 5 * 1024 * 1024;
const maxBodyBytes = 7_100_000;
const terminal = new Set(['submitted', 'validation_failed', 'cancelled']);
const digest = (value) => createHash('sha256').update(value).digest('hex');

export function validateApplication(schema, answers, pdf) {
  if (schema.unsupported.length) throw fail(422, 'This form has unsupported controls. Complete it manually on Comeet.');
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) throw fail(400, 'Supply the reviewed form answers.');
  const fields = schema.fields.filter((field) => field.kind !== 'file');
  if (Object.keys(answers).length !== fields.length || Object.keys(answers).some((id) => !fields.some((field) => field.id === id))) throw fail(400, 'The reviewed answers do not match this form.');
  for (const field of fields) {
    const value = answers[field.id];
    if (field.kind === 'checkbox') {
      if (typeof value !== 'boolean' || (field.required && !value)) throw fail(400, `Choose the required option: ${field.label}`);
    } else {
      if (typeof value !== 'string' || value.length > (field.maxLength || 10000) || value.includes('\0') || (field.required && !value.trim())) throw fail(400, `Check the required answer: ${field.label}`);
      if (['select', 'radio'].includes(field.kind) && value && !field.options.some((option) => option.id === value && !option.disabled)) throw fail(400, `Choose a published option: ${field.label}`);
      if (field.kind === 'email' && value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw fail(400, 'Check the email address.');
      if (field.kind === 'tel' && value && !/^\+[\d ()-]{7,24}$/.test(value)) throw fail(400, 'Use an international phone number starting with + and its country code.');
    }
  }
  if (!pdf || typeof pdf.name !== 'string' || pdf.name.length > 150 || !/^[\p{L}\p{N} _().-]+\.pdf$/iu.test(pdf.name) ||
      typeof pdf.base64 !== 'string' || pdf.base64.length > Math.ceil(maxPdfBytes / 3) * 4 ||
      pdf.base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(pdf.base64)) throw fail(400, 'Choose a PDF under 5 MB with a simple .pdf filename.');
  const buffer = Buffer.from(pdf.base64, 'base64');
  if (buffer.length < 10 || buffer.length > maxPdfBytes || buffer.subarray(0, 5).toString() !== '%PDF-' || !buffer.subarray(-1024).includes(Buffer.from('%%EOF'))) throw fail(400, 'The selected file does not look like a complete PDF under 5 MB.');
  return { name: pdf.name, buffer };
}

// Only attempt metadata is durable. Never persist answers, PDF bytes, filenames, cookies, or iframe tokens.
export function createAttemptStore(directory, { studioPath = null } = {}) {
  const pathFor = (key) => {
    if (!/^[a-f0-9]{64}$/.test(key)) throw fail(500, 'Invalid local attempt identity.');
    return join(directory, `application-attempt-${key}.json`);
  };
  async function read(key) {
    try {
      const raw = await readFile(pathFor(key), 'utf8');
      if (raw.length > 10000) throw new Error();
      const row = JSON.parse(raw);
      if (!row || row.key !== key || !['unknown', 'submitted'].includes(row.state) || typeof row.id !== 'string') throw new Error();
      return row;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw fail(503, 'The local application-attempt record is unavailable. Resolve it before submitting; do not retry an uncertain application.');
    }
  }
  // Once migrated, attempts are also rows in studio.sqlite3, shared with the tracker. The file stays:
  // either one blocks a second submission, even if this version of CV Studio is rolled back.
  function inStudio(work) {
    if (!studioExists(studioPath)) return null;
    try {
      return withStudio(studioPath, work);
    } catch (error) {
      if (error.status) throw error;
      throw fail(503, 'The application database is unavailable. Resolve it before submitting; do not retry an uncertain application.');
    }
  }
  const other = () => fail(409, 'Another attempt owns this application. Do not resubmit.');
  return {
    async find(key) {
      const file = await read(key);
      if (file?.state === 'submitted') return file;
      const row = inStudio((studio) => studio.findSubmission(key));
      if (!row) return file;
      return { key, id: row.attempt_id, url: row.url, state: row.state === 'submitted' ? 'submitted' : 'unknown' };
    },
    async save(record) {
      const { key, id: attempt_id, url, state } = record;
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const path = pathFor(key);
      if (state === 'unknown') {
        inStudio((studio) => { if (!studio.reserveSubmission({ key, attempt_id, url })) throw other(); });
        // Atomic reservation also prevents two local server processes from sending this job at once.
        await writeFile(path, JSON.stringify(record), { flag: 'wx', mode: 0o600, flush: true });
        return;
      }
      const previous = await read(key);
      if (!previous || previous.id !== attempt_id) throw other();
      const temporary = join(directory, `application-attempts-${randomUUID()}.tmp`);
      await writeFile(temporary, JSON.stringify(record), { flag: 'wx', mode: 0o600, flush: true });
      await rename(temporary, path);
      // The confirmation is now durable. A database problem must not turn it back into "unknown".
      try {
        inStudio((studio) => studio.transaction(() => markSubmitted(studio, record)));
      } catch (error) {
        console.warn(`The submission is recorded, but the application database was not updated: ${error.message}`);
      }
    },
  };
}

function markSubmitted(studio, { key, id: attempt_id, url, at }) {
  if (!studio.findSubmission(key)) studio.reserveSubmission({ key, attempt_id, url });
  studio.finishSubmission({ key, attempt_id, state: 'submitted' });
  const job = studio.findJobByUrl(url);
  if (!job) return;
  const id = studio.ensureApplication({ job_identity: job.identity, company: job.company, role: job.title });
  if (!studio.events(id).some((e) => e.status === 'applied')) {
    studio.addEvent(id, { status: 'applied', at: at.slice(0, 10), note: 'Submitted from CV Studio', source: 'application' });
  }
}

export function createApplicationService(directory, { open = openComeetForm, studioPath = null, store = createAttemptStore(directory, { studioPath }), ttl = 15 * 60_000 } = {}) {
  let session = null;
  let busy = false;
  let expiry;
  function expire() {
    expiry = setTimeout(() => { if (busy) expire(); else close(); }, ttl); expiry.unref();
  }
  const publicSession = () => session && ({ id: session.id, url: session.posting.url, company: session.form.company,
    title: session.form.title, schema: session.form.schema, state: session.state, message: session.message || '' });
  async function close() {
    clearTimeout(expiry);
    const current = session;
    session = null;
    if (current) await current.form.close().catch(() => {});
  }
  async function refresh() {
    const held = session;
    if (!held || terminal.has(held.state)) return;
    const result = await held.form.status();
    held.state = result.state;
    held.message = result.message;
    if (held.sent && held.state === 'submitted') {
      await store.save({ key: held.key, url: held.posting.url, id: held.id, state: 'submitted', at: new Date().toISOString() });
      await held.form.close().catch(() => {});
    }
    if (held.state === 'validation_failed') await held.form.close().catch(() => {});
  }
  // For stopping the server: give a running submission time to be confirmed and recorded first.
  async function shutdown(patience = 15_000) {
    const deadline = Date.now() + patience;
    while (busy && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    await close();
  }
  return {
    close,
    shutdown,
    async run(operation, payload) {
      if (busy) throw fail(409, 'An application operation is running. Wait; nothing will be retried automatically.');
      busy = true;
      try {
        if (operation === 'active') { await refresh(); return { session: publicSession() }; }
        if (operation === 'start') {
          if (session) throw fail(409, 'Close the current application before starting another.');
          const posting = comeetPosting(payload.url);
          const key = digest(`${posting.companyId}/${posting.positionId}`);
          const previous = await store.find(key);
          if (previous) throw fail(409, `A previous attempt for this job is ${previous.state}. Verify it with the employer before applying manually; CV Studio will not resubmit it.`);
          const id = randomUUID();
          const current = { id, key, posting, state: 'ready', sent: false };
          const form = await open(posting, { beforeSend: async () => {
            // This record is committed BEFORE allowing the single outbound application request.
            await store.save({ key, url: posting.url, id, state: 'unknown', at: new Date().toISOString() });
            current.sent = true;
          } });
          Object.assign(current, { form }); session = current;
          expire();
          return { session: publicSession() };
        }
        if (!session || payload.id !== session.id) throw fail(409, 'This application session expired. Check any previous attempt before starting again.');
        if (operation === 'cancel') { await close(); return { session: null }; }
        if (operation !== 'submit') throw fail(404, 'Unknown application operation.');
        if (payload.submission_approved !== true) throw fail(400, 'Explicitly approve the reviewed answers, PDF upload, and application submission.');
        if (session.state !== 'ready') throw fail(409, 'This application was already authorized. Check its status; do not submit it again.');
        const held = session;
        const pdf = validateApplication(held.form.schema, payload.answers, payload.pdf);
        held.state = 'submitting';
        try {
          const result = await held.form.submit(payload.answers, pdf);
          held.state = result.state; held.message = result.message;
          // Persist confirmation before exposing it, even when the first status was already terminal.
          if (held.state === 'submitted' && held.sent) {
            await store.save({ key: held.key, url: held.posting.url, id: held.id, state: 'submitted', at: new Date().toISOString() });
            await held.form.close().catch(() => {});
          } else if (held.state === 'validation_failed') await held.form.close().catch(() => {});
          else await refresh();
        } catch {
          held.state = held.sent ? 'unknown' : 'validation_failed';
          held.message = held.sent ? 'The outcome is unknown. Do not resubmit; verify directly with the employer.' : 'The form changed, failed validation, or could not be completed. Close it and review the posting manually.';
          if (!held.sent) await held.form.close().catch(() => {});
        } finally { pdf.buffer.fill(0); }
        return { session: publicSession() };
      } finally { busy = false; }
    },
  };
}

async function body(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > maxBodyBytes) throw fail(413, 'Application data is too large. Choose a PDF under 5 MB.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw fail(400, 'Send application data from CV Studio.'); }
}

export function createApplicationLibrary(directory, { service = createApplicationService(directory) } = {}) {
  let active = 0;
  return async (request, response, next) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) return next();
    let counted = false;
    const send = (status, result) => {
      if (response.destroyed || response.writableEnded) return;
      response.removeHeader('Access-Control-Allow-Origin');
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
        'Cross-Origin-Resource-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff' });
      response.end(JSON.stringify(result));
    };
    try {
      let origin;
      try {
        const host = new URL(`http://${request.headers.host}`);
        if (!['127.0.0.1', 'localhost', '[::1]'].includes(host.hostname) || host.username || host.password || host.pathname !== '/') throw new Error();
        origin = host.origin;
      } catch { throw fail(403, 'Applications require the local loopback server.'); }
      if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress) ||
          request.headers['x-cv-studio'] !== 'job-application' || request.headers['sec-fetch-site'] === 'cross-site' ||
          (request.headers.origin && request.headers.origin !== origin) ||
          (request.method === 'POST' && request.headers.origin !== origin)) throw fail(403, 'Open applications from local CV Studio.');
      if (active >= 2) throw fail(429, 'Application controls are busy. Wait, then check status; do not resubmit.');
      active += 1; counted = true;
      const route = url.pathname.slice(prefix.length);
      let payload = {};
      let operation;
      if (url.search) throw fail(400, 'Application routes do not accept query parameters.');
      if (request.method === 'GET' && route === '/active') operation = 'active';
      else if (request.method === 'POST' && ['/start', '/submit', '/cancel'].includes(route)) {
        operation = route.slice(1);
        if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) throw fail(415, 'Use the application controls to send JSON.');
        if (Number(request.headers['content-length']) > maxBodyBytes) throw fail(413, 'Application data is too large.');
        payload = await body(request);
        const allowed = operation === 'start' ? ['url'] : operation === 'cancel' ? ['id'] : ['id', 'answers', 'pdf', 'submission_approved'];
        if (Object.keys(payload).some((key) => !allowed.includes(key))) throw fail(400, 'Unsupported application option.');
      } else throw fail(404, 'That application operation is unavailable.');
      // Disconnect does not cancel or retry a side-effecting submission. Query /active to reconcile.
      send(200, await service.run(operation, payload));
    } catch (error) { send(error.status || 500, { error: error.status ? error.message : 'Application operation failed. Check status before retrying; do not resubmit an uncertain application.' }); }
    finally { if (counted) active -= 1; }
  };
}

export function jobApplicationPlugin(directory, { studioPath = null } = {}) {
  function configure(server) {
    const service = createApplicationService(directory, { studioPath });
    server.middlewares.use(createApplicationLibrary(directory, { service }));
    server.httpServer?.once('close', () => service.shutdown());
  }
  return { name: 'local-job-application', configureServer: configure, configurePreviewServer: configure };
}
