/* global window, document, getComputedStyle */ // used only inside page.evaluate() callbacks (browser context)
import { chromium } from 'playwright';

const hosts = new Set(['comeet.com', 'www.comeet.com', 'comeet.co', 'www.comeet.co', 'careers.comeet.com', 'careers.comeet.co']);
const uid = /^(?:[a-z\d]{2,12}\.[a-z\d]{3,12}|[a-f\d-]{36})$/i;
export const applicationError = (status, message) => Object.assign(new Error(message), { status });

export function comeetPosting(value) {
  try {
    if (typeof value !== 'string' || value.length > 2000) throw new Error();
    const url = new URL(value);
    const parts = url.pathname.replace(/\/$/, '').split('/').slice(1);
    const ids = parts.slice(3).filter((part) => uid.test(part));
    if (url.protocol !== 'https:' || !hosts.has(url.hostname) || url.port || url.username || url.password ||
        !['jobs', 'careers'].includes(parts[0]) || ![4, 5].includes(parts.length) ||
        !uid.test(parts[2]) || ids.length !== 1 || parts.some((part) => !/^[a-z\d._-]+$/i.test(part))) throw new Error();
    return { url: `${url.origin}/${parts.join('/')}`, companyId: parts[2], positionId: ids[0] };
  } catch { throw applicationError(400, 'Use a direct HTTPS Comeet job posting URL, not a company board or external careers page.'); }
}

// Executed in the real application iframe. Read labels and constraints, never candidate values.
export function inspectForm() {
  const form = document.querySelector('#applyForm');
  if (!form) throw new Error('Application form unavailable');
  const clean = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 2000);
  const visible = (element) => !!element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden';
  const label = (element) => clean(element.getAttribute('aria-label') || [...element.labels || []].map((item) => item.innerText).join(' ') || element.name || element.id);
  const controls = [...form.querySelectorAll('input, select, textarea')].filter((element) =>
    !element.disabled && element.type !== 'hidden' && (visible(element) || element.type === 'file'));
  if (controls.length > 100) throw new Error('Too many form controls');
  const fields = [];
  const radios = new Map();
  const unsupported = [];
  for (const [index, element] of controls.entries()) {
    const id = `f${index}`;
    element.setAttribute('data-cv-field', id);
    const kind = element.tagName === 'TEXTAREA' ? 'textarea' : element.tagName === 'SELECT' ? 'select' : element.type;
    if (kind === 'radio') {
      if (!element.name) { unsupported.push('An unnamed radio question'); continue; }
      let group = radios.get(element.name);
      if (!group) {
        group = { id, kind, label: clean(element.name), required: false, options: [] };
        radios.set(element.name, group); fields.push(group);
      }
      group.required ||= element.required;
      group.options.push({ id, label: label(element) });
      continue;
    }
    if (!['text', 'email', 'tel', 'url', 'number', 'date', 'textarea', 'select', 'checkbox', 'file'].includes(kind) ||
        (kind === 'select' && element.multiple) || (kind === 'file' && (element.name !== 'cv' || element.multiple))) {
      // Extra optional attachments may be omitted, but never ignore a required attachment.
      if (element.required || kind !== 'file') unsupported.push(label(element) || 'Unknown form control');
      continue;
    }
    const field = { id, kind, label: label(element), required: !!element.required };
    if (['text', 'email', 'tel', 'url', 'textarea'].includes(kind)) field.maxLength = Math.min(element.maxLength > 0 ? element.maxLength : 10000, 10000);
    if (kind === 'select') {
      field.options = [...element.options].map((option) => ({ id: option.value, label: clean(option.text), disabled: option.disabled }));
      if (field.options.length > 100 || new Set(field.options.map((option) => option.id)).size !== field.options.length) unsupported.push(field.label);
    }
    if (element.getAttribute('pattern')) field.pattern = element.getAttribute('pattern').slice(0, 500);
    if (kind === 'number' || kind === 'date') for (const key of ['min', 'max', 'step']) if (element[key]) field[key] = element[key];
    fields.push(field);
  }
  const custom = [...form.querySelectorAll('[contenteditable="true"], [role="combobox"]:not(input):not(select), [role="checkbox"]:not(input)')];
  if (custom.some((element) => !(element.matches('button.iti__selected-country[role="combobox"]') && element.closest('.iti')?.querySelector('input[type="tel"]')))) unsupported.push('Custom form widget');
  if (fields.filter((field) => field.kind === 'file').length !== 1) unsupported.push('A single resume upload field is required');
  // Collapsed questionnaires must be opened manually before they can be reviewed.
  if ([...form.querySelectorAll('input[required], select[required], textarea[required]')].some((element) =>
    !element.disabled && element.type !== 'hidden' && element.type !== 'file' && !visible(element))) unsupported.push('A hidden required question');
  const links = [...form.querySelectorAll('a[href]')].flatMap((anchor) => {
    try { const url = new URL(anchor.href); return url.protocol === 'https:' && !url.username && !url.password ? [{ label: clean(anchor.innerText) || 'Form link', url: url.href }] : []; }
    catch { return []; }
  }).slice(0, 20);
  return { fields, unsupported, notice: form.innerText.slice(0, 20000), links };
}

