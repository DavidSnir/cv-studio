import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createApplicationService } from '../../cv-preview/server/job-application.js';
import {
  classifyLabel, createApplyService, manualLink, normalizeLabel, resolveAnswers, verifyApproval,
} from '../src/apply.js';
import { baseProfile, errorWithStatus, job, temporaryDirectory } from './helpers.js';

function field(id, kind, label, overrides = {}) {
  return { id, kind, label, required: false, ...overrides };
}

function schema(fields, unsupported = []) {
  return {
    fields: [field('cv', 'file', 'Resume', { required: true }), ...fields],
    unsupported,
  };
}

function fakeApplication({ startResult, submitResult, activeResult, startError, submitError, activeError } = {}) {
  const calls = [];
  return {
    calls,
    service: {
      async run(operation, payload) {
        calls.push({ operation, payload });
        if (operation === 'start') {
          if (startError) throw startError;
          return startResult;
        }
        if (operation === 'submit') {
          if (submitError) throw submitError;
          return submitResult;
        }
        if (operation === 'active') {
          if (activeError) throw activeError;
          return activeResult;
        }
        if (operation === 'cancel') return { session: null };
        throw new Error(`Unexpected operation: ${operation}`);
      },
      async close() { calls.push({ operation: 'close' }); },
    },
  };
}

function serviceWith(profile = baseProfile(), overrides = {}) {
  const application = fakeApplication(overrides);
  const apply = createApplyService({
    applicationService: application.service,
    readProfile: overrides.readProfile || (async () => profile),
    logger: overrides.logger || { warn() {} },
  });
  return { apply, calls: application.calls };
}

async function pdfFile(directory, name = 'resume.pdf', content = '%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n') {
  const path = join(directory, name);
  await writeFile(path, content);
  return path;
}

async function approvedApp(path, version) {
  const buffer = await readFile(path);
  return {
    state: 'pdf_ready',
    version,
    pdf_hash: createHash('sha256').update(buffer).digest('hex'),
  };
}

test('normalizeLabel and classifyLabel identify supported, sensitive, and unknown fields', () => {
  assert.equal(normalizeLabel('  First   Name’s  '), 'first names');
  assert.equal(normalizeLabel(null), '');
  assert.equal(classifyLabel(''), null);
  assert.equal(classifyLabel('First name *'), 'firstName');
  assert.equal(classifyLabel('Given Name'), 'firstName');
  assert.equal(classifyLabel('Last name'), 'lastName');
  assert.equal(classifyLabel('Family name'), 'lastName');
  assert.equal(classifyLabel('Surname'), 'lastName');
  assert.equal(classifyLabel('Full name'), 'fullName');
  assert.equal(classifyLabel('Your full name'), 'fullName');
  assert.equal(classifyLabel('Name'), 'fullName');
  assert.equal(classifyLabel('E-mail'), 'email');
  assert.equal(classifyLabel('Email address'), 'email');
  assert.equal(classifyLabel('Mobile phone'), 'phone');
  assert.equal(classifyLabel('Telephone'), 'phone');
  assert.equal(classifyLabel('Town'), 'city');
  assert.equal(classifyLabel('Country'), 'country');
  assert.equal(classifyLabel('Country code'), null);
  assert.equal(classifyLabel('LinkedIn profile URL'), 'linkedin');
  assert.equal(classifyLabel('Gender'), 'sensitive');
  assert.equal(classifyLabel('Date of birth'), 'sensitive');
  assert.equal(classifyLabel('Citizenship'), 'sensitive');
  assert.equal(classifyLabel('Age'), 'sensitive');
  assert.equal(classifyLabel('Privacy policy consent'), 'consent');
  assert.equal(classifyLabel('I agree to the terms'), 'consent');
  assert.equal(classifyLabel('How did you hear about us?'), null);
});

