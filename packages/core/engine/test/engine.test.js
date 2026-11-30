import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createFakeEngine, createOpenCodeEngine, EngineError, extractJson, parseModelRef } from '../index.js';

const schema = z.object({ a: z.number() });
const base = { system: 'sys', prompt: 'in', schema, name: 'step' };

function generateClient(replies) {
  const calls = [];
  return {
    calls,
    generate: {
      text: async (input) => {
        calls.push(input);
        const r = replies[Math.min(calls.length - 1, replies.length - 1)];
        if (r instanceof Error || (r && r.throw)) throw r.throw ?? r;
        return { text: r };
      },
    },
  };
}

async function code(promise) {
  try { await promise; } catch (e) { assert.ok(e instanceof EngineError); return e; }
  assert.fail('expected EngineError');
}

test('extractJson: plain, fenced, embedded, none', () => {
  assert.deepEqual(extractJson(' {"a":1} ').value, { a: 1 });
  assert.deepEqual(extractJson('x\n```json\n{"a":2}\n```').value, { a: 2 });
  assert.deepEqual(extractJson('Sure: {"a":3} done').value, { a: 3 });
  assert.equal(extractJson('no json'), null);
});

test('parseModelRef incl. variant', () => {
  assert.equal(parseModelRef(''), null);
  assert.deepEqual(parseModelRef('p/m/x#high'), { providerID: 'p', id: 'm/x', variant: 'high' });
  assert.throws(() => parseModelRef('bad'));
});

test('generate transport: ok, meta, schema in prompt', async () => {
  const client = generateClient(['{"a":1}']);
  const engine = createOpenCodeEngine({ transport: 'generate', client, model: parseModelRef('p/m#v') });
  const out = await engine.complete(base);
  assert.deepEqual(out.data, { a: 1 });
  assert.equal(out.usage.attempts, 1);
  assert.equal(typeof out.usage.elapsedMs, 'number');
  assert.deepEqual(out.meta, { engine: 'opencode', model: 'p/m#v', transport: 'generate' });
  assert.deepEqual(engine.describe(), out.meta);
  assert.match(client.calls[0].prompt, /<system>[\s\S]*"type":"object"[\s\S]*<input>\nin/);
});

test('repair succeeds on 3rd call and carries prior reply', async () => {
  const client = generateClient(['nope', '{"a":"x"}', '{"a":3}']);
  const out = await createOpenCodeEngine({ transport: 'generate', client }).complete(base);
  assert.equal(out.usage.attempts, 3);
  assert.match(client.calls[2].prompt, /"a":"x"/);
});

test('gives up after 3 calls; reply not in message', async () => {
  const client = generateClient(['SECRET-reply']);
  const err = await code(createOpenCodeEngine({ transport: 'generate', client }).complete(base));
  assert.equal(err.code, 'invalid_output');
  assert.equal(client.calls.length, 3);
  assert.ok(!err.message.includes('SECRET'));
  assert.equal(err.details.lastReply, 'SECRET-reply');
});

test('error mapping', async () => {
  const run = (r) => code(createOpenCodeEngine({ transport: 'generate', client: generateClient([r]) }).complete(base));
  const q = await run({ throw: { type: 'provider.free-limit', retryAfterMs: 5 } });
  assert.equal(q.code, 'quota');
  assert.equal(q.details.retryAfterMs, 5);
  assert.equal((await run({ throw: { status: 429 } })).code, 'quota');
  assert.equal((await run({ throw: { status: 401 } })).code, 'auth');
  assert.equal((await run({ throw: { status: 403 } })).code, 'auth');
  assert.equal((await run({ throw: { status: 500 } })).code, 'model_error');
  assert.equal((await run({ throw: new Error('ECONNREFUSED') })).code, 'unavailable');
});

test('timeout and abort', async () => {
  const hang = { generate: { text: () => new Promise(() => {}) } };
  assert.equal((await code(createOpenCodeEngine({ transport: 'generate', client: hang, timeoutMs: 20 }).complete(base))).code, 'timeout');
  const ac = new AbortController();
  const p = createOpenCodeEngine({ transport: 'generate', client: hang }).complete({ ...base, signal: ac.signal });
  ac.abort();
  assert.equal((await code(p)).code, 'aborted');
});

function sessionClient({ replies, hang = false, fail = false }) {
  const log = { prompts: [], created: [], removed: [], interrupted: [] };
  let n = 0;
  return {
    log,
    session: {
      create: async (i) => { log.created.push(i); return { id: 's1' }; },
      prompt: async (i) => { log.prompts.push(i); n += 1; },
      wait: async () => { if (hang) await new Promise(() => {}); },
      interrupt: async (i) => { log.interrupted.push(i); },
      remove: async (i) => { log.removed.push(i); },
    },
    message: {
      list: async () => {
        if (fail) return { data: [{ type: 'idle', outcome: 'failed', error: { status: 429 }, time: { created: Date.now() + 10 } }] };
        const r = replies[Math.min(n - 1, replies.length - 1)];
        return { data: [{ type: 'assistant', content: [{ type: 'text', text: r }], time: { created: Date.now() + 10 } }] };
      },
    },
  };
}

