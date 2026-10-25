import { test, expect } from '@playwright/test';

const url = 'https://www.comeet.com/jobs/fictional/73.00E/noc-student/A3.E6F';
const schema = { fields: [
  { id: 'f0', kind: 'text', label: 'First name', required: true, maxLength: 100 },
  { id: 'f1', kind: 'email', label: 'Email', required: true },
  { id: 'f2', kind: 'tel', label: 'Phone', required: true },
  { id: 'f3', kind: 'file', label: 'Resume', required: true },
  { id: 'f4', kind: 'radio', label: 'Know someone at Fictional Labs?', required: true, options: [{ id: 'f4', label: 'Yes' }, { id: 'f5', label: 'No' }] },
  { id: 'f6', kind: 'checkbox', label: 'Keep data for future opportunities', required: false },
  { id: 'f7', kind: 'textarea', label: 'Personal note', required: false },
  { id: 'f8', kind: 'select', label: 'Availability', required: true, options: [{ id: 'now', label: 'Immediately' }, { id: 'later', label: 'Later' }] },
], unsupported: [], notice: 'Synthetic form, not a real vacancy.', links: [{ label: 'Privacy policy', url: 'https://example.test/privacy' }] };
const session = { id: 'fixture-session', url, company: 'Fictional Labs', title: 'Synthetic Student', schema, state: 'ready' };
const pdf = { name: 'Fictional CV.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nsynthetic\n%%EOF') };

async function setup(page) {
  const calls = [];
  let current = null;
  let submitHandler;
  await page.route('**/__cv-preview/applications/**', async (route) => {
    const path = new URL(route.request().url()).pathname.split('/applications')[1];
    const data = route.request().method() === 'POST' ? route.request().postDataJSON() : null;
    calls.push({ path, data });
    if (path === '/start') current = structuredClone(session);
    if (path === '/submit') {
      if (submitHandler) return submitHandler(route);
      current.state = 'verification_required';
    }
    if (path === '/cancel') current = null;
    return route.fulfill({ json: { session: current } });
  });
  await page.route('**/__cv-preview/jobs/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/status')) return route.fulfill({ json: { has_api_key: false } });
    return route.fulfill({ json: { jobs: [], total: 0, page: 1, page_size: 20 } });
  });
  await page.goto('/');
  await page.getByRole('tab', { name: 'Job search', exact: true }).click();
  await expect.poll(() => calls.length).toBe(1);
  return { calls, setSubmit(handler) { submitHandler = handler; }, setState(state) { current.state = state; } };
}
async function fill(page) {
  await page.getByLabel('Comeet posting URL', { exact: true }).fill(url);
  await page.getByRole('button', { name: 'Load application form', exact: true }).click();
  await page.getByLabel('First name', { exact: false }).fill('Fictional');
  await page.getByLabel('Email', { exact: false }).fill('candidate@example.test');
  await page.getByLabel('Phone', { exact: false }).fill('+972502345678');
  await page.locator('#application-fields input[type="file"]').setInputFiles(pdf);
  await page.getByRole('radio', { name: 'No', exact: true }).check();
  await page.getByLabel('Availability', { exact: false }).selectOption('now');
}

test('reads lazily, keeps PDF local through review, and requires explicit approval before submitting once', async ({ page }) => {
  const hub = await setup(page);
  expect(hub.calls.map((call) => call.path)).toEqual(['/active']);
  await fill(page);
  expect(hub.calls.map((call) => call.path)).toEqual(['/active', '/start']);
  await expect(page.getByLabel('Keep data for future opportunities', { exact: true })).not.toBeChecked();
  await page.getByRole('button', { name: 'Review application', exact: true }).click();
  await expect(page.locator('#application-review')).toContainText('No — not selected');
  await expect(page.locator('#application-review')).toContainText('Fictional CV.pdf');
  await expect(page.getByRole('button', { name: 'Submit application', exact: true })).toBeDisabled();
  await page.locator('#application-approved').check();
  await page.getByRole('button', { name: 'Submit application', exact: true }).click();
  await expect(page.locator('#application-status')).toContainText('CAPTCHA manually');
  const submitted = hub.calls.filter((call) => call.path === '/submit');
  expect(submitted).toHaveLength(1);
  expect(submitted[0].data).toEqual({ id: session.id, submission_approved: true,
    answers: { f0: 'Fictional', f1: 'candidate@example.test', f2: '+972502345678', f4: 'f5', f6: false, f7: '', f8: 'now' },
    pdf: { name: pdf.name, base64: pdf.buffer.toString('base64') } });
  await page.getByRole('button', { name: 'Check application status', exact: true }).click();
  expect(hub.calls.filter((call) => call.path === '/submit')).toHaveLength(1);
  expect(await page.evaluate(() => ({ local: Object.keys(localStorage), session: Object.keys(sessionStorage) }))).toEqual({ local: [], session: [] });
});