test('resolveAnswers maps a complete profile and preserves every field id', () => {
  const resolved = resolveAnswers(schema([
    field('first', 'text', 'First name', { required: true }),
    field('last', 'text', 'Last name', { required: true }),
    field('email', 'email', 'Email', { required: true }),
    field('phone', 'tel', 'Phone number', { required: true }),
    field('city', 'text', 'City', { required: true }),
    field('country', 'text', 'Country', { required: true }),
    field('full', 'text', 'Full name'),
    field('linkedin', 'url', 'LinkedIn'),
    field('cover', 'textarea', 'Cover letter'),
    field('news', 'checkbox', 'Send me news'),
  ]), baseProfile());

  assert.equal(resolved.ok, true);
  assert.deepEqual(resolved.answers, {
    first: 'Dana',
    last: 'Levi',
    email: 'dana@example.com',
    phone: '+972 50 123 4567',
    city: 'Tel Aviv',
    country: 'Israel',
    full: 'Dana Levi',
    linkedin: 'https://www.linkedin.com/in/dana-levi',
    cover: '',
    news: false,
  });
});

test('required selects and radios fall back even when an option matches the profile', () => {
  const usProfile = baseProfile({ country: 'United States', city: 'Tel Aviv' });
  const country = resolveAnswers(schema([
    field('country', 'select', 'Country', {
      required: true,
      options: [{ id: 'usa', label: 'USA' }, { id: 'il', label: 'Israel' }],
    }),
    field('city', 'select', 'City', {
      required: true,
      options: [{ id: 'tlv', label: 'Tel Aviv' }, { id: 'jlm', label: 'Jerusalem' }],
    }),
  ]), usProfile);
  assert.equal(country.ok, false);
  assert.deepEqual(country.labels, ['Country', 'City']);

  const radio = resolveAnswers(schema([
    field('country', 'radio', 'Country', {
      required: true,
      options: [{ id: 'il', label: 'Israel' }, { id: 'gb', label: 'United Kingdom' }],
    }),
  ]), baseProfile({ country: 'Israel' }));
  assert.equal(radio.ok, false);
  assert.deepEqual(radio.labels, ['Country']);
});

test('resolveAnswers refuses disabled options that would otherwise match', () => {
  const resolved = resolveAnswers(schema([
    field('country', 'select', 'Country', {
      required: true,
      options: [{ id: 'il', label: 'Israel', disabled: true }],
    }),
  ]), baseProfile());
  assert.equal(resolved.ok, false);
  assert.equal(resolved.code, 'unmapped_required');
  assert.deepEqual(resolved.labels, ['Country']);
});

test('resolveAnswers stops on unsupported controls and missing or duplicate uploads', () => {
  const unsupported = resolveAnswers({
    fields: [field('cv', 'file', 'Resume')],
    unsupported: ['Custom form widget', 'x'.repeat(500)],
  }, baseProfile());
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.code, 'unsupported');
  assert.equal(unsupported.labels.length, 2);
  assert.ok(unsupported.labels[1].length <= 120);

  assert.equal(resolveAnswers({ fields: [] }, baseProfile()).code, 'unsupported');
  assert.equal(resolveAnswers({ fields: [field('cv', 'file', 'Resume'), field('other', 'file', 'Portfolio')] }, baseProfile()).code, 'unsupported');
  assert.equal(resolveAnswers({ fields: [], unsupported: [] }, baseProfile()).code, 'unsupported');
  assert.equal(resolveAnswers(null, baseProfile()).code, 'schema');
});

test('resolveAnswers refuses incomplete profiles before mapping any answers', () => {
  const resolved = resolveAnswers(schema([
    field('first', 'text', 'First name', { required: true }),
  ]), baseProfile({ email: '', country: '' }));
  assert.equal(resolved.ok, false);
  assert.equal(resolved.code, 'profile_incomplete');
  assert.deepEqual(resolved.missing, ['Email', 'Country']);
});

