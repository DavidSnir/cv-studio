import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAgentService } from '../src/agent.js';
import { createFlowState } from '../src/bot/flow-state.js';
import { createBot } from '../src/bot.js';
import { loadProfile } from '../src/profile.js';
import { hashFile } from '../src/resume.js';
import { openStore } from '../src/store.js';
import {
  baseProfile, deferred, identity, job, telegramUpdate, waitFor,
} from './helpers.js';

async function harness(t, overrides = {}) {
  // restartOf: a second bot on the first one's database, as after a restart.
  const directory = overrides.restartOf?.directory ?? await mkdtemp(join(tmpdir(), 'cv-studio-telegram-'));
  const store = overrides.restartOf?.store ?? openStore(join(directory, '.local', 'state.sqlite3'));
  if (!overrides.restartOf) t.after(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => {});
  });
  const config = {
    telegram: {
      token: '42:TEST_TOKEN_abcdefghijklmnopqrstuvwxyz',
      userId: 42,
      timezone: 'Asia/Jerusalem',
    },
    digest: {
      times: ['08:00', '20:00'],
      enabled: true,
      graceMinutes: 30,
      emptyNotify: false,
      batchSize: 8,
      batchCharacters: 3400,
      throttleMs: 0,
    },
    job: { keywords: 'DevOps Junior', country: 'il', pages: 1, maxRequests: 6 },
    opencode: {
      model: null,
      agent: 'build',
      timeoutMs: 60_000,
      pollMs: 10,
      statusMs: 10,
    },
    profilePath: join(directory, '.local', 'application-profile.json'),
    agentDir: join(directory, 'agent'),
    cvPreviewDir: join(directory, 'cv-preview'),
    localDir: join(directory, '.local'),
  };

  const jobHub = overrides.jobHub || {
    async detail() { return job(identity('a')); },
    async saved() {
      const one = job(identity('a'));
      return { total: 1, page: 1, page_size: 20, jobs: [one] };
    },
    async status() { return { has_api_key: true, storage: 'sqlite' }; },
    async search() { return { summary: { status: 'completed' }, jobs: [], failures: [] }; },
  };
  const agent = overrides.agent || {
    async createSession() { return { id: 'session-1' }; },
    async runTurn() { throw new Error('No agent turn was expected.'); },
    async health() { return { version: '2.1.4', pid: 123 }; },
  };
  const apply = overrides.apply || {
    async start() { throw new Error('No application was expected.'); },
    async submit() { throw new Error('No submission was expected.'); },
    async checkStatus() { throw new Error('No status check was expected.'); },
    async close() {},
  };

  const service = createBot({
    config,
    store,
    jobHub,
    agent,
    apply,
    pdfExporter: overrides.pdfExporter,
    profileLoader: overrides.profileLoader,
    logger: { error() {}, warn() {} },
  });
  service.bot.botInfo = {
    id: 1,
    is_bot: true,
    first_name: 'CV Studio Test',
    username: 'cv_studio_test_bot',
    can_join_groups: false,
    can_read_all_group_messages: false,
    supports_inline_queries: false,
  };

  const calls = [];
  let messageId = 100;
  let updateId = 1;
  const message = (payload) => ({
    message_id: messageId++,
    date: Math.floor(Date.now() / 1000),
    chat: { id: payload.chat_id, type: 'private' },
    text: payload.text,
  });
  service.bot.api.config.use(async (_previous, method, payload) => {
    calls.push({ method, payload });
    if (method === 'sendMessage') return { ok: true, result: message(payload) };
    if (method === 'sendDocument') return { ok: true, result: message(payload) };
    if (method === 'editMessageText') return { ok: true, result: message(payload) };
    return { ok: true, result: true };
  });

  const sent = () => calls.filter((call) => call.method === 'sendMessage').map((call) => call.payload.text);
  const edits = () => calls.filter((call) => call.method === 'editMessageText').map((call) => call.payload.text);
  const answers = () => calls.filter((call) => call.method === 'answerCallbackQuery').map((call) => call.payload.text);
  const documents = () => calls.filter((call) => call.method === 'sendDocument');
  const lastSent = () => sent().at(-1) || '';
  const update = async (options = {}) => {
    const current = updateId += 1;
    await service.bot.handleUpdate(telegramUpdate({ userId: 42, messageId: current, ...options }));
  };

  return {
    directory, store, config, service, calls, sent, edits, answers, documents, lastSent, update,
  };
}

