import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { comeetPosting } from '../../cv-preview/server/comeet-form.js';
import { inlineText } from './format.js';
import { profileComplete, profileFields } from './profile.js';

const demographic = /gender|sex\b|race\b|ethnic|veteran|disabilit|pronoun|religio|nationality|citizenship|date of birth|birth date|\bage\b/i;
const consent = /consent|privacy|terms\b|gdpr|acknowledg|agree|policy|marketing/i;

export function normalizeLabel(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function classifyLabel(label) {
  const text = normalizeLabel(label);
  if (!text) return null;
  if (demographic.test(text)) return 'sensitive';
  if (consent.test(text)) return 'consent';
  if (/^(your )?linkedin( profile)?( url| link)?$/.test(text)) return 'linkedin';
  if (/^(your )?(first name|given name|firstname)$/.test(text)) return 'firstName';
  if (/^(your )?(last name|family name|surname|lastname)$/.test(text)) return 'lastName';
  if (/^(full name|fullname|your name|your full name|name)$/.test(text)) return 'fullName';
  if (/^(your )?(city|town|locality)$/.test(text)) return 'city';
  if (/^(your )?country$/.test(text)) return 'country';
  if (/^(your )?(e mail|email)( address)?$/.test(text)) return 'email';
  if (/^(your )?(phone|mobile|mobile phone|telephone)( number)?$/.test(text)) return 'phone';
  return null;
}

function mappedValue(field, profile) {
  const classification = classifyLabel(field.label);
  if (field.kind === 'checkbox' || field.kind === 'file') return null;
  if (classification === 'sensitive' || classification === 'consent') return null;

  if (!['text', 'email', 'tel', 'url'].includes(field.kind)) return null;
  if (field.kind === 'email' && classification !== 'email') return null;
  if (field.kind === 'tel' && classification !== 'phone') return null;
  if (field.kind === 'url' && classification !== 'linkedin') return null;

  switch (classification) {
    case 'firstName': return profile.firstName;
    case 'lastName': return profile.lastName;
    case 'fullName': return [profile.firstName, profile.lastName].filter(Boolean).join(' ');
    case 'email': return profile.email;
    case 'phone': return profile.phone;
    case 'city': return profile.city;
    case 'country': return profile.country;
    case 'linkedin': return profile.linkedin;
    default: return null;
  }
}

export function resolveAnswers(schema, profile) {
  if (!schema || !Array.isArray(schema.fields)) return { ok: false, code: 'schema', message: 'The application form could not be read.' };
  if (Array.isArray(schema.unsupported) && schema.unsupported.length) {
    return { ok: false, code: 'unsupported', message: 'This form uses controls that cannot be completed safely.', labels: schema.unsupported.map((label) => inlineText(label, 120)).slice(0, 8) };
  }
  const files = schema.fields.filter((field) => field.kind === 'file');
  if (files.length !== 1) return { ok: false, code: 'unsupported', message: 'The form does not have exactly one resume upload field.' };
  if (!profileComplete(profile)) {
    const missing = profileFields.filter((field) => field.required && !profile?.[field.key]).map((field) => field.label);
    return { ok: false, code: 'profile_incomplete', message: 'The application profile is incomplete.', missing };
  }

  const answers = {};
  const unmappedRequired = [];
  for (const field of schema.fields) {
    if (field.kind === 'file') continue;
    const value = mappedValue(field, profile);
    if (field.kind === 'checkbox') {
      if (field.required) unmappedRequired.push(field);
      answers[field.id] = false;
      continue;
    }
    if (typeof value === 'string' && value.trim() && value.trim().length <= (field.maxLength || 10_000)) {
      answers[field.id] = value.trim();
      continue;
    }
    if (field.required) unmappedRequired.push(field);
    answers[field.id] = '';
  }

  if (unmappedRequired.length) {
    return {
      ok: false,
      code: 'unmapped_required',
      message: 'Some required fields cannot be answered confidently from the application profile.',
      labels: unmappedRequired.map((field) => inlineText(field.label || field.kind, 120)).slice(0, 8),
    };
  }
  return { ok: true, answers };
}

export function verifyApproval(app, { version, hash }) {
  if (!app) return { ok: false, message: 'This application record is missing.' };
  if (!['pdf_ready', 'approved'].includes(app.state)) return { ok: false, message: 'This resume is not waiting for approval.' };
  if (Number(app.version) !== Number(version)) return { ok: false, message: 'A newer resume version exists. Review and approve the current PDF.' };
  if (!app.pdf_hash || !hash || app.pdf_hash !== hash) return { ok: false, message: 'The PDF changed after review. Approve the current PDF again.' };
  return { ok: true };
}

function safePdfName(value) {
  const name = basename(String(value || 'resume.pdf'));
  if (!/^[\p{L}\p{N} _().-]+\.pdf$/iu.test(name)) return 'resume.pdf';
  return name.slice(0, 150);
}

export function createApplyService({
  applicationService, readProfile, logger = console,
}) {
  async function start({ job }) {
    let url;
    for (const candidate of [job?.apply_url, job?.job_url]) {
      try { url = comeetPosting(candidate).url; break; } catch {}
    }
    if (!url) {
      return { state: 'manual', message: 'This posting does not expose a direct Comeet application URL. Use the posting link below.', url: job?.job_url || job?.apply_url || null };
    }
    try {
      const result = await applicationService.run('start', { url });
      return {
        state: 'started',
        sessionId: result.session.id,
        schema: result.session.schema,
        url: result.session.url,
        company: result.session.company,
        title: result.session.title,
      };
    } catch (error) {
      return {
        state: error.status === 409 && /previous attempt/i.test(error.message) ? 'needs_check' : 'manual',
        message: error.message,
        url: job?.job_url || job?.apply_url || null,
      };
    }
  }

  async function submit({ app, sessionId, schema, pdfPath, version }) {
    let profile;
    try {
      profile = await readProfile();
    } catch {
      return { state: 'awaiting_profile', message: 'Run /setup to finish the application profile, then continue this application.' };
    }
    if (!profileComplete(profile)) {
      return { state: 'awaiting_profile', message: 'Run /setup to finish the application profile, then continue this application.' };
    }
    const resolved = resolveAnswers(schema, profile);
    if (!resolved.ok) {
      if (resolved.code !== 'profile_incomplete') await applicationService.run('cancel', { id: sessionId }).catch(() => {});
      return { state: 'manual', ...resolved };
    }

    let info;
    try {
      info = await stat(pdfPath);
    } catch {
      return { state: 'manual', message: 'The approved PDF is missing. Approve a fresh export.' };
    }
    if (!info.isFile() || info.size < 10 || info.size > 5 * 1024 * 1024) {
      return { state: 'manual', message: 'The approved PDF is missing or larger than 5 MB.' };
    }
    const buffer = await readFile(pdfPath);
    if (buffer.subarray(0, 5).toString() !== '%PDF-') {
      return { state: 'manual', message: 'The approved file is not a PDF.' };
    }
    if (!app || !app.pdf_hash) {
      return { state: 'pdf_ready', message: 'The approved PDF record is missing. Approve the current file again.' };
    }
    if (Number(app.version) !== Number(version)) {
      return { state: 'pdf_ready', message: 'A newer resume version exists. Review and approve the current PDF.' };
    }
    const bufferHash = createHash('sha256').update(buffer).digest('hex');
    if (bufferHash !== app.pdf_hash) {
      return { state: 'pdf_ready', message: 'The PDF changed after review. Approve the current file again.' };
    }
    try {
      const result = await applicationService.run('submit', {
        id: sessionId,
        answers: resolved.answers,
        pdf: { name: safePdfName(basename(pdfPath)), base64: buffer.toString('base64') },
        submission_approved: true,
      });
      const state = result.session?.state;
      if (state === 'submitted') {
        return { state: 'submitted', message: 'Comeet showed its submission confirmation.' };
      }
      if (state === 'unknown' || state === 'verification_required') {
        return {
          state: 'needs_check',
          message: state === 'verification_required'
            ? 'A verification step or CAPTCHA blocked confirmation. Complete it in the visible browser, then use Check status. Do not resubmit.'
            : 'The application request may have been sent, but confirmation is uncertain. Check the visible browser or the employer. Do not resubmit.',
        };
      }
      if (state === 'validation_failed') {
        return { state: 'manual', message: 'The form did not validate. Complete it manually on Comeet; nothing was confirmed as submitted.' };
      }
      return { state: 'manual', message: 'The application was not confirmed. Review the posting and complete it manually.' };
    } catch (error) {
      if (error.status === 400 || error.status === 422) {
        await applicationService.run('cancel', { id: sessionId }).catch(() => {});
        return { state: 'manual', message: error.message };
      }
      if (error.status === 409 && /expired|close the current application/i.test(error.message)) {
        return { state: 'manual', message: 'The application session closed before submission. Complete this application manually from the posting; nothing was sent.' };
      }
      logger.warn?.('Application submission ended without a confirmed result.', error);
      return { state: 'needs_check', message: 'The outcome is uncertain. Check the visible browser or the employer; do not resubmit.' };
    } finally {
      buffer.fill(0);
    }
  }

  async function checkStatus({ sessionId } = {}) {
    if (!sessionId) return { state: 'needs_check', message: 'No browser session is associated with this application. Verify it with the employer; do not resubmit.' };
    try {
      const result = await applicationService.run('active', {});
      if (!result.session) return { state: 'needs_check', message: 'No local application browser session is open. Check the employer or the posting directly.' };
      if (result.session.id !== sessionId) return { state: 'needs_check', message: 'The open browser belongs to a different application. Verify this application with the employer; do not resubmit.' };
      const state = result.session.state;
      if (state === 'submitted') {
        await applicationService.close().catch(() => {});
        return { state: 'submitted', message: 'Comeet still shows the submission confirmation.' };
      }
      if (state === 'validation_failed') return { state: 'manual', message: 'The form reported validation errors. Complete it manually.' };
      if (state === 'ready') return { state: 'needs_check', message: 'The form is open but was not confirmed. Check it in the visible browser.' };
      return { state: 'needs_check', message: `Application state: ${state}. Do not resubmit; check the visible browser or the employer.` };
    } catch (error) {
      return { state: 'needs_check', message: error.message };
    }
  }

  return { start, submit, checkStatus, close: () => (applicationService.shutdown ?? applicationService.close)() };
}

export function manualLink(job) {
  const url = job?.job_url || job?.apply_url;
  return typeof url === 'string' && /^https:\/\//.test(url) ? url : null;
}