test('resolveAnswers sends required custom, sensitive, and consent fields to manual fallback', () => {
  const resolved = resolveAnswers(schema([
    field('why', 'textarea', 'Why do you want this role?', { required: true }),
    field('gender', 'select', 'Gender', {
      required: true,
      options: [{ id: 'x', label: 'X' }],
    }),
    field('consent', 'checkbox', 'I agree to the privacy policy', { required: true }),
    field('office', 'select', 'Preferred office', {
      required: true,
      options: [{ id: 'tlv', label: 'Tel Aviv' }],
    }),
    field('comments', 'textarea', 'Anything else?'),
    field('updates', 'checkbox', 'Send me updates'),
  ]), baseProfile());

  assert.equal(resolved.ok, false);
  assert.equal(resolved.code, 'unmapped_required');
  assert.deepEqual(resolved.labels, [
    'Why do you want this role?',
    'Gender',
    'I agree to the privacy policy',
    'Preferred office',
  ]);
});

test('resolveAnswers never truncates contact data or guesses a URL', () => {
  const resolved = resolveAnswers(schema([
    field('site', 'url', 'Portfolio'),
    field('first', 'text', 'First name', { maxLength: 3 }),
    field('linkedin', 'url', 'LinkedIn', { maxLength: 20 }),
  ]), baseProfile());
  assert.equal(resolved.answers.site, '');
  assert.equal(resolved.answers.first, '');
  assert.equal(resolved.answers.linkedin, '');
  assert.equal(resolveAnswers(schema([field('first', 'text', 'First name', { required: true, maxLength: 3 })]), baseProfile()).ok, false);
});

test('custom contact-like labels and input types never authorize invented answers', () => {
  for (const [kind, label] of [
    ['email', 'Referrer email'], ['email', 'Contact'], ['tel', 'Manager phone'],
    ['text', 'Emergency contact first name'], ['text', 'Country of birth'],
    ['url', 'Referrer LinkedIn'], ['number', 'Phone number'], ['textarea', 'Email'],
  ]) {
    assert.equal(resolveAnswers(schema([field('custom', kind, label, { required: true })]), baseProfile()).ok, false, label);
    assert.equal(resolveAnswers(schema([field('custom', kind, label)]), baseProfile()).answers.custom, '', label);
  }
  assert.deepEqual(resolveAnswers(schema([
    field('country', 'select', 'Country', { options: [{ id: 'il', label: 'Israel' }] }),
    field('city', 'radio', 'City', { options: [{ id: 'tlv', label: 'Tel Aviv' }] }),
  ]), baseProfile()).answers, { country: '', city: '' });
});

test('start tries job_url when apply_url is unsupported', async () => {
  const { apply, calls } = serviceWith(baseProfile(), {
    startResult: { session: { id: 'session-1', schema: schema([]) } },
  });
  const result = await apply.start({ job: job('a'.repeat(64), { apply_url: 'https://example.com/apply' }) });
  assert.equal(result.state, 'started');
  assert.equal(calls[0].payload.url, job('a'.repeat(64)).job_url);
});

test('verifyApproval requires a current state, version, and reviewed PDF hash', () => {
  const hash = 'a'.repeat(64);
  const app = { state: 'pdf_ready', version: 2, pdf_hash: hash };
  assert.equal(verifyApproval(app, { version: 2, hash }).ok, true);
  assert.equal(verifyApproval({ ...app, state: 'approved' }, { version: 2, hash }).ok, true);
  assert.match(verifyApproval(null, { version: 2, hash }).message, /missing/);
  assert.match(verifyApproval({ ...app, state: 'drafting' }, { version: 2, hash }).message, /not waiting/);
  assert.match(verifyApproval(app, { version: 1, hash }).message, /newer resume/);
  assert.match(verifyApproval(app, { version: 2, hash: 'b'.repeat(64) }).message, /changed/);
  assert.match(verifyApproval({ ...app, pdf_hash: null }, { version: 2, hash }).message, /changed/);
  assert.match(verifyApproval(app, { version: 2, hash: null }).message, /changed/);
});