async function seedApplication(store, overrides = {}) {
  const jobIdentity = overrides.jobIdentity || identity('a');
  const app = store.createApplication({
    jobIdentity,
    slug: overrides.slug || 'acme-devops',
    version: overrides.version || 1,
    title: 'Junior DevOps Engineer',
    company: 'Acme',
    jobUrl: 'https://www.comeet.com/jobs/acme/A0.001/dev.123',
    applyUrl: 'https://www.comeet.com/jobs/acme/A0.001/dev.123',
    sessionId: overrides.sessionId || 'session-1',
    state: overrides.state || 'pdf_ready',
  });
  return store.updateApplication(app.id, overrides.patch || {});
}

async function writePdf(directory, name = 'resume-v1.pdf') {
  const path = join(directory, name);
  await writeFile(path, '%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
  return path;
}

test('only the configured numeric user in a private chat may use the bot', async (t) => {
  const h = await harness(t);
  await h.update({ userId: 7, text: '/start' });
  assert.deepEqual(h.sent(), []);
  assert.deepEqual(h.calls, []);

  await h.update({ userId: 7, callbackData: 'digest:cancel' });
  assert.deepEqual(h.answers(), ['Not authorized.']);

  await h.update({ text: '/start' });
  assert.match(h.lastSent(), /CV Studio Telegram is running/);
  assert.match(h.lastSent(), /08:00, 20:00/);
});

test('the setup wizard validates answers, saves the profile, and keeps it local', async (t) => {
  const h = await harness(t);
  await h.update({ text: '/setup' });
  assert.match(h.lastSent(), /stored locally/);

  await h.update({ text: 'Dana' });
  await h.update({ text: 'Levi' });
  await h.update({ text: 'not-an-email' });
  assert.match(h.lastSent(), /valid email/);
  await h.update({ text: 'dana@example.com' });
  await h.update({ text: '+972 50 123 4567' });
  await h.update({ text: 'Tel Aviv' });
  await h.update({ text: 'Israel' });
  await h.update({ text: '/skip' });
  assert.match(h.lastSent(), /Application profile saved/);

  assert.deepEqual(await loadProfile(h.config.profilePath), baseProfile({ linkedin: '' }));
  await h.update({ text: '/profile' });
  assert.match(h.lastSent(), /First name: Dana/);
  assert.match(h.lastSent(), /Country: Israel/);
});

test('approval pauses for a missing profile and continues after setup', async (t) => {
  const submissions = [];
  let closed = 0;
  const h = await harness(t, {
    apply: {
      async start() {
        return {
          state: 'started',
          sessionId: 'session-1',
          url: 'https://www.comeet.com/jobs/acme/A0.001/dev.123',
          schema: { fields: [{ id: 'cv', kind: 'file', label: 'Resume', required: true }], unsupported: [] },
        };
      },
      async submit(input) {
        submissions.push(input);
        return { state: 'submitted', message: 'Comeet showed its submission confirmation.' };
      },
      async close() { closed += 1; },
      async checkStatus() { throw new Error('No status check was expected.'); },
    },
  });
  const pdfPath = await writePdf(h.directory);
  const pdfHash = await hashFile(pdfPath);
  const app = await seedApplication(h.store, { patch: { pdf_path: pdfPath, pdf_hash: pdfHash } });

  await h.update({ callbackData: `ap:${app.id}:1:${pdfHash.slice(0, 8)}` });
  assert.equal(h.store.application(app.id).state, 'awaiting_profile');
  assert.ok(h.answers().some((text) => /profile needed/.test(text)));
  assert.ok(h.sent().some((text) => /run \/setup/.test(text)));

  await h.update({ text: '/setup' });
  for (const value of ['Dana', 'Levi', 'dana@example.com', '+972 50 123 4567', 'Tel Aviv', 'Israel', '/skip']) {
    await h.update({ text: value });
  }
  await waitFor(() => h.store.application(app.id).state === 'submitted');
  assert.equal(submissions.length, 1);
  assert.deepEqual(submissions[0].schema, {
    fields: [{ id: 'cv', kind: 'file', label: 'Resume', required: true }],
    unsupported: [],
  });
  assert.equal(submissions[0].version, 1);
  assert.equal(closed, 1);
  assert.ok(h.edits().some((text) => /submitted/.test(text)));
});

test('stale or modified approvals are refused without changing the application', async (t) => {
  const h = await harness(t);
  const pdfPath = await writePdf(h.directory);
  const oldHash = await hashFile(pdfPath);
  const app = await seedApplication(h.store, { patch: { pdf_path: pdfPath, pdf_hash: oldHash } });

  await h.update({ callbackData: `ap:${app.id}:1:${'0'.repeat(8)}` });
  assert.ok(h.answers().some((text) => /does not match the reviewed PDF/.test(text)));
  assert.equal(h.store.application(app.id).state, 'pdf_ready');

  await h.update({ callbackData: `ap:${app.id}:2:${oldHash.slice(0, 8)}` });
  assert.ok(h.answers().some((text) => /newer resume/.test(text)));
  assert.equal(h.store.application(app.id).state, 'pdf_ready');

  await writeFile(pdfPath, '%PDF-1.4\nchanged\n%%EOF\n');
  await h.update({ callbackData: `ap:${app.id}:1:${oldHash.slice(0, 8)}` });
  assert.ok(h.answers().some((text) => /PDF changed after review/.test(text)));
  assert.equal(h.store.application(app.id).state, 'pdf_ready');
});

test('another in-flight submission blocks a second approval', async (t) => {
  const h = await harness(t);
  const pdfPath = await writePdf(h.directory);
  const pdfHash = await hashFile(pdfPath);
  await seedApplication(h.store, {
    jobIdentity: identity('b'),
    slug: 'other',
    patch: { state: 'applying' },
  });
  const app = await seedApplication(h.store, {
    jobIdentity: identity('a'),
    slug: 'acme-devops',
    patch: { pdf_path: pdfPath, pdf_hash: pdfHash },
  });
  await h.update({ callbackData: `ap:${app.id}:1:${pdfHash.slice(0, 8)}` });
  assert.ok(h.answers().some((text) => /Another application is submitting/.test(text)));
  assert.equal(h.store.application(app.id).state, 'pdf_ready');
});

test('digest callbacks confirm manual searches and report honest results', async (t) => {
  let searches = 0;
  const h = await harness(t, {
    jobHub: {
      async search() {
        searches += 1;
        return {
          summary: { status: 'completed' },
          jobs: [job(identity('a'), { title: 'Platform Engineer' })],
          failures: [],
        };
      },
    },
  });
  await h.update({ text: '/digest' });
  assert.match(h.lastSent(), /may spend Serper credits/);
  const confirmation = h.calls.findLast((call) => call.method === 'sendMessage').payload.reply_markup.inline_keyboard;
  await h.update({ callbackData: confirmation[1][0].callback_data });
  assert.ok(h.edits().some((text) => /cancelled/i.test(text)));
  assert.equal(searches, 0);

  await h.update({ text: '/digest' });
  const runButton = h.calls.findLast((call) => call.method === 'sendMessage').payload.reply_markup.inline_keyboard[0][0].callback_data;
  await h.update({ callbackData: runButton });
  assert.equal(searches, 1);
  assert.ok(h.sent().some((text) => /New jobs — message 1\/1 \(1 new\)/.test(text)));
  assert.ok(h.sent().some((text) => /Platform Engineer — Acme/.test(text)));
  assert.ok(h.edits().some((text) => /Search finished: 1 new job\(s\), 1 delivered/.test(text)));
});

test('saved-job browsing opens a posting without starting a draft', async (t) => {
  const h = await harness(t);
  await h.update({ text: '/jobs' });
  assert.match(h.lastSent(), /Saved jobs — page 1\/1/);
  const details = h.calls.find((call) => call.method === 'sendMessage' && call.payload.reply_markup);
  const button = details.payload.reply_markup.inline_keyboard[0][0];
  assert.match(button.callback_data, /^job:[a-f0-9]{16}$/);

  await h.update({ callbackData: button.callback_data });
  assert.ok(h.sent().some((text) => /Build and operate cloud infrastructure/.test(text)));

  await h.update({ callbackData: 'job:ffffffffffffffff' });
  assert.match(h.lastSent(), /no longer valid/);
});

test('pdf delivery can be retried and reports a missing export', async (t) => {
  const h = await harness(t);
  const pdfPath = await writePdf(h.directory);
  const pdfHash = await hashFile(pdfPath);
  const app = await seedApplication(h.store, {
    patch: { pdf_path: pdfPath, pdf_hash: pdfHash, message: 'Telegram delivery failed.' },
  });

  await h.update({ callbackData: `pdf:${app.id}` });
  assert.equal(h.documents().length, 1);
  assert.equal(h.store.application(app.id).message, null);
  assert.match(h.documents()[0].payload.caption, /Approve & apply authorizes this PDF/);

  await rm(pdfPath);
  await h.update({ callbackData: `pdf:${app.id}` });
  assert.equal(h.documents().length, 1);
  assert.match(h.lastSent(), /Could not send the PDF/);
  assert.equal(h.lastSent(), h.sent().at(-1));
  const retry = h.calls.findLast((call) => call.method === 'sendMessage' && call.payload.reply_markup);
  assert.match(retry.payload.reply_markup.inline_keyboard[0][0].callback_data, new RegExp(`^pdf:${app.id}$`));
});

test('cancel closes the browser, preserves an in-flight submission, and resets approvals', async (t) => {
  let closed = 0;
  const h = await harness(t, {
    apply: {
      async close() { closed += 1; },
    },
  });

  await h.update({ text: '/cancel' });
  assert.match(h.lastSent(), /Nothing to cancel/);
  assert.equal(closed, 1);

  const app = await seedApplication(h.store, { state: 'approved' });
  await h.update({ text: '/cancel' });
  assert.equal(h.store.application(app.id).state, 'pdf_ready');
  assert.match(h.lastSent(), new RegExp(`Cancelled: #${app.id}`));
  assert.equal(closed, 2);

  h.store.updateApplication(app.id, { state: 'applying' });
  await h.update({ text: '/cancel' });
  assert.match(h.lastSent(), /submission is in progress/);
  assert.equal(h.store.application(app.id).state, 'applying');
  assert.equal(closed, 2);
});

test('status and schedule commands report backend health without leaking secrets', async (t) => {
  const h = await harness(t);
  const pauseCalls = [];
  h.service.attachScheduler({
    pause() { pauseCalls.push('pause'); },
    resume() { pauseCalls.push('resume'); },
    nextRun() { return new Date('2026-07-15T05:00:00.000Z'); },
  });
  const app = await seedApplication(h.store, { state: 'needs_check' });
  h.store.startDigestRun('scheduled', '2026-07-15T05:00:00.000Z');
  const runId = h.store.lastDigestRun().id;
  h.store.finishDigestRun(runId, {
    status: 'completed', newJobs: 2, delivered: 2, summary: { status: 'partial' },
  });

  await h.update({ text: '/status' });
  const status = h.lastSent();
  assert.match(status, /Digest: enabled/);
  assert.match(status, /Last search: completed/);
  assert.match(status, /new 2 · delivered 2 · search partial/);
  assert.match(status, new RegExp(`#${app.id}`));
  assert.match(status, /Application profile: missing or invalid/);
  assert.match(status, /Job Hub: API key configured/);
  assert.match(status, /OpenCode: v2\.1\.4/);
  assert.match(status, /PDF exporter: missing/);
  assert.doesNotMatch(status, /TEST_TOKEN/);

  await h.update({ text: '/pause' });
  assert.match(h.lastSent(), /paused/);
  assert.equal(h.store.getSetting('digest_paused'), 'true');
  await h.update({ text: '/resume' });
  assert.match(h.lastSent(), /resumed/);
  assert.equal(h.store.getSetting('digest_paused'), null);
  assert.deepEqual(pauseCalls, ['pause', 'resume']);

  await h.update({ text: '/stop' });
  assert.match(h.lastSent(), /No agent turn is running/);
  await h.update({ text: '/unknown' });
  assert.match(h.lastSent(), /Unknown command/);
});

test('a declined digest request never calls the search backend', async (t) => {
  let searches = 0;
  const h = await harness(t, {
    jobHub: {
      async search() { searches += 1; return { summary: {}, jobs: [] }; },
    },
  });
  await h.update({ text: '/digest' });
  const buttons = h.calls.findLast((call) => call.method === 'sendMessage').payload.reply_markup.inline_keyboard;
  await h.update({ callbackData: buttons[1][0].callback_data });
  assert.equal(searches, 0);
  assert.match(h.edits().at(-1), /No Serper credits were spent/);
  await h.update({ callbackData: buttons[0][0].callback_data });
  assert.equal(searches, 0);
});

test('replaying a paid-search confirmation never spends credits twice', async (t) => {
  let searches = 0;
  const h = await harness(t, { jobHub: {
    async search() { searches++; throw new Error('Synthetic failed search'); },
  } });
  await h.update({ text: '/digest' });
  const button = h.calls.findLast((call) => call.method === 'sendMessage').payload.reply_markup.inline_keyboard[0][0].callback_data;
  await h.update({ callbackData: button });
  await h.update({ callbackData: button });
  await h.update({ callbackData: 'digest:run' });
  assert.equal(searches, 1);
});

test('status buttons are bound to an application browser and only reconcile uncertain records', async (t) => {
  const checked = [];
  const h = await harness(t, { apply: {
    async checkStatus(input) { checked.push(input); return { state: 'needs_check', message: 'Verify with the employer.' }; },
  } });
  const uncertain = await seedApplication(h.store, { state: 'needs_check', patch: { application_session_id: 'browser-a' } });
  const untouched = await seedApplication(h.store, { jobIdentity: identity('b'), state: 'pdf_ready' });
  await h.update({ callbackData: `check:${uncertain.id}` });
  assert.deepEqual(checked, [{ sessionId: 'browser-a' }]);
  await h.update({ callbackData: `check:${untouched.id}` });
  assert.equal(checked.length, 1);
  assert.equal(h.store.application(untouched.id).state, 'pdf_ready');
});

test('provider free-limit failures are relayed and stored without missing-artifact or success messages', async (t) => {
  let prompts = 0;
  const agent = createAgentService({
    agentDir: 'synthetic-agent', retryMs: 0,
    client: {
      session: {
        async create() { return { id: 'limited-session' }; },
        async prompt() { prompts++; },
        async wait() {},
      },
      message: {
        async list() {
          return { data: [{
            id: 'failed-idle', type: 'idle', time: { created: Date.now() }, outcome: 'failed',
            error: { type: 'provider.free-limit', status: 429, message: 'SECRET', response: { body: 'SECRET' } },
          }] };
        },
      },
    },
  });
  const h = await harness(t, {
    agent,
    pdfExporter: async () => { assert.fail('A failed turn must not export a PDF.'); },
  });
  await h.update({ callbackData: `draft:${h.store.tokenFor('job', identity('a'))}` });
  await waitFor(() => h.store.applicationForJob(identity('a'))?.state === 'drafting_failed');
  const app = h.store.applicationForJob(identity('a'));
  const turn = h.store.recentTurns(app.id)[0];
  assert.equal(turn.state, 'failed');
  assert.match(turn.note, /free usage limit/);
  assert.match(app.message, /free usage limit/);
  assert.ok(h.sent().some((text) => /free usage limit/.test(text)));
  assert.ok(h.edits().some((text) => /^Failed in/.test(text)));
  assert.doesNotMatch([...h.sent(), ...h.edits(), turn.note].join('\n'), /SECRET|missing or unchanged|Reply here|Finished in/);
  assert.equal(h.documents().length, 0);
  assert.equal(prompts, 1);
});

test('an agent question continues the same session and exports a complete two-turn draft', async (t) => {
  const turns = [];
  let h;
  h = await harness(t, {
    agent: {
      async createSession() { return { id: 'draft-session' }; },
      async runTurn(input) {
        turns.push(input);
        const app = h.store.applicationForJob(identity('a'));
        const directory = join(h.config.agentDir, 'resumes', 'agent-chosen-folder', 'v1');
        await mkdir(directory, { recursive: true });
        if (turns.length === 1) {
          await writeFile(join(directory, 'resume.md'), '# Synthetic resume\n');
          return { state: 'completed', startedAt: Date.now(), text: 'Which recorded project should I emphasize?', messageId: 'question-1' };
        }
        await writeFile(join(directory, 'gaps.md'), '# Synthetic gaps\n');
        return { state: 'completed', startedAt: Date.now(), text: 'Ready.', messageId: 'final-2' };
      },
    },
    pdfExporter: async ({ output }) => {
      await mkdir(join(h.config.agentDir, 'exports'), { recursive: true });
      await writeFile(output, '%PDF-1.4\nsynthetic\n%%EOF\n');
      return { path: output, hash: await hashFile(output) };
    },
  });
  const token = h.store.tokenFor('job', identity('a'));
  await h.update({ callbackData: `draft:${token}` });
  await waitFor(() => h.store.applicationForJob(identity('a'))?.state === 'awaiting_reply');
  assert.equal(h.documents().length, 0);
  await h.update({ text: 'Emphasize the recorded infrastructure project.' });
  await waitFor(() => h.documents().length === 1);
  const app = h.store.applicationForJob(identity('a'));
  assert.equal(app.state, 'pdf_ready');
  assert.equal(app.version, 1);
  assert.deepEqual(turns.map((turn) => turn.sessionID), ['draft-session', 'draft-session']);
  assert.match(turns[1].text, /Folder: keep using the folder you already chose/);
  assert.equal(app.slug, 'agent-chosen-folder'); // read from disk after the agent created it
  assert.equal(app.pdf_hash, await hashFile(app.pdf_path));
  assert.ok(h.sent().some((text) => text === 'Ready.'));
});

test('chat after stop preserves partial files and restarts in a new version', async (t) => {
  const started = deferred();
  let turns = 0;
  let h;
  h = await harness(t, { agent: {
    async createSession() { return { id: 'stopped-session' }; },
    async runTurn({ text, signal }) {
      turns++;
      const app = h.store.applicationForJob(identity('a'));
      const directory = join(h.config.agentDir, 'resumes', 'agent-chosen-folder', 'v1');
      if (turns === 1) {
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, 'resume.md'), 'partial v1');
        started.resolve();
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        return { state: 'interrupted', startedAt: Date.now() };
      }
      // The first folder never got both files, so the redraft asks the agent to choose a folder again.
      assert.match(text, /Folder: choose it yourself/);
      return { state: 'completed', startedAt: Date.now(), text: 'Please clarify.', messageId: 'v2-question' };
    },
  } });
  await h.update({ callbackData: `draft:${h.store.tokenFor('job', identity('a'))}` });
  await started.promise;
  await h.update({ text: '/stop' });
  await waitFor(() => h.store.applicationForJob(identity('a'))?.state === 'drafting_failed');
  await h.update({ text: 'Try again and keep it concise.' });
  await waitFor(() => h.store.applicationForJob(identity('a'))?.state === 'awaiting_reply');
  assert.equal(await readFile(join(h.config.agentDir, 'resumes', 'agent-chosen-folder', 'v1', 'resume.md'), 'utf8'), 'partial v1');
});

