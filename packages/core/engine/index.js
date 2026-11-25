import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

const MESSAGES = {
  quota: 'The model provider reported a usage or rate limit.',
  auth: 'The model provider denied access.',
  unavailable: 'OpenCode is not reachable.',
  timeout: 'The model call timed out.',
  aborted: 'The model call was aborted.',
  invalid_output: 'The model did not return a valid JSON object for the expected schema.',
  model_error: 'The model call failed.',
};

export class EngineError extends Error {
  constructor(code, details) {
    super(MESSAGES[code] ?? MESSAGES.model_error);
    this.name = 'EngineError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export function parseModelRef(value) {
  if (!value) return null;
  const [reference, variant] = String(value).split('#', 2);
  const slash = reference.indexOf('/');
  if (slash < 1 || slash === reference.length - 1) throw new Error('Model must use provider/model[#variant].');
  return { providerID: reference.slice(0, slash), id: reference.slice(slash + 1), ...(variant ? { variant } : {}) };
}

function formatModel(model) {
  return model ? `${model.providerID}/${model.id}${model.variant ? `#${model.variant}` : ''}` : null;
}

export function extractJson(text) {
  const trimmed = String(text ?? '').trim();
  const candidates = [trimmed];
  const fences = [...trimmed.matchAll(/```json\s*([\s\S]*?)```/gi)];
  if (fences.length === 1) candidates.push(fences[0][1].trim());
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first !== -1 && last > first) candidates.push(trimmed.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate);
      if (value && typeof value === 'object' && !Array.isArray(value)) return { value };
    } catch {}
  }
  return null;
}

// Issue messages must never echo model output: zod names unknown keys, so those are replaced.
function flattenIssues(error) {
  return error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.code === 'unrecognized_keys' ? 'Unrecognized keys.' : issue.message,
  }));
}

function issueText(issues) {
  return issues.map((i) => `${i.path || '(root)'}: ${i.message}`).join('\n').slice(0, 2048);
}

function systemText(system, schema) {
  return [
    system,
    '',
    'Reply with exactly one JSON object. No prose, no code fences.',
    'It must match this JSON Schema:',
    JSON.stringify(z.toJSONSchema(schema)),
  ].join('\n');
}

function mapError(error) {
  if (error instanceof EngineError) return error;
  const type = error?.type ?? error?.error?.type;
  const status = error?.status ?? error?.error?.status;
  const retry = error?.retryAfterMs ?? error?.error?.retryAfterMs;
  if (type === 'provider.free-limit' || status === 429) {
    return new EngineError('quota', retry === undefined ? undefined : { retryAfterMs: retry });
  }
  if (status === 401 || status === 403) return new EngineError('auth');
  if (status !== undefined || type !== undefined) return new EngineError('model_error');
  return new EngineError('unavailable');
}

function withStep(error, name) {
  if (name) error.details = { ...error.details, step: name };
  return error;
}

// Shared loop: `ask(text, attempt)` returns the raw reply text for one model call.
// `repairTurn({ base, lastReply, issues })` builds the next turn from the first turn's text.
async function runLoop({ ask, repairTurn, system, prompt, schema, maxRepairs, signal, started }) {
  const base = `<system>\n${systemText(system, schema)}\n</system>\n<input>\n${prompt}\n</input>`;
  let text = base;
  let issues = [];
  let lastReply = '';
  let attempts = 0;
  for (let n = 0; n <= maxRepairs; n += 1) {
    if (signal?.aborted) throw new EngineError('aborted', { attempts });
    attempts += 1;
    try {
      lastReply = await ask(text, n);
    } catch (error) {
      if (error instanceof EngineError) error.details = { ...error.details, attempts };
      throw error;
    }
    const found = extractJson(lastReply);
    if (found) {
      const parsed = schema.safeParse(found.value);
      if (parsed.success) return { data: parsed.data, attempts, elapsedMs: Date.now() - started };
      issues = flattenIssues(parsed.error);
    } else {
      issues = [{ path: '', message: 'No JSON object found in the reply.' }];
    }
    text = repairTurn({ base, lastReply, issues });
  }
  throw new EngineError('invalid_output', { issues, attempts, lastReply });
}

const MAX_REPLY_IN_REPAIR = 20 * 1024;

function repairPrompt(base, lastReply, issues) {
  return [
    base,
    '<previous_reply>', lastReply.slice(0, MAX_REPLY_IN_REPAIR), '</previous_reply>',
    '<issues>', issueText(issues), '</issues>',
    'Your previous reply was invalid. Reply with the corrected JSON object only.',
  ].join('\n');
}

function withDeadline(promise, { timeoutMs, signal, onStop }) {
  let timer;
  let onAbort;
  const stop = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new EngineError('timeout')), timeoutMs);
    onAbort = () => reject(new EngineError('aborted'));
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
  return Promise.race([promise, stop])
    .catch(async (error) => {
      if (error instanceof EngineError && ['timeout', 'aborted'].includes(error.code)) await onStop?.();
      throw error;
    })
    .finally(() => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    });
}

const denyAll = [{ action: '*', resource: '*', effect: 'deny' }];

function replyText(messages) {
  const assistant = (messages ?? [])
    .filter((m) => m?.type === 'assistant')
    .sort((a, b) => Number(a.time?.created || 0) - Number(b.time?.created || 0));
  for (let i = assistant.length - 1; i >= 0; i -= 1) {
    const text = (assistant[i].content || [])
      .filter((p) => p?.type === 'text' && typeof p.text === 'string' && p.text.trim())
      .map((p) => p.text.trim())
      .join('\n\n');
    if (text) return text;
  }
  return '';
}