test('manualLink exposes only HTTPS posting links', () => {
  assert.equal(manualLink({ job_url: 'https://www.comeet.com/jobs/acme/A0.001/dev.123' }), 'https://www.comeet.com/jobs/acme/A0.001/dev.123');
  assert.equal(manualLink({ apply_url: 'https://www.comeet.com/jobs/acme/A0.001/dev.123' }), 'https://www.comeet.com/jobs/acme/A0.001/dev.123');
  assert.equal(manualLink({ job_url: 'http://www.comeet.com/jobs/acme/A0.001/dev.123' }), null);
  assert.equal(manualLink({ job_url: 'javascript:alert(1)' }), null);
  assert.equal(manualLink({ job_url: null, apply_url: null }), null);
  assert.equal(manualLink(null), null);
});

test('start falls back to manual for anything other than a direct Comeet posting', async () => {
  const { apply, calls } = serviceWith();
  const external = job('a'.repeat(64), {
    job_url: 'https://example.com/careers/123',
    apply_url: 'https://example.com/careers/123/apply',
  });
  const result = await apply.start({ job: external });
  assert.equal(result.state, 'manual');
  assert.match(result.message, /does not expose a direct Comeet/);
  assert.equal(result.url, 'https://example.com/careers/123');
  assert.deepEqual(calls, []);
});

test('start distinguishes an existing attempt from a generic manual fallback', async () => {
  const existing = serviceWith(baseProfile(), {
    startError: errorWithStatus('A previous attempt for this job is unknown. Verify it with the employer before applying manually.', 409),
  });
  const existingResult = await existing.apply.start({ job: job('b'.repeat(64)) });
  assert.equal(existingResult.state, 'needs_check');
  assert.match(existingResult.message, /previous attempt/i);

  const unavailable = serviceWith(baseProfile(), {
    startError: errorWithStatus('No browser is installed.', 503),
  });
  const unavailableResult = await unavailable.apply.start({ job: job('c'.repeat(64)) });
  assert.equal(unavailableResult.state, 'manual');
  assert.equal(unavailableResult.message, 'No browser is installed.');
  assert.equal(unavailableResult.url, job('c'.repeat(64)).job_url);
  assert.deepEqual(unavailable.calls[0], {
    operation: 'start',
    payload: { url: 'https://www.comeet.com/jobs/acme/A0.001/dev.123' },
  });
});

test('start returns the opened session, schema, and posting metadata', async () => {
  const openedSchema = { fields: [field('cv', 'file', 'Resume')], unsupported: [] };
  const { apply, calls } = serviceWith(baseProfile(), {
    startResult: {
      session: {
        id: 'session-1',
        schema: openedSchema,
        url: 'https://www.comeet.com/jobs/acme/A0.001/dev.123',
        company: 'Acme',
        title: 'DevOps Engineer',
      },
    },
  });
  const result = await apply.start({ job: job('d'.repeat(64)) });
  assert.deepEqual(result, {
    state: 'started',
    sessionId: 'session-1',
    schema: openedSchema,
    url: 'https://www.comeet.com/jobs/acme/A0.001/dev.123',
    company: 'Acme',
    title: 'DevOps Engineer',
  });
  assert.equal(calls.length, 1);
});