test('duplicate agent message IDs are not relayed twice', async (t) => {
  const h = await harness(t, { agent: {
    async runTurn() { return { state: 'completed', startedAt: Date.now(), text: 'Same response', messageId: 'already-sent' }; },
  } });
  const app = await seedApplication(h.store, { state: 'awaiting_reply' });
  const previous = h.store.startTurn({ applicationId: app.id, sessionId: app.session_id, kind: 'draft' });
  h.store.finishTurn(previous.id, { state: 'completed', lastMessageId: 'already-sent' });
  await h.update({ text: 'Continue' });
  await waitFor(() => h.store.application(app.id).state === 'awaiting_reply');
  assert.equal(h.sent().filter((text) => text === 'Same response').length, 0);
});

test('concurrent approval clicks claim the application only once after profile I/O', async (t) => {
  const profile = deferred();
  const submitting = deferred();
  let starts = 0;
  const h = await harness(t, {
    profileLoader: () => profile.promise,
    apply: {
      async start() { starts++; return { state: 'started', sessionId: 'browser-1', schema: { fields: [] } }; },
      async submit() { return submitting.promise; },
    },
  });
  const pdfPath = await writePdf(h.directory);
  const hash = await hashFile(pdfPath);
  const app = await seedApplication(h.store, { patch: { pdf_path: pdfPath, pdf_hash: hash } });
  const callbackData = `ap:${app.id}:1:${hash.slice(0, 8)}`;
  const first = h.update({ callbackData });
  const second = h.update({ callbackData });
  profile.resolve(baseProfile());
  await Promise.all([first, second]);
  await waitFor(() => starts === 1);
  assert.equal(h.store.application(app.id).state, 'applying');
  submitting.resolve({ state: 'needs_check', message: 'Synthetic uncertain response.' });
  await waitFor(() => h.store.application(app.id).state === 'needs_check');
  assert.equal(starts, 1);
});

