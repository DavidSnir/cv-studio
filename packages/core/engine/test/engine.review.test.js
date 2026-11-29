import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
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
        if (r && r.throw) throw r.throw;
        return { text: r };
      },
    },
  };
}

async function code(promise) {
  try { await promise; } catch (e) { assert.ok(e instanceof EngineError); return e; }
  return assert.fail('expected EngineError');
}

function turnClient({ turns, createError, noId = false }) {
  const log = { prompts: [], created: [], removed: [], interrupted: [] };
  let n = 0;
  return {
    log,
    session: {
      create: async (i) => {
        if (createError) throw createError;
        log.created.push(i);
        return noId ? {} : { id: 's1' };
      },
      prompt: async (i) => { log.prompts.push(i); n += 1; },
      wait: async () => {},
      interrupt: async (i) => { log.interrupted.push(i); },
      remove: async (i) => { log.removed.push(i); },
    },
    message: { list: async () => ({ data: turns[Math.min(n - 1, turns.length - 1)]() }) },
  };
}

const at = () => ({ created: Date.now() + 10 });
const reply = (text, extra = {}) => ({ type: 'assistant', content: [{ type: 'text', text }], time: at(), ...extra });
const session = (client, extra = {}) => createOpenCodeEngine({ client, transport: 'session', ...extra });

test('session setup errors are mapped', async () => {
  const down = turnClient({ turns: [], createError: new Error('ECONNREFUSED') });
  const err = await code(session(down).complete(base));
  assert.equal(err.code, 'unavailable');
  assert.equal(err.details.step, 'step');
  assert.equal((await code(session(turnClient({ turns: [], noId: true })).complete(base))).code, 'unavailable');
});

test('session: idle interrupted maps to aborted', async () => {
  const client = turnClient({ turns: [() => [{ type: 'idle', outcome: 'interrupted', time: at() }]] });
  assert.equal((await code(session(client).complete(base))).code, 'aborted');
});

test('session: assistant.error without idle, and free-limit with retryAfterMs', async () => {
  const a = turnClient({ turns: [() => [reply('', { error: { status: 401 } })]] });
  assert.equal((await code(session(a).complete(base))).code, 'auth');
  const b = turnClient({ turns: [() => [reply('', { error: { type: 'provider.free-limit', retryAfterMs: 7 } })]] });
  const err = await code(session(b).complete(base));
  assert.equal(err.code, 'quota');
  assert.equal(err.details.retryAfterMs, 7);
  assert.equal(b.log.removed.length, 1);
});

test('session: stale messages of an earlier turn are ignored', async () => {
  const old = { type: 'assistant', content: [{ type: 'text', text: '{"a":1}' }], time: { created: 1 } };
  const oldFail = { type: 'idle', outcome: 'failed', error: { status: 429 }, time: { created: 1 } };
  const client = turnClient({ turns: [() => [reply('{"a":"x"}')], () => [reply('  '), old, oldFail]] });
  const err = await code(session(client, { maxRepairs: 1 }).complete(base));
  assert.equal(err.code, 'invalid_output');
  assert.equal(err.details.lastReply, '');
  assert.equal(client.log.prompts.length, 2);
});

test('session: abort interrupts and cleans up; interrupt failure still times out', async () => {
  const hang = turnClient({ turns: [() => []] });
  hang.session.wait = () => new Promise(() => {});
  const ac = new AbortController();
  const p = session(hang).complete({ ...base, signal: ac.signal });
  await new Promise((r) => setTimeout(r, 30));
  ac.abort();
  assert.equal((await code(p)).code, 'aborted');
  assert.equal(hang.log.interrupted.length, 1);
  assert.deepEqual(hang.log.removed, [{ sessionID: 's1' }]);
  assert.equal(existsSync(hang.log.created[0].location.directory), false);

  const bad = turnClient({ turns: [() => []] });
  bad.session.wait = () => new Promise(() => {});
  bad.session.interrupt = async () => { throw new Error('boom'); };
  const err = await code(session(bad, { timeoutMs: 20 }).complete(base));
  assert.equal(err.code, 'timeout');
  assert.equal(bad.log.removed.length, 1);
});

test('session: temp dir removed on success', async () => {
  const client = turnClient({ turns: [() => [reply('{"a":1}')]] });
  await session(client).complete(base);
  assert.equal(existsSync(client.log.created[0].location.directory), false);
});

test('model reaches generate.text and session.create; null omits it', async () => {
  const model = parseModelRef('p/m#v');
  const g = generateClient(['{"a":1}']);
  await createOpenCodeEngine({ transport: 'generate', client: g, model }).complete(base);
  assert.deepEqual(g.calls[0].model, model);
  const g0 = generateClient(['{"a":1}']);
  await createOpenCodeEngine({ transport: 'generate', client: g0 }).complete(base);
  assert.equal('model' in g0.calls[0], false);
  const s = turnClient({ turns: [() => [reply('{"a":1}')]] });
  await session(s, { model }).complete(base);
  assert.deepEqual(s.log.created[0].model, model);
  const s0 = turnClient({ turns: [() => [reply('{"a":1}')]] });
  await session(s0).complete(base);
  assert.equal('model' in s0.log.created[0], false);
});