test('editing any answer or changing the PDF invalidates review and approval', async ({ page }) => {
  const hub = await setup(page); await fill(page);
  await page.getByRole('button', { name: 'Review application', exact: true }).click();
  await page.locator('#application-approved').check();
  await page.getByLabel('Personal note', { exact: true }).fill('Changed after review');
  await expect(page.locator('#application-review')).toBeHidden();
  await page.getByRole('button', { name: 'Review application', exact: true }).click();
  await expect(page.locator('#application-review')).toContainText('Changed after review');
  await expect(page.locator('#application-approved')).not.toBeChecked();
  await page.locator('#application-fields input[type="file"]').setInputFiles({ ...pdf, name: 'Another CV.pdf' });
  await expect(page.locator('#application-review')).toBeHidden();
  expect(hub.calls.filter((call) => call.path === '/submit')).toHaveLength(0);
});

test('lost submission responses never enable automatic retry and status can reconcile success', async ({ page }) => {
  const hub = await setup(page); await fill(page);
  hub.setSubmit((route) => { hub.setState('unknown'); return route.abort(); });
  await page.getByRole('button', { name: 'Review application', exact: true }).click();
  await page.locator('#application-approved').check();
  await page.getByRole('button', { name: 'Submit application', exact: true }).click();
  await expect(page.locator('#application-status')).toContainText('Nothing will be retried automatically');
  await expect(page.getByRole('button', { name: 'Review application', exact: true })).toBeDisabled();
  hub.setState('submitted');
  await page.getByRole('button', { name: 'Check application status', exact: true }).click();
  await expect(page.locator('#application-status')).toContainText('submission confirmation');
  expect(hub.calls.filter((call) => call.path === '/submit')).toHaveLength(1);
});

test('unsupported required controls block review; untrusted form text is never rendered as HTML', async ({ page }) => {
  await setup(page);
  await page.route('**/__cv-preview/applications/start', (route) => route.fulfill({ json: { session: { ...session,
    company: '<img src=x onerror=alert(1)>', schema: { ...schema, unsupported: ['Custom required question'], notice: '<script>alert(1)</script>' } } } }));
  await page.getByLabel('Comeet posting URL', { exact: true }).fill(url);
  await page.getByRole('button', { name: 'Load application form', exact: true }).click();
  await expect(page.locator('#application-target')).toHaveText('<img src=x onerror=alert(1)> — Synthetic Student');
  await expect(page.getByRole('button', { name: 'Review application', exact: true })).toBeDisabled();
  await expect(page.locator('#application-fields')).toContainText('Custom required question');
  await expect(page.locator('#job-application img, #job-application script')).toHaveCount(0);
});

test('application answers survive workspace switches, fit mobile, and stay out of CV printing', async ({ page }) => {
  await setup(page); await fill(page);
  await page.getByRole('tab', { name: 'CV editor', exact: true }).click();
  await page.getByLabel('Resume Markdown', { exact: true }).fill('# Synthetic CV');
  await page.getByRole('tab', { name: 'Job search', exact: true }).click();
  await expect(page.getByLabel('First name', { exact: false })).toHaveValue('Fictional');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('#job-application')).toBeHidden();
});