test('cancel during PDF export cannot revive an abandoned approval', async (t) => {
  const exporting = deferred();
  const exported = deferred();
  let h;
  h = await harness(t, {
    agent: {
      async createSession() { return { id: 'session-cancel' }; },
      async runTurn() {
        const app = h.store.applicationForJob(identity('a'));
        const directory = join(h.config.agentDir, 'resumes', 'agent-chosen-folder', 'v1');
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, 'resume.md'), '# Synthetic\n');
        await writeFile(join(directory, 'gaps.md'), '# Gaps\n');
        return { state: 'completed', startedAt: Date.now() };
      },
    },
    pdfExporter: async () => { exporting.resolve(); return exported.promise; },
  });
  await h.update({ callbackData: `draft:${h.store.tokenFor('job', identity('a'))}` });
  await exporting.promise;
  await h.update({ text: '/cancel' });
  exported.resolve({ path: 'synthetic.pdf', hash: 'a'.repeat(64) });
  await waitFor(() => h.store.activeTurn() === null);
  assert.equal(h.store.applicationForJob(identity('a')).state, 'cancelled');
  assert.equal(h.documents().length, 0);
});

test('/new command starts a draft from pasted requirements without a saved job', async (t) => {
  const prompts = [];
  let h;
  h = await harness(t, {
    agent: {
      async createSession() { return { id: 'new-session' }; },
      async runTurn(input) {
        prompts.push(input.text);
        const apps = h.store.applications();
        const app = apps[0];
        const directory = join(h.config.agentDir, 'resumes', 'robotics-ltd-junior-robotics-engineer', 'v1');
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, 'resume.md'), '# New resume\n');
        await writeFile(join(directory, 'gaps.md'), '# Gaps\n');
        return { state: 'completed', startedAt: Date.now(), text: 'Draft complete.', messageId: 'new-1' };
      },
    },
    pdfExporter: async ({ output }) => {
      await mkdir(join(h.config.agentDir, 'exports'), { recursive: true });
      await writeFile(output, '%PDF-1.4\nsynthetic\n%%EOF\n');
      return { path: output, hash: await hashFile(output) };
    },
  });

  await h.update({ text: '/new' });
  assert.match(h.lastSent(), /Paste the job requirements/);

  const requirements = [
    'Company: Robotics Ltd',
    'Role: Junior Robotics Engineer',
    'Build and program autonomous robots.',
    'Requirements: Python, ROS, Linux.',
  ].join('\n');
  await h.update({ text: requirements });
  await waitFor(() => h.store.applications().length > 0 && h.store.applications()[0].state === 'pdf_ready');

  const app = h.store.applications()[0];
  assert.match(app.company, /Robotics/);
  assert.match(app.title, /Robotics Engineer/);
  assert.match(app.slug, /robotics/);
  assert.equal(app.version, 1);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /Robotics Ltd/);
  assert.match(prompts[0], /Build and program autonomous robots/);
  assert.equal(h.documents().length, 1);
  assert.ok(h.sent().some((text) => /Drafting for/.test(text)));
});