test('maxRepairs 0 and 1', async () => {
  const c0 = generateClient(['bad']);
  assert.equal((await code(createOpenCodeEngine({ transport: 'generate', client: c0, maxRepairs: 0 }).complete(base))).code, 'invalid_output');
  assert.equal(c0.calls.length, 1);
  const c1 = generateClient(['bad']);
  await code(createOpenCodeEngine({ transport: 'generate', client: c1, maxRepairs: 1 }).complete(base));
  assert.equal(c1.calls.length, 2);
});

test('repair prompt carries zod issues (2 KB cap) and a capped previous reply', async () => {
  const client = generateClient(['{"a":"x"}', '{"a":1}']);
  await createOpenCodeEngine({ transport: 'generate', client }).complete(base);
  assert.match(client.calls[1].prompt, /<issues>\na: .+\n<\/issues>/);
  assert.ok(client.calls[1].prompt.startsWith(client.calls[0].prompt));

  const wide = z.object(Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`field_number_${i}`, z.number()])));
  const c2 = generateClient([`{"pad":"${'p'.repeat(30_000)}"}`, '{}']);
  await code(createOpenCodeEngine({ transport: 'generate', client: c2, maxRepairs: 1 }).complete({ ...base, schema: wide }));
  const issues = c2.calls[1].prompt.split('<issues>\n')[1].split('\n</issues>')[0];
  assert.equal(issues.length, 2048);
  const previous = c2.calls[1].prompt.split('<previous_reply>\n')[1].split('\n</previous_reply>')[0];
  assert.ok(previous.length <= 20 * 1024);
});

test('repairs do not nest earlier repair prompts', async () => {
  const client = generateClient(['bad', 'worse', '{"a":1}']);
  await createOpenCodeEngine({ transport: 'generate', client }).complete(base);
  assert.equal(client.calls[2].prompt.split('<previous_reply>').length, 2);
  assert.match(client.calls[2].prompt, /worse/);
});

test('extractJson: multiple fences, fence plus prose, arrays and scalars', () => {
  assert.equal(extractJson('```json\n{"a":1}\n```\nand\n```json\n{"a":2}\n```'), null);
  assert.deepEqual(extractJson('Here:\n```json\n{"a":4}\n```\nHope it helps').value, { a: 4 });
  assert.deepEqual(extractJson('```json\n{"a":1}\n```\nand\n```json\n{"a":2}\n```\n{"a":3}'), null);
  assert.equal(extractJson('[1,2]'), null);
  assert.equal(extractJson('5'), null);
  assert.equal(extractJson('null'), null);
  assert.equal(extractJson('x [1,2] y'), null);
});

test('usage has attempts and elapsedMs only', async () => {
  const out = await createOpenCodeEngine({ transport: 'generate', client: generateClient(['{"a":1}']) }).complete(base);
  assert.deepEqual(Object.keys(out.usage).sort(), ['attempts', 'elapsedMs']);
});

test('privacy: logger sees metadata only; issues hold no raw model values', async () => {
  const entries = [];
  const logger = { info: (e) => entries.push(e) };
  const strict = z.object({ a: z.number() }).strict();
  const client = generateClient(['{"a":"SECRET-value","SECRET-key":1}']);
  const err = await code(createOpenCodeEngine({ transport: 'generate', client, logger }).complete({ ...base, schema: strict }));
  assert.equal(err.details.step, 'step');
  assert.doesNotMatch(JSON.stringify(err.details.issues), /SECRET/);
  assert.doesNotMatch(client.calls[1].prompt.split('<issues>')[1], /SECRET/);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].code, 'invalid_output');
  assert.equal(entries[0].attempts, 3);
  assert.doesNotMatch(JSON.stringify(entries), /SECRET/);
  const ok = [];
  await createOpenCodeEngine({ transport: 'generate', client: generateClient(['{"a":1}']), logger: { info: (e) => ok.push(e) } }).complete(base);
  assert.equal(ok[0].ok, true);
  assert.equal(ok[0].attempts, 1);
});

test('errors carry the step name', async () => {
  const err = await code(createOpenCodeEngine({ transport: 'generate', client: generateClient([{ throw: { status: 401 } }]) }).complete(base));
  assert.equal(err.details.step, 'step');
});

test('fake engine: unknown name, non-string reply, maxRepairs', async () => {
  const typo = createFakeEngine({ replies: { other: { a: 1 } } });
  await assert.rejects(typo.complete(base), (e) => !(e instanceof EngineError) && /"step"/.test(e.message));
  const fn = createFakeEngine({ replies: () => ({ a: 5 }) });
  assert.deepEqual((await fn.complete(base)).data, { a: 5 });
  const undef = createFakeEngine({ replies: () => undefined });
  await assert.rejects(undef.complete(base), (e) => !(e instanceof EngineError));
  let calls = 0;
  const limited = createFakeEngine({ replies: () => { calls += 1; return 'bad'; }, maxRepairs: 0 });
  assert.equal((await code(limited.complete(base))).code, 'invalid_output');
  assert.equal(calls, 1);
});