test('session transport: deny-all, same session repairs, removed', async () => {
  const client = sessionClient({ replies: ['bad', '{"a":1}'] });
  const out = await createOpenCodeEngine({ client, transport: 'session' }).complete(base);
  assert.deepEqual(out.data, { a: 1 });
  assert.ok(client.log.created[0].permissions.every((p) => p.resource === '*' && p.effect === 'deny' && p.action !== '*'));
  assert.ok(client.log.created[0].permissions.some((p) => p.action === 'bash'));
  assert.ok(client.log.created[0].location.directory);
  assert.equal(client.log.prompts.length, 2);
  assert.ok(client.log.prompts.every((p) => p.sessionID === 's1'));
  assert.deepEqual(client.log.removed, [{ sessionID: 's1' }]);
});

test('session transport: removed on error, interrupts on timeout', async () => {
  const failing = sessionClient({ replies: [], fail: true });
  assert.equal((await code(createOpenCodeEngine({ client: failing, transport: 'session' }).complete(base))).code, 'quota');
  assert.equal(failing.log.removed.length, 1);
  const hanging = sessionClient({ replies: [], hang: true });
  const err = await code(createOpenCodeEngine({ client: hanging, transport: 'session', timeoutMs: 20 }).complete(base));
  assert.equal(err.code, 'timeout');
  assert.equal(hanging.log.interrupted.length, 1);
  assert.equal(hanging.log.removed.length, 1);
});

test('fake engine: function, object and array replies share the repair path', async () => {
  const fn = createFakeEngine({ replies: ({ attempt }) => (attempt === 0 ? 'bad' : '{"a":1}') });
  const r = await fn.complete(base);
  assert.equal(r.usage.attempts, 2);
  assert.deepEqual(r.meta, { engine: 'fake', model: null, transport: 'fake' });
  const obj = createFakeEngine({ replies: { step: [{ a: 'x' }, { a: 2 }] } });
  assert.deepEqual((await obj.complete(base)).data, { a: 2 });
  const bad = createFakeEngine({ replies: { step: 'nope' } });
  assert.equal((await code(bad.complete(base))).code, 'invalid_output');
  assert.equal(bad.describe().engine, 'fake');
});

test('claude-cli engine: parses the result, repairs once, records meta', async () => {
  const { createClaudeCliEngine } = await import('../index.js');
  const calls = [];
  const replies = ['not json', '{"n":2}'];
  const runner = async (call) => {
    calls.push(call);
    return { code: 0, stderr: '', stdout: JSON.stringify({ is_error: false, result: replies.shift() }) };
  };
  const engine = createClaudeCliEngine({ model: 'sonnet', runner });
  const out = await engine.complete({ system: 's', prompt: 'p', schema: z.object({ n: z.number() }), name: 'x' });
  assert.deepEqual(out.data, { n: 2 });
  assert.equal(out.usage.attempts, 2);
  assert.deepEqual(out.meta, { engine: 'claude-cli', model: 'sonnet', transport: 'print' });
  assert.ok(calls[0].args.includes('--tools') && calls[0].args.includes('--no-session-persistence'));
  assert.match(calls[1].input, /<previous_reply>/);
});

test('claude-cli engine: maps limit, auth and missing binary errors', async () => {
  const { createClaudeCliEngine } = await import('../index.js');
  const schema = z.object({});
  const run = (result) => createClaudeCliEngine({ runner: async () => result })
    .complete({ system: 's', prompt: 'p', schema }).catch((e) => e.code);
  assert.equal(await run({ code: 1, stderr: '', stdout: JSON.stringify({ is_error: true, result: 'Claude usage limit reached' }) }), 'quota');
  assert.equal(await run({ code: 1, stderr: "You've hit your session limit", stdout: '' }), 'quota');
  assert.equal(await run({ code: 1, stderr: 'Not logged in', stdout: '' }), 'auth');
  const missing = createClaudeCliEngine({ runner: async () => { throw new EngineError('unavailable'); } });
  assert.equal(await missing.complete({ system: 's', prompt: 'p', schema }).catch((e) => e.code), 'unavailable');
});

test('waitForSession waits again after a late transport drop, not after an early one', async () => {
  const { waitForSession } = await import('../index.js');
  let clock = 0;
  let calls = 0;
  const client = (dropAfter) => ({ session: { wait: async () => { calls += 1; if (calls < 3) { clock += dropAfter; throw new Error('drop'); } return 'idle'; } } });
  assert.equal(await waitForSession(client(300_000), {}, undefined, { now: () => clock }), 'idle');
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(waitForSession(client(1000), {}, undefined, { now: () => clock }), /drop/);
  assert.equal(calls, 1);
});