test('/new reports nothing to cancel when awaitingNewVacancy is set and /cancel arrives', async (t) => {
  const h = await harness(t);
  await h.update({ text: '/new' });
  assert.match(h.lastSent(), /Paste the job requirements/);
  await h.update({ text: '/cancel' });
  assert.match(h.lastSent(), /New draft cancelled/);
  await h.update({ text: 'Some requirements text' });
  assert.match(h.lastSent(), /Nothing is waiting for chat input/);
});

test('/new extracts a posting URL from the pasted requirements when present', async (t) => {
  const prompts = [];
  let h;
  h = await harness(t, {
    agent: {
      async createSession() { return { id: 'url-session' }; },
      async runTurn(input) {
        prompts.push(input.text);
        const apps = h.store.applications();
        const app = apps[0];
        const directory = join(h.config.agentDir, 'resumes', 'agent-chosen-folder', 'v1');
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, 'resume.md'), '# Resume\n');
        await writeFile(join(directory, 'gaps.md'), '# Gaps\n');
        return { state: 'completed', startedAt: Date.now(), text: null, messageId: null };
      },
    },
    pdfExporter: async ({ output }) => {
      await mkdir(join(h.config.agentDir, 'exports'), { recursive: true });
      await writeFile(output, '%PDF-1.4\nsynthetic\n%%EOF\n');
      return { path: output, hash: await hashFile(output) };
    },
  });

  await h.update({ text: '/new' });
  const requirements = 'Company: Acme\nRole: SRE\nhttps://www.comeet.com/jobs/acme/X/sre.1\nBuild reliability tools.';
  await h.update({ text: requirements });
  await waitFor(() => h.store.applications().length > 0 && h.store.applications()[0].state === 'pdf_ready');

  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /https:\/\/www\.comeet\.com\/jobs\/acme\/X\/sre\.1/);
  const app = h.store.applications()[0];
  assert.equal(app.job_url, 'https://www.comeet.com/jobs/acme/X/sre.1');
});