test('submit waits for a complete profile without touching the form session', async () => {
  const missing = fakeApplication();
  const missingApply = createApplyService({
    applicationService: missing.service,
    readProfile: async () => null,
    logger: { warn() {} },
  });
  const missingResult = await missingApply.submit({
    sessionId: 'session-1',
    schema: schema([]),
    pdfPath: 'missing.pdf',
    version: 1,
  });
  assert.equal(missingResult.state, 'awaiting_profile');
  assert.deepEqual(missing.calls, []);

  const incomplete = fakeApplication();
  const incompleteApply = createApplyService({
    applicationService: incomplete.service,
    readProfile: async () => baseProfile({ phone: '' }),
    logger: { warn() {} },
  });
  const incompleteResult = await incompleteApply.submit({
    sessionId: 'session-1',
    schema: schema([]),
    pdfPath: 'missing.pdf',
    version: 1,
  });
  assert.equal(incompleteResult.state, 'awaiting_profile');
  assert.deepEqual(incomplete.calls, []);
});

test('submit cancels the form session when required answers cannot be resolved', async () => {
  const { apply, calls } = serviceWith();
  const result = await apply.submit({
    sessionId: 'session-1',
    schema: schema([field('why', 'textarea', 'Why this role?', { required: true })]),
    pdfPath: 'missing.pdf',
    version: 1,
  });
  assert.equal(result.state, 'manual');
  assert.equal(result.code, 'unmapped_required');
  assert.deepEqual(result.labels, ['Why this role?']);
  assert.deepEqual(calls.map((call) => call.operation), ['cancel']);
  assert.deepEqual(calls[0].payload, { id: 'session-1' });
});

test('submit refuses missing, empty, oversized, and non-PDF files before submitting', async (t) => {
  const directory = await temporaryDirectory(t);
  const valid = schema([]);
  const { apply, calls } = serviceWith();

  const missing = await apply.submit({ sessionId: 'session-1', schema: valid, pdfPath: join(directory, 'absent.pdf'), version: 1 });
  assert.equal(missing.state, 'manual');
  assert.match(missing.message, /missing/);

  const empty = await pdfFile(directory, 'empty.pdf', '');
  const emptyResult = await apply.submit({ sessionId: 'session-1', schema: valid, pdfPath: empty, version: 1 });
  assert.match(emptyResult.message, /missing or larger/);

  const oversized = await pdfFile(directory, 'large.pdf', `%PDF-${'x'.repeat(5 * 1024 * 1024)}`);
  const oversizedResult = await apply.submit({ sessionId: 'session-1', schema: valid, pdfPath: oversized, version: 1 });
  assert.match(oversizedResult.message, /larger than 5 MB/);

  const text = await pdfFile(directory, 'resume.txt', 'this is not a PDF at all');
  const textResult = await apply.submit({ sessionId: 'session-1', schema: valid, pdfPath: text, version: 1 });
  assert.match(textResult.message, /not a PDF/);

  assert.deepEqual(calls, []);
});

test('submit returns pdf_ready when the approved file or version no longer matches', async (t) => {
  const directory = await temporaryDirectory(t);
  const path = await pdfFile(directory);
  const validSchema = schema([]);
  const approved = await approvedApp(path, 2);

  const cases = [
    ['missing record', undefined, 2, /record is missing/],
    ['stale version', approved, 1, /newer resume version/],
    ['changed hash', { ...approved, pdf_hash: 'a'.repeat(64) }, 2, /changed after review/],
  ];
  for (const [label, app, version, message] of cases) {
    const { apply, calls } = serviceWith();
    const result = await apply.submit({
      app, sessionId: 'session-1', schema: validSchema, pdfPath: path, version,
    });
    assert.equal(result.state, 'pdf_ready', label);
    assert.match(result.message, message, label);
    assert.deepEqual(calls, [], label);
  }

  await writeFile(path, '%PDF-1.4\nchanged after approval\n%%EOF\n');
  const rewritten = serviceWith();
  const rewrittenResult = await rewritten.apply.submit({
    app: approved, sessionId: 'session-1', schema: validSchema, pdfPath: path, version: 2,
  });
  assert.equal(rewrittenResult.state, 'pdf_ready');
  assert.match(rewrittenResult.message, /changed after review/);
  assert.deepEqual(rewritten.calls, []);
});