// Messages of the current turn only. A message without a timestamp cannot be placed, so it is kept.
function turnMessages(list, turnStart) {
  const messages = Array.isArray(list?.data) ? list.data : [];
  return messages.filter((m) => {
    const created = Number(m?.time?.created);
    return !Number.isFinite(created) || created >= turnStart;
  });
}

// Order: interrupted -> aborted; failed idle or assistant error -> mapped error; else the reply text.
function turnReply(messages) {
  const idle = messages.find((m) => m?.type === 'idle');
  if (idle?.outcome === 'interrupted') throw new EngineError('aborted');
  const failed = (idle?.outcome === 'failed' ? idle : null)
    ?? messages.find((m) => m?.type === 'assistant' && m.error);
  if (failed) throw failed.error ?? failed;
  return replyText(messages);
}

// Logs metadata only (step, outcome, code, attempts, timing); never prompts or replies.
function logOutcome(logger, entry) {
  try { logger?.info?.({ event: 'engine.complete', ...entry }); } catch {}
}

export function createOpenCodeEngine({
  client, model = null, transport = 'generate', timeoutMs = 5 * 60_000, maxRepairs = 2, logger = null,
} = {}) {
  const meta = { engine: 'opencode', model: formatModel(model), transport };

  async function generateAsk(text, signal) {
    const input = { prompt: text, ...(model ? { model } : {}) };
    try {
      // The client takes no abort signal here, so on timeout or abort the HTTP call keeps running
      // in the background; its result is ignored.
      const result = await withDeadline(client.generate.text(input), { timeoutMs, signal });
      return String(result?.text ?? '');
    } catch (error) {
      throw mapError(error);
    }
  }

  async function complete({ system, prompt, schema, name, signal }) {
    const started = Date.now();
    let sessionID = null;
    let dir = null;
    let turnStart = 0;
    const interrupt = async () => {
      if (!sessionID) return;
      try { await client.session.interrupt({ sessionID }, { signal: AbortSignal.timeout(5000) }); } catch {}
    };
    try {
      if (signal?.aborted) throw new EngineError('aborted');
      let ask;
      let repairTurn;
      if (transport === 'session') {
        dir = await mkdtemp(join(tmpdir(), 'cv-engine-'));
        const created = await client.session.create({
          title: 'engine', location: { directory: dir }, permissions: denyAll, ...(model ? { model } : {}),
        });
        sessionID = created?.id ?? created?.sessionID;
        if (!sessionID) throw new EngineError('unavailable');
        ask = (text) => {
          turnStart = Date.now();
          return withDeadline((async () => {
            await client.session.prompt({ sessionID, text });
            await client.session.wait({ sessionID });
            const list = await client.message.list({ sessionID, limit: 60, order: 'desc' });
            return turnReply(turnMessages(list, turnStart));
          })(), { timeoutMs, signal, onStop: interrupt }).catch((e) => { throw mapError(e); });
        };
        repairTurn = ({ issues }) => `Your previous reply was invalid:\n${issueText(issues)}\nReply with the corrected JSON object only.`;
      } else {
        ask = (text) => generateAsk(text, signal);
        repairTurn = ({ base, lastReply, issues }) => repairPrompt(base, lastReply, issues);
      }
      const result = await runLoop({ ask, repairTurn, system, prompt, schema, maxRepairs, signal, started });
      logOutcome(logger, { step: name, ok: true, attempts: result.attempts, elapsedMs: result.elapsedMs, ...meta });
      return { data: result.data, usage: { attempts: result.attempts, elapsedMs: result.elapsedMs }, meta: { ...meta } };
    } catch (raw) {
      const error = withStep(mapError(raw), name);
      logOutcome(logger, {
        step: name, ok: false, code: error.code, attempts: error.details?.attempts, elapsedMs: Date.now() - started, ...meta,
      });
      throw error;
    } finally {
      if (sessionID) { try { await client.session.remove({ sessionID }); } catch {} }
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  return { complete, describe: () => ({ ...meta }) };
}

export function createFakeEngine({ replies, maxRepairs = 2 } = {}) {
  const meta = { engine: 'fake', model: null, transport: 'fake' };
  async function complete({ system, prompt, schema, name, signal }) {
    const started = Date.now();
    if (signal?.aborted) throw withStep(new EngineError('aborted'), name);
    const ask = async (_text, attempt) => {
      let reply;
      if (typeof replies === 'function') {
        reply = await replies({ name, system, prompt, attempt });
      } else {
        if (!replies || !Object.hasOwn(replies, name)) throw new Error(`Fake engine has no replies for step "${name}".`);
        const entry = replies[name];
        const list = Array.isArray(entry) ? entry : [entry];
        reply = list[Math.min(attempt, list.length - 1)];
      }
      if (reply === undefined) throw new Error(`Fake engine reply for step "${name}" is undefined.`);
      return typeof reply === 'string' ? reply : JSON.stringify(reply);
    };
    try {
      const result = await runLoop({
        ask, repairTurn: ({ base }) => base, system, prompt, schema, maxRepairs, signal, started,
      });
      return { data: result.data, usage: { attempts: result.attempts, elapsedMs: result.elapsedMs }, meta: { ...meta } };
    } catch (error) {
      if (error instanceof EngineError) withStep(error, name);
      throw error;
    }
  }
  return { complete, describe: () => ({ ...meta }) };
}