const staticHosts = new Set(['code.jquery.com', 'maxcdn.bootstrapcdn.com', 'cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com', 'www.gstatic.com']);
function recaptcha(url) { return ['www.google.com', 'www.recaptcha.net'].includes(url.hostname) && /^\/recaptcha\//.test(url.pathname); }

// Only the page's own multipart application request may send candidate data. No API call is constructed here.
export function requestPolicy(request, posting, { approved, sent, applicationFrame }) {
  let url;
  try { url = new URL(request.url()); } catch { return 'block'; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return 'block';
  const method = request.method();
  if (hosts.has(url.hostname)) {
    if (request.isNavigationRequest()) {
      if (request.frame() === applicationFrame) {
        if (url.pathname !== `/jobs/${posting.companyId}/${posting.positionId}/apply`) return 'block';
      } else if (request.frame().parentFrame() === null) {
        try { const target = comeetPosting(url.href); if (target.companyId !== posting.companyId || target.positionId !== posting.positionId) return 'block'; }
        catch { return 'block'; }
      } else if (!url.pathname.startsWith(`/jobs/${posting.companyId}/${posting.positionId}/`)) return 'block';
    }
    if (method === 'GET' || method === 'HEAD') return 'read';
    if (approved && !sent && method === 'POST' && request.frame() === applicationFrame &&
        url.pathname === `/careers-api/1.0/company/${posting.companyId}/positions/${posting.positionId}/apply` &&
        /^multipart\/form-data;/i.test(request.headers()['content-type'] || '')) return 'application';
    return 'block';
  }
  if (recaptcha(url)) return method === 'GET' || (approved && method === 'POST') ? 'read' : 'block';
  if (staticHosts.has(url.hostname) && method === 'GET' && ['script', 'stylesheet', 'font'].includes(request.resourceType())) return 'read';
  return 'block';
}

async function launchBrowser() {
  for (const channel of ['msedge', 'chrome', undefined]) {
    try { return await chromium.launch({ headless: false, ...(channel ? { channel } : {}) }); } catch {}
  }
  throw applicationError(503, 'Install Edge, Chrome, or Playwright Chromium locally to open an application browser. No browser was downloaded.');
}

export async function openComeetForm(posting, { beforeSend, launch = launchBrowser } = {}) {
  const browser = await launch();
  let sent = false;
  let approved = false;
  let applicationFrame;
  let sendError = false;
  let submissionResponse = null;
  try {
    const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block' });
    await context.routeWebSocket('**/*', (socket) => socket.close());
    await context.route('**/*', async (route) => {
      const request = route.request();
      const action = requestPolicy(request, posting, { approved, sent, applicationFrame });
      if (action === 'block') return route.abort('blockedbyclient').catch(() => {});
      if (action === 'application') {
        // Set the latch synchronously: the site's built-in retry requests must never escape.
        sent = true;
        try { await beforeSend(); } catch { sendError = true; return route.abort('blockedbyclient').catch(() => {}); }
        let response;
        try {
          // Forward the captured form request once, with transport retries and 307/308 body forwarding disabled.
          response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 45000 });
          if (response.status() >= 300 && response.status() < 400) return await route.abort('blockedbyclient');
          return await route.fulfill({ response });
        } catch { return await route.abort('failed').catch(() => {}); }
        finally { await response?.dispose().catch(() => {}); }
      }
      return route.continue().catch(() => {});
    });
    const page = await context.newPage();
    context.on('page', (popup) => { if (popup !== page) popup.close().catch(() => {}); });
    page.on('response', (response) => {
      const request = response.request();
      if (sent && request.method() === 'POST' && request.frame() === applicationFrame &&
          new URL(request.url()).pathname === `/careers-api/1.0/company/${posting.companyId}/positions/${posting.positionId}/apply`) submissionResponse = response.status();
    });
    page.setDefaultTimeout(15000);
    await page.goto(posting.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.locator('[data-qa="applyButton"]').click();
    const iframe = page.locator('#applyFormWrapper iframe');
    await iframe.waitFor({ state: 'attached', timeout: 30000 });
    applicationFrame = await (await iframe.elementHandle()).contentFrame();
    await applicationFrame.waitForURL((url) => hosts.has(url.hostname) && url.pathname === `/jobs/${posting.companyId}/${posting.positionId}/apply`, { timeout: 30000 });
    const frameURL = new URL(applicationFrame.url());
    if (!hosts.has(frameURL.hostname) || frameURL.pathname !== `/jobs/${posting.companyId}/${posting.positionId}/apply`) throw new Error('Unexpected application frame');
    await applicationFrame.locator('#applyForm input[name="cv"]').waitFor({ state: 'attached', timeout: 30000 });
    const metadata = await page.evaluate(() => ({ company: window.COMPANY_DATA?.name, title: window.POSITION_DATA?.name, positionId: window.POSITION_DATA?.uid }));
    if (!metadata.company || !metadata.title || metadata.positionId !== posting.positionId) throw new Error('Posting identity unavailable');
    // Allow asynchronous questionnaire rendering to settle before freezing the review schema.
    let schema = await applicationFrame.evaluate(inspectForm);
    let stable = 0;
    for (let attempt = 0; attempt < 10 && stable < 3; attempt += 1) {
      await page.waitForTimeout(400);
      const next = await applicationFrame.evaluate(inspectForm);
      stable = JSON.stringify(next) === JSON.stringify(schema) ? stable + 1 : 0;
      schema = next;
    }
    if (stable < 3) throw new Error('Form did not settle');
    const optionalRadioDefault = await applicationFrame.locator('#applyForm').evaluate((form) => {
      const radios = [...form.querySelectorAll('input[type="radio"]')];
      return radios.some((radio) => radio.checked && !radios.some((other) => other.name === radio.name && other.required));
    });
    if (optionalRadioDefault) schema.unsupported.push('A preselected optional radio question');
    const initialShape = JSON.stringify(schema.fields);
    return {
      schema, company: String(metadata.company).slice(0, 300), title: String(metadata.title).slice(0, 300),
      async submit(answers, pdf) {
        if (approved) throw applicationError(409, 'This application has already been authorized. Do not submit it again.');
        if (schema.unsupported.length || JSON.stringify((await applicationFrame.evaluate(inspectForm)).fields) !== initialShape) throw applicationError(409, 'The form changed or has unsupported controls. Close it and review a fresh application.');
        approved = true;
        // Filling and attaching happen only after explicit approval of the entire review.
        for (const field of schema.fields) {
          const locator = applicationFrame.locator(`[data-cv-field="${field.id}"]`);
          const value = answers[field.id];
          if (field.kind === 'file') continue;
          if (field.kind === 'radio') {
            for (const option of field.options) {
              const radio = applicationFrame.locator(`[data-cv-field="${option.id}"]`);
              await radio.evaluate((element) => { element.checked = false; });
            }
            if (value) await applicationFrame.locator(`[data-cv-field="${value}"]`).check();
          } else if (field.kind === 'checkbox') await locator.setChecked(value);
          else if (field.kind === 'select') await locator.selectOption(value || []);
          else { await locator.fill(value); await locator.blur(); }
        }
        const current = await applicationFrame.evaluate(inspectForm);
        if (current.unsupported.length || JSON.stringify(current.fields) !== initialShape) throw applicationError(409, 'Answering revealed different questions. Nothing was submitted; close and review the form manually.');
        await applicationFrame.locator('#applyForm input[name="cv"]').setInputFiles({ name: pdf.name, mimeType: 'application/pdf', buffer: pdf.buffer });
        // Native constraints are additional to the page's Angular validation on click.
        if (!await applicationFrame.locator('#applyForm').evaluate((form) => form.checkValidity())) return { state: 'validation_failed' };
        await applicationFrame.locator('#applyForm .submit-button button, #applyForm button[type="submit"]').first().click();
        // Only verification remains interactive. Keep the reviewed form intact while a challenge is pending.
        await applicationFrame.locator('#applyForm').evaluate((form) => { form.inert = true; }).catch(() => {});
        return await this.status();
      },
      async status() {
        if (sendError) return { state: 'validation_failed', message: 'The local attempt record could not be saved. The application request was blocked.' };
        if (!browser.isConnected() || page.isClosed()) return { state: sent ? 'unknown' : 'cancelled' };
        try {
          // Require both an actual request and the site's dedicated success panel; HTTP 200 alone proves nothing.
          if (sent && submissionResponse >= 200 && submissionResponse < 300 &&
              await applicationFrame.locator('[ng-if="state.isSubmitted "] [role="alert"], [ng-if="state.isSubmitted"] [role="alert"]').isVisible()) return { state: 'submitted' };
          if (await applicationFrame.locator('#applyForm .control-tip.error:visible').count()) return { state: sent ? 'unknown' : 'validation_failed' };
          if (!approved) return { state: 'ready' };
          // Verification can be invisible or appear only after Submit. Never solve it automatically.
          return { state: sent ? 'unknown' : 'verification_required' };
        } catch { return { state: sent ? 'unknown' : approved ? 'verification_required' : 'cancelled' }; }
      },
      async close() { await browser.close(); },
    };
  } catch (error) {
    await browser.close().catch(() => {});
    if (error.status) throw error;
    throw applicationError(422, 'This Comeet form could not be loaded safely. Use the posting in your normal browser; no file or candidate details were sent.');
  }
}