test('submit maps every service outcome to a safe application state', async (t) => {
  const directory = await temporaryDirectory(t);
  const path = await pdfFile(directory, 'Dana Resume (v1).pdf');
  const validSchema = schema([
    field('first', 'text', 'First name', { required: true }),
    field('news', 'checkbox', 'Send me news'),
  ]);

  const outcomes = [
    ['submitted', 'submitted'],
    ['unknown', 'needs_check'],
    ['verification_required', 'needs_check'],
    ['validation_failed', 'manual'],
    ['cancelled', 'manual'],
  ];
  for (const [serviceState, expected] of outcomes) {
    const { apply, calls } = serviceWith(baseProfile(), {
      submitResult: { session: { state: serviceState } },
    });
    const result = await apply.submit({
      app: await approvedApp(path, 3),
      sessionId: 'session-1', schema: validSchema, pdfPath: path, version: 3,
    });
    assert.equal(result.state, expected, serviceState);
    if (expected === 'needs_check') assert.match(result.message, /do not resubmit/i);
    assert.equal(calls[0].operation, 'submit');
    assert.deepEqual(calls[0].payload.answers, { first: 'Dana', news: false });
    assert.equal(calls[0].payload.id, 'session-1');
    assert.equal(calls[0].payload.submission_approved, true);
    assert.match(calls[0].payload.pdf.name, /^Dana Levi( - .+)?\.pdf$/);
    assert.match(calls[0].payload.pdf.base64, /^JVBERi0/);
  }

  const uncertain = serviceWith(baseProfile(), {
    submitResult: { session: { state: 'verification_required' } },
  });
  assert.match((await uncertain.apply.submit({
    app: await approvedApp(path, 1),
    sessionId: 'session-1', schema: validSchema, pdfPath: path, version: 1,
  })).message, /CAPTCHA/);
});

test('submit handles validation errors, expired sessions, and unexpected failures conservatively', async (t) => {
  const directory = await temporaryDirectory(t);
  const path = await pdfFile(directory);
  const validSchema = schema([]);
  const approved = await approvedApp(path, 1);

  const invalid = serviceWith(baseProfile(), {
    submitError: errorWithStatus('Check the required answer: Why this role?', 400),
  });
  const invalidResult = await invalid.apply.submit({
    app: approved, sessionId: 'session-1', schema: validSchema, pdfPath: path, version: 1,
  });
  assert.equal(invalidResult.state, 'manual');
  assert.match(invalidResult.message, /Why this role/);
  assert.deepEqual(invalid.calls.map((call) => call.operation), ['submit', 'cancel']);

  const expired = serviceWith(baseProfile(), {
    submitError: errorWithStatus('This application session expired. Check any previous attempt before starting again.', 409),
  });
  const expiredResult = await expired.apply.submit({
    app: approved, sessionId: 'session-1', schema: validSchema, pdfPath: path, version: 1,
  });
  assert.equal(expiredResult.state, 'manual');
  assert.match(expiredResult.message, /complete this application manually/i);
  assert.deepEqual(expired.calls.map((call) => call.operation), ['submit']);

  const warnings = [];
  const failed = serviceWith(baseProfile(), {
    submitError: new Error('socket closed'),
    logger: { warn: (...args) => warnings.push(args) },
  });
  const failedResult = await failed.apply.submit({
    app: approved, sessionId: 'session-1', schema: validSchema, pdfPath: path, version: 1,
  });
  assert.equal(failedResult.state, 'needs_check');
  assert.match(failedResult.message, /outcome is uncertain/i);
  assert.equal(warnings.length, 1);
});