test('/new falls back to generic slug when company and role cannot be parsed', async (t) => {
  let h;
  h = await harness(t, {
    agent: {
      async createSession() { return { id: 'generic-session' }; },
      async runTurn() {
        const apps = h.store.applications();
        const app = apps[0];
        const directory = join(h.config.agentDir, 'resumes', 'agent-chosen-folder', 'v1');
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, 'resume.md'), '# Resume\n');
        await writeFile(join(directory, 'gaps.md'), '# Gaps\n');
        return { state: 'completed', startedAt: Date.now(), text: null, messageId: null };
      },
    },
    pdfExporter: async ({ output }) => {
      await mkdir(join(h.config.agentDir, 'exports'), { recursive: true });
      await writeFile(output, '%PDF-1.4\nsynthetic\n%%EOF\n');
      return { path: output, hash: await hashFile(output) };
    },
  });

  await h.update({ text: '/new' });
  await h.update({ text: 'Build and operate cloud infrastructure with Kubernetes and Terraform.' });
  await waitFor(() => h.store.applications().length > 0 && h.store.applications()[0].state === 'pdf_ready');

  const app = h.store.applications()[0];
  assert.ok(app.slug.length > 0);
  assert.ok(h.sent().some((text) => /Drafting for/.test(text)));
});