test('checkStatus reconciles the visible session and closes a confirmed submission', async () => {
  const submitted = serviceWith(baseProfile(), { activeResult: { session: { id: 'session-1', state: 'submitted' } } });
  assert.equal((await submitted.apply.checkStatus({ sessionId: 'session-1' })).state, 'submitted');
  assert.deepEqual(submitted.calls.map((call) => call.operation), ['active', 'close']);

  const validation = serviceWith(baseProfile(), { activeResult: { session: { id: 'session-1', state: 'validation_failed' } } });
  assert.equal((await validation.apply.checkStatus({ sessionId: 'session-1' })).state, 'manual');

  const ready = serviceWith(baseProfile(), { activeResult: { session: { id: 'session-1', state: 'ready' } } });
  const readyResult = await ready.apply.checkStatus({ sessionId: 'session-1' });
  assert.equal(readyResult.state, 'needs_check');
  assert.match(readyResult.message, /visible browser/);

  const unknown = serviceWith(baseProfile(), { activeResult: { session: { id: 'session-1', state: 'unknown' } } });
  assert.match((await unknown.apply.checkStatus({ sessionId: 'session-1' })).message, /Do not resubmit/);

  const missing = serviceWith(baseProfile(), { activeResult: { session: null } });
  assert.match((await missing.apply.checkStatus({ sessionId: 'session-1' })).message, /No local application browser session/);

  const failed = serviceWith(baseProfile(), { activeError: new Error('browser crashed') });
  const failedResult = await failed.apply.checkStatus({ sessionId: 'session-1' });
  assert.equal(failedResult.state, 'needs_check');
  assert.equal(failedResult.message, 'browser crashed');
});

test('status never claims another application outcome or closes its browser', async () => {
  const wrong = serviceWith(baseProfile(), { activeResult: { session: { id: 'another-session', state: 'submitted' } } });
  assert.equal((await wrong.apply.checkStatus({ sessionId: 'session-1' })).state, 'needs_check');
  assert.deepEqual(wrong.calls.map((call) => call.operation), ['active']);
  const missing = serviceWith();
  assert.equal((await missing.apply.checkStatus()).state, 'needs_check');
  assert.deepEqual(missing.calls, []);
});

test('close delegates to the shared application service', async () => {
  const { apply, calls } = serviceWith();
  await apply.close();
  assert.deepEqual(calls, [{ operation: 'close' }]);
});

test('Telegram and CV Preview share durable duplicate-attempt protection', async (t) => {
  const directory = await temporaryDirectory(t);
  const path = await pdfFile(directory);
  const open = async (_posting, { beforeSend }) => ({
    schema: schema([field('first', 'text', 'First name', { required: true })]),
    company: 'Synthetic Acme', title: 'Synthetic role',
    async submit() { await beforeSend(); return { state: 'submitted' }; },
    async status() { return { state: 'submitted' }; },
    async close() {},
  });
  const telegramController = createApplicationService(directory, { open });
  const previewController = createApplicationService(directory, { open });
  t.after(async () => { await telegramController.close(); await previewController.close(); });
  const apply = createApplyService({ applicationService: telegramController, readProfile: async () => baseProfile() });
  const firstJob = job('a'.repeat(64));
  const started = await apply.start({ job: firstJob });
  assert.equal((await apply.submit({
    app: await approvedApp(path, 1), sessionId: started.sessionId, schema: started.schema, pdfPath: path, version: 1,
  })).state, 'submitted');
  await assert.rejects(previewController.run('start', { url: firstJob.job_url }), /previous attempt/);
  await telegramController.close();

  const secondJob = job('b'.repeat(64), {
    job_url: 'https://www.comeet.com/jobs/acme/A0.001/dev.124',
    apply_url: 'https://www.comeet.com/jobs/acme/A0.001/dev.124',
  });
  const previewSession = await previewController.run('start', { url: secondJob.job_url });
  await previewController.run('submit', {
    id: previewSession.session.id, answers: { first: 'Dana' },
    pdf: { name: 'resume.pdf', base64: (await readFile(path)).toString('base64') }, submission_approved: true,
  });
  assert.equal((await apply.start({ job: secondJob })).state, 'needs_check');
});