test('a profile setup and a /new request carry on after a restart', async (t) => {
  const first = await harness(t);
  await first.update({ text: '/setup' });
  await first.update({ text: 'Dana' });
  const second = await harness(t, { restartOf: first });
  await second.update({ text: 'Levi' });
  assert.match(second.lastSent(), /^Email/);
  await second.update({ text: '/cancel' });
  await second.update({ text: '/new' });
  const third = await harness(t, { restartOf: first });
  await third.update({ text: '/cancel' });
  assert.match(third.lastSent(), /New draft cancelled/);
});

test('a requested change survives a restart; an approval waiting for the profile does not', async (t) => {
  const first = await harness(t);
  const app = await seedApplication(first.store, { state: 'pdf_ready' });
  const other = await seedApplication(first.store, { jobIdentity: identity('b'), slug: 'other', state: 'awaiting_profile' });
  await first.update({ callbackData: `rc:${app.id}:1` });
  first.store.recover();
  assert.equal(first.store.application(app.id).state, 'revision_requested');
  assert.equal(first.store.application(other.id).state, 'pdf_ready');
});

test('a setup answer given days later after a restart still goes to the wizard, never to a model', async (t) => {
  const first = await harness(t);
  await seedApplication(first.store, { state: 'drafting_failed' });
  await first.update({ text: '/setup' });
  await first.update({ text: 'Dana' });
  const later = Date.now() + 3 * 24 * 60 * 60_000;
  t.mock.method(Date, 'now', () => later);
  // The harness agent throws on any turn, and no draft may start from this answer.
  const second = await harness(t, { restartOf: first });
  await second.update({ text: 'Levi' });
  assert.match(second.lastSent(), /^Email/);
  assert.equal(first.store.applications()[0].state, 'drafting_failed');
  assert.equal(first.store.applications()[0].version, 1);
});

test('only the requirements given to /new are kept across a restart', () => {
  const settings = new Map();
  const store = {
    getSetting: (key) => settings.get(key) ?? null,
    setSetting: (key, value) => settings.set(key, value),
    clearSetting: (key) => settings.delete(key),
  };
  const first = createFlowState(store);
  first.setVacancy('saved-job', 'pasted');
  first.keepVacancy('new-draft', 'requirements');
  assert.equal(first.vacancy('saved-job'), 'pasted');
  const second = createFlowState(store);
  assert.equal(second.vacancy('saved-job'), undefined);
  assert.equal(second.vacancy('new-draft'), 'requirements');
});
