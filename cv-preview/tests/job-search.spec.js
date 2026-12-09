import { test, expect } from '@playwright/test';

const identity = 'a'.repeat(64);
const secondIdentity = 'b'.repeat(64);
const job = { identity, source: 'comeet', title: 'Junior DevOps Engineer', company: 'Fictional Labs',
  location: 'Israel', seniority: 'Junior', status: 'unverified', description_available: true,
  description: '<p>Build reliable <strong>fictional cloud</strong> systems.</p>', requirements: '<p>Linux and Python.</p>',
  job_url: 'https://www.comeet.com/jobs/Fictional/AA.123/junior-devops/BB.456', apply_url: null,
  first_seen: '2026-10-01T12:00:00Z', last_seen: '2026-10-23T12:00:00Z', extraction_method: 'published_json',
  queries: ['Junior DevOps site:comeet.com'] };
const report = () => ({ jobs: [job], summary: { status: 'partial', google_results_retrieved: 10,
  distinct_posting_urls: 8, valid_jobs_extracted: 1, new_jobs_added: 1, existing_jobs_updated: 0,
  failed_extractions: 1, limits: ['result_limit_reached'],
  serper: { request_attempts: 1, reported_credits: 1, responses_without_credit_count: 0, uncertain_requests: 0 },
  queries: [{ query: 'Junior DevOps site:comeet.com', pages_received: 1, stop_reason: 'result_limit_reached' }] },
  failures: [{ stage: 'extraction', code: 'posting_redirect_identity_changed', query: 'Junior DevOps site:comeet.com' }] });

const finishedRun = (data) => ({ run: { id: 'run-1', state: 'done', data } });

async function mockJobs(page) {
  const calls = [];
  const handlers = {};
  let removed = false;
  await page.route('**/__cv-preview/jobs/**', async (route) => {
    const request = route.request();
    const parsed = new URL(request.url());
    const path = parsed.pathname.split('/jobs')[1];
    calls.push({ path, url: request.url(), method: request.method(),
      body: request.method() === 'POST' ? request.postDataJSON() : null });
    if (handlers[path]) return handlers[path](route);
    if (path === '/status') return route.fulfill({ json: { has_api_key: true, source: 'comeet', storage: 'sqlite' } });
    if (path === '/saved') return route.fulfill({ json: { jobs: removed ? [] : [job], total: removed ? 0 : 1, page: 1, page_size: 20 } });
    if (path.startsWith('/detail/')) return route.fulfill({ json: job });
    if (path === '/search') return route.fulfill({ status: 202, json: finishedRun(report()) });
    if (path === '/run') return route.fulfill({ json: { run: null } });
    if (path === '/remove') { removed = true; return route.fulfill({ json: { removed: true, identity } }); }
    return route.fulfill({ status: 404, json: { error: 'Unavailable in fixture' } });
  });
  await page.route('**/__cv-preview/inventory', (route) => route.fulfill({ json: { nodes: [], edges: [], issues: [] } }));
  await page.route('**/__cv-preview/resumes?*', (route) => route.fulfill({ json: { kind: 'directory', path: '', entries: [] } }));
  return { calls, handlers };
}
async function openJobs(page) {
  await page.getByRole('tab', { name: 'Job search', exact: true }).click();
  // The funnel leads the tab; the search forms and saved jobs sit in a section that starts folded.
  await page.locator('#job-config > summary').click();
  await expect(page.locator('#job-results .js-card')).toHaveCount(1);
}

test('opens lazily with saved jobs, preserves the editor, and never starts a paid search on tab activation', async ({ page }) => {
  const hub = await mockJobs(page);
  await page.goto('/');
  await page.getByLabel('Resume Markdown', { exact: true }).fill('# Unsaved Fictional Candidate');
  expect(hub.calls).toEqual([]);
  await openJobs(page);
  await expect(page.locator('#job-backend')).toContainText('key configured');
  const saved = hub.calls.find((call) => call.path === '/saved');
  expect(new URL(saved.url).searchParams.get('source')).toBe('comeet');
  expect(hub.calls.some((call) => call.method === 'POST')).toBe(false);
  await page.getByRole('tab', { name: 'CV editor', exact: true }).click();
  await expect(page.getByLabel('Resume Markdown', { exact: true })).toHaveText('# Unsaved Fictional Candidate');
  // Job search is the third tab (My resumes was added after it, so End no longer lands here).
  await page.getByRole('tab', { name: 'CV editor', exact: true }).press('ArrowRight');
  await page.getByRole('tab', { name: 'Inventory graph', exact: true }).press('ArrowRight');
  await expect(page.locator('#job-search')).toBeVisible();
  expect(hub.calls.filter((call) => call.path === '/status')).toHaveLength(1);
});

test('Search sends bounded options, shows extracted jobs not Google matches, and reports actual credits and failures', async ({ page }) => {
  const hub = await mockJobs(page);
  await page.goto('/'); await openJobs(page);
  await page.getByLabel('Job keywords', { exact: true }).fill('Junior DevOps');
  await page.getByLabel('Serper request limit', { exact: true }).fill('12');
  await page.getByLabel('Pages per query', { exact: true }).selectOption('2');
  await expect(page.locator('#job-credit-limit')).toHaveText('12');
  await page.getByRole('button', { name: 'Search Comeet', exact: false }).click();
  await expect(page.locator('#job-run-summary')).toContainText('10 Google results');
  await expect(page.locator('#job-results-title')).toHaveText('1 extracted job from latest search');
  await expect(page.locator('#job-results .js-card')).toHaveCount(1);
  await expect(page.locator('#job-run-summary')).toContainText('1 provider-reported credits');
  await expect(page.locator('#job-run-summary')).toContainText('Partial / limited search');
  await page.locator('#job-run summary').click();
  await expect(page.locator('#job-run-coverage')).toContainText('posting redirect identity changed');
  expect(hub.calls.find((call) => call.path === '/search').body).toEqual({
    keywords: 'Junior DevOps', country: 'il', pages: 2, max_requests: 12, search_approved: true,
  });
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
  await expect(page.locator('input[name*="key"]:not([name="keywords"])')).toHaveCount(0);
});

test('selecting a result shows original descriptions and requirements with safe posting links and no guessed application URL', async ({ page }) => {
  await mockJobs(page);
  await page.goto('/'); await openJobs(page);
  await page.locator('#job-results .js-card').click();
  await expect(page.locator('#job-detail h2')).toHaveText(job.title);
  await expect(page.locator('#job-detail')).toContainText('fictional cloud');
  await expect(page.locator('#job-detail')).toContainText('Linux and Python');
  await expect(page.locator('#job-detail')).toContainText('Active status unverified');
  await expect(page.locator('#job-detail')).toContainText('No explicit application URL');
  await expect(page.getByRole('link', { name: 'Open posting ↗', exact: true })).toHaveAttribute('href', job.job_url);
  await expect(page.getByRole('button', { name: 'Apply through CV Studio', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Apply through CV Studio', exact: true }).click();
  await expect(page.getByLabel('Comeet posting URL', { exact: true })).toHaveValue(job.job_url);
  await expect(page.locator('#application-workspace')).toBeHidden();
});

test('saved filters and pagination are offline requests, and switching back keeps the latest search', async ({ page }) => {
  const hub = await mockJobs(page);
  hub.handlers['/saved'] = (route) => {
    const number = Number(new URL(route.request().url()).searchParams.get('page'));
    return route.fulfill({ json: { jobs: [{ ...job, identity: number === 2 ? secondIdentity : identity }], total: 21, page: number, page_size: 20 } });
  };
  await page.goto('/'); await openJobs(page);
  await page.getByLabel('Saved keywords', { exact: true }).fill('DevOps');
  await page.getByLabel('Saved location', { exact: true }).fill('Israel');
  await page.getByLabel('Company', { exact: true }).fill('Fictional');
  await page.getByRole('button', { name: 'Filter saved jobs', exact: true }).click();
  await expect.poll(() => hub.calls.filter((call) => call.path === '/saved').length).toBe(2);
  const query = new URL(hub.calls.at(-1).url).searchParams;
  expect(query.get('query')).toBe('DevOps'); expect(query.get('location')).toBe('Israel');
  await page.getByRole('button', { name: 'Next →', exact: true }).click();
  await expect(page.locator('#job-page')).toHaveText('Page 2 of 2');
  expect(hub.calls.some((call) => call.method === 'POST')).toBe(false);
  await page.getByLabel('Job keywords', { exact: true }).fill('DevOps');
  await page.getByRole('button', { name: 'Search Comeet', exact: false }).click();
  await expect(page.locator('#job-run')).toBeVisible();
  await page.getByRole('button', { name: 'Saved jobs · no credits', exact: true }).click();
  await expect(page.getByLabel('Saved keywords', { exact: true })).toHaveValue('DevOps');
  await page.getByRole('button', { name: 'Latest search', exact: true }).click();
  await expect(page.locator('#job-results-title')).toContainText('extracted job');
  expect(hub.calls.filter((call) => call.method === 'POST')).toHaveLength(1);
});

test('removal can be cancelled without changing saved opportunities', async ({ page }) => {
  const hub = await mockJobs(page);
  await page.goto('/'); await openJobs(page); await page.locator('#job-results .js-card').click();
  page.once('dialog', async (dialog) => { expect(dialog.message()).toContain('A future search may find it again'); await dialog.dismiss(); });
  await page.getByRole('button', { name: 'Remove opportunity', exact: true }).click();
  await expect(page.locator('#job-results .js-card')).toHaveCount(1);
  expect(hub.calls.filter((call) => call.path === '/remove')).toHaveLength(0);
});

test('confirmed removal works without an API key and refreshes saved results without paid requests', async ({ page }) => {
  const hub = await mockJobs(page);
  hub.handlers['/status'] = (route) => route.fulfill({ json: { has_api_key: false } });
  await page.goto('/'); await openJobs(page); await page.locator('#job-results .js-card').click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Remove opportunity', exact: true }).click();
  await expect(page.locator('#job-results-title')).toHaveText('0 saved opportunities');
  await expect(page.locator('#job-results .js-card')).toHaveCount(0);
  await expect(page.locator('#job-detail')).not.toContainText(job.title);
  await expect(page.locator('#job-search-status')).toContainText('No Serper credits used');
  expect(hub.calls.filter((call) => call.method === 'POST')).toEqual([
    expect.objectContaining({ path: '/remove', body: { identity, removal_approved: true } }),
  ]);
});

test('removal clears latest and saved cards while preserving the historical search report', async ({ page }) => {
  const hub = await mockJobs(page);
  await page.goto('/'); await openJobs(page);
  await page.getByLabel('Job keywords', { exact: true }).fill('DevOps');
  await page.getByRole('button', { name: 'Search Comeet', exact: false }).click();
  await expect(page.locator('#job-results-title')).toContainText('1 extracted job');
  await page.locator('#job-results .js-card').click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Remove opportunity', exact: true }).click();
  await expect(page.locator('#job-results-title')).toHaveText('0 extracted jobs from latest search');
  await expect(page.locator('#job-run-summary')).toContainText('1 jobs extracted');
  await page.getByRole('button', { name: 'Saved jobs · no credits', exact: true }).click();
  await expect(page.locator('#job-results-title')).toHaveText('0 saved opportunities');
  await page.getByRole('button', { name: 'Latest search', exact: true }).click();
  await expect(page.locator('#job-results .js-card')).toHaveCount(0);
  expect(hub.calls.filter((call) => call.path === '/search')).toHaveLength(1);
});

test('failed removal preserves the card, displays the error, and never retries automatically', async ({ page }) => {
  const hub = await mockJobs(page);
  hub.handlers['/remove'] = (route) => route.fulfill({ status: 503, json: { error: 'Database is busy.' } });
  await page.goto('/'); await openJobs(page); await page.locator('#job-results .js-card').click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Remove opportunity', exact: true }).click();
  await expect(page.locator('#job-detail')).toContainText('Database is busy.');
  await expect(page.locator('#job-results .js-card')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Remove opportunity', exact: true })).toBeEnabled();
  expect(hub.calls.filter((call) => call.path === '/remove')).toHaveLength(1);
});

test('removing the last card on the last page returns to the previous valid page', async ({ page }) => {
  const hub = await mockJobs(page);
  let removed = false;
  hub.handlers['/saved'] = (route) => {
    const number = Number(new URL(route.request().url()).searchParams.get('page'));
    return route.fulfill({ json: { jobs: removed && number === 2 ? [] : [job], total: removed ? 20 : 21, page: number, page_size: 20 } });
  };
  hub.handlers['/remove'] = (route) => { removed = true; return route.fulfill({ json: { removed: true, identity } }); };
  await page.goto('/'); await openJobs(page);
  await page.getByRole('button', { name: 'Next →', exact: true }).click();
  await expect(page.locator('#job-page')).toHaveText('Page 2 of 2');
  await page.locator('#job-results .js-card').click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Remove opportunity', exact: true }).click();
  await expect(page.locator('#job-page')).toHaveText('Page 1 of 1');
  await expect(page.locator('#job-results-title')).toHaveText('20 saved opportunities');
});

test('pending removal disables duplicate removal and paid search until the response arrives', async ({ page }) => {
  const hub = await mockJobs(page);
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  hub.handlers['/remove'] = async (route) => { await pending; return route.fulfill({ status: 503, json: { error: 'Synthetic failure' } }); };
  await page.goto('/'); await openJobs(page); await page.locator('#job-results .js-card').click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Remove opportunity', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Remove opportunity', exact: true })).toBeDisabled();
  await expect(page.locator('#job-discover')).toBeDisabled();
  finish();
  await expect(page.getByRole('button', { name: 'Remove opportunity', exact: true })).toBeEnabled();
  await expect(page.locator('#job-discover')).toBeEnabled();
});

test('a blocked empty search is partial and never presented as proof that no jobs exist', async ({ page }) => {
  const hub = await mockJobs(page);
  hub.handlers['/search'] = (route) => {
    const data = report(); data.jobs = []; data.summary.valid_jobs_extracted = 0;
    data.summary.new_jobs_added = 0; data.summary.google_results_retrieved = 0;
    data.failures = [{ stage: 'search', code: 'serper_rate_limited' }];
    return route.fulfill({ status: 202, json: finishedRun(data) });
  };
  await page.goto('/'); await openJobs(page);
  await page.getByLabel('Job keywords', { exact: true }).fill('DevOps');
  await page.getByRole('button', { name: 'Search Comeet', exact: false }).click();
  await expect(page.locator('#job-results')).toContainText('No job records extracted in this partial search');
  await page.locator('#job-run summary').click();
  await expect(page.locator('#job-run-coverage')).toContainText('serper rate limited');
  expect(hub.calls.filter((call) => call.method === 'POST')).toHaveLength(1);
});

test('missing key leaves saved jobs usable while disabling paid discovery', async ({ page }) => {
  const hub = await mockJobs(page);
  hub.handlers['/status'] = (route) => route.fulfill({ json: { has_api_key: false, source: 'comeet', storage: 'sqlite' } });
  await page.goto('/'); await openJobs(page);
  await expect(page.locator('#job-discover')).toBeDisabled();
  await expect(page.locator('#job-connection-status')).toContainText('Set SERPER_API_KEY');
  await page.locator('#job-results .js-card').click();
  await expect(page.locator('#job-detail h2')).toHaveText(job.title);
  expect(hub.calls.some((call) => call.method === 'POST')).toBe(false);
});

test('in-flight searches cannot be double submitted and failed requests never auto retry', async ({ page }) => {
  const hub = await mockJobs(page);
  let finish;
  const response = new Promise((resolve) => { finish = resolve; });
  hub.handlers['/search'] = async (route) => { await response; return route.fulfill({ status: 504, json: { error: 'Search timed out before a final report.' } }); };
  await page.goto('/'); await openJobs(page);
  await page.getByLabel('Job keywords', { exact: true }).fill('DevOps');
  await page.getByRole('button', { name: 'Search Comeet', exact: false }).click();
  await expect(page.locator('#job-discover')).toBeDisabled();
  await expect(page.locator('#job-search-status')).toContainText('may take several minutes');
  finish();
  await expect(page.locator('#job-search-status')).toContainText('Reload saved jobs before retrying');
  await expect(page.locator('#job-discover')).toBeEnabled();
  expect(hub.calls.filter((call) => call.method === 'POST')).toHaveLength(1);
});

test('a running search is polled with progress until it ends, and a reload picks it up again', async ({ page }) => {
  const hub = await mockJobs(page);
  let done = false;
  const running = { id: 'run-2', state: 'running', progress: { results: 7, jobs: 3 } };
  hub.handlers['/search'] = (route) => route.fulfill({ status: 202, json: { run: { id: 'run-2', state: 'running' } } });
  hub.handlers['/run'] = (route) => route.fulfill({ json: { run: done ? { ...finishedRun(report()).run, id: 'run-2' } : running } });
  await page.goto('/'); await openJobs(page);
  await expect(page.locator('#job-search-status')).toContainText('So far: 7 results, 3 jobs extracted', { timeout: 10_000 });
  await expect(page.locator('#job-discover')).toBeDisabled();
  done = true;
  await expect(page.locator('#job-results-title')).toHaveText('1 extracted job from latest search', { timeout: 10_000 });
  await expect(page.locator('#job-discover')).toBeEnabled();
  expect(hub.calls.filter((call) => call.method === 'POST')).toHaveLength(0);
});

test('untrusted saved HTML cannot execute or load images and links are hardened', async ({ page }) => {
  const hub = await mockJobs(page);
  const external = [];
  page.on('request', (request) => { if (!request.url().startsWith('http://127.0.0.1:4173')) external.push(request.url()); });
  hub.handlers[`/detail/${identity}`] = (route) => route.fulfill({ json: { ...job,
    description: '<script>window.compromised=true</script><img src="https://evil.example/pixel"><p>Safe text</p><a href="javascript:alert(1)">Unsafe</a>',
    apply_url: 'javascript:alert(1)' } });
  await page.goto('/'); await openJobs(page); await page.locator('#job-results .js-card').click();
  await expect(page.locator('#job-detail')).toContainText('Safe text');
  await expect(page.locator('#job-detail img, #job-detail script, #job-detail a[href^="javascript:"]')).toHaveCount(0);
  expect(await page.evaluate(() => window.compromised)).toBeUndefined();
  expect(external).toEqual([]);
});

test('mobile jobs fit the viewport and are excluded from CV printing', async ({ page }, testInfo) => {
  await mockJobs(page); await page.setViewportSize({ width: 320, height: 844 });
  await page.goto('/'); await openJobs(page); await page.locator('#job-results .js-card').click();
  await expect(page.locator('#job-detail h2')).toHaveText(job.title);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('job-search-mobile.png'), fullPage: true });
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('#job-search')).toHaveCSS('display', 'none');
  await expect(page.locator('#editor-workspace')).toHaveCSS('display', 'block');
});

test('board search sends the chosen sites without a Serper key and reports a blocked site', async ({ page }) => {
  const hub = await mockJobs(page);
  hub.handlers['/status'] = (route) => route.fulfill({ json: { has_api_key: false } });
  hub.handlers['/boards'] = (route) => route.fulfill({ status: 202, json: finishedRun({
    jobs: [{ ...job, source: 'indeed' }],
    summary: { status: 'partial', location: 'Israel', results_per_site: 15, new_jobs_added: 1, existing_jobs_updated: 0,
      sites: [{ site: 'indeed', found: 1, failed: false, warnings: 0 }, { site: 'linkedin', found: 0, failed: true, warnings: 0 }] },
    failures: [{ stage: 'linkedin', code: 'site_search_failed_or_blocked' }] }) });
  await page.goto('/'); await openJobs(page);
  await expect(page.getByRole('button', { name: 'Search Comeet', exact: false })).toBeDisabled();
  await page.getByLabel('Board keywords', { exact: true }).fill('Junior DevOps');
  await page.getByRole('button', { name: 'Search boards', exact: false }).click();
  await expect(page.locator('#job-run-summary')).toContainText('Indeed: 1 · LinkedIn: 0 (failed or blocked)');
  await expect(page.locator('#job-results .js-card')).toContainText('Indeed');
  await expect(page.getByRole('button', { name: 'Apply through CV Studio', exact: true })).toHaveCount(0);
  expect(hub.calls.find((call) => call.path === '/boards').body).toEqual({
    keywords: 'Junior DevOps', location: 'Israel', sites: ['indeed', 'linkedin'], results: 15, search_approved: true,
  });
});

const funnelData = (overrides = {}) => {
  const counts = { senior: 14, graded: 3, years: 19, degree: 0, off_topic: 6, match: 18, ...overrides };
  const sample = (title, extra = {}) => ({ identity: 'c'.repeat(64), title, company: 'Fictional Labs', experience: null,
    job_url: 'https://il.indeed.com/viewjob?jk=fictional', ...extra });
  return { source: 'indeed', hours: 24, total: Object.values(counts).reduce((a, b) => a + b, 0), newest_seen: '2026-12-02T12:00:00Z', counts, limit: 2,
    samples: { senior: [sample('Senior Fictional Engineer')], graded: [sample('Fictional Engineer III')],
      years: [sample('Fictional Developer', { experience: '4 years' })],
      off_topic: [sample('Junior Fictional Sales')],
      match: [sample('Junior Fictional Developer', { experience: '1–2 years', junior: true, source: 'linkedin' }), sample('מפתח/ת Fictional', { job_url: 'javascript:alert(1)' })] } };
};

test('the job board funnel shows what each filter removes, lists postings, and keeps a table view', async ({ page }) => {
  const hub = await mockJobs(page);
  hub.handlers['/funnel'] = (route) => route.fulfill({ json: funnelData() });
  await page.goto('/');
  await openJobs(page);
  await expect(page.locator('#jf-live')).toHaveText('Live');
  await expect(page.locator('#jf-chart .jf-node')).toHaveCount(9);
  await expect(page.locator('#jf-chart .jf-count').first()).toHaveText('60');
  await page.locator('.jf-details summary').click();
  const rows = page.locator('#jf-table tbody tr');
  await expect(rows).toHaveCount(7);
  await expect(rows.nth(0)).toContainText('Found on job boards');
  await expect(rows.nth(1)).toContainText('Senior, lead or manager title');
  await expect(rows.nth(1)).toContainText('14');
  await expect(rows.nth(4)).toContainText('Requires a PhD');
  await expect(rows.nth(6)).toContainText('Matches');
  await expect(rows.nth(6)).toContainText('18');
  await page.locator('#jf-chart .jf-node[aria-label^="Matches"]').click();
  await expect(page.locator('#jf-list')).toContainText('Matches · 18');
  await expect(page.locator('#jf-list')).toContainText('level not stated');
  await expect(page.locator('#jf-list')).toContainText('asks 1–2 years');
  await expect(page.locator('#jf-list')).toContainText('LinkedIn');
  await expect(page.locator('#jf-list a')).toHaveCount(1); // the javascript: link is never rendered
  await page.locator('#jf-chart .jf-node[aria-label^="Asks for more"]').hover();
  await expect(page.locator('#jf-tip')).toContainText('19');
  await page.getByRole('button', { name: 'Past 7 days' }).click();
  await expect.poll(() => hub.calls.some((call) => call.path === '/funnel' && call.url.includes('hours=168'))).toBe(true);
  await page.getByRole('button', { name: 'All saved' }).click();
  await expect.poll(() => hub.calls.some((call) => call.url.endsWith('/funnel?hours=0'))).toBe(true);
});

test('the job board funnel updates itself, flags new postings, and stops polling away from the tab', async ({ page }) => {
  await page.clock.install();
  const hub = await mockJobs(page);
  let data = funnelData();
  hub.handlers['/funnel'] = (route) => route.fulfill({ json: data });
  await page.goto('/');
  await openJobs(page);
  await expect(page.locator('#jf-chart .jf-count').first()).toHaveText('60');
  data = funnelData({ match: 20, off_topic: 8 });
  await page.clock.fastForward(11_000);
  await expect(page.locator('#jf-new')).toHaveText('+4 new');
  await expect(page.locator('#jf-table tbody tr').first()).toContainText('64');
  await page.getByRole('tab', { name: 'CV editor', exact: true }).click();
  await expect(page.locator('#jf-live')).toHaveText('Paused');
  const polls = hub.calls.filter((call) => call.path === '/funnel').length;
  await page.clock.fastForward(60_000);
  expect(hub.calls.filter((call) => call.path === '/funnel').length).toBe(polls);
});

test('an empty or unavailable funnel says so instead of drawing', async ({ page }) => {
  const hub = await mockJobs(page);
  hub.handlers['/funnel'] = (route) => route.fulfill({ json: funnelData({ senior: 0, graded: 0, years: 0, off_topic: 0, match: 0 }) });
  await page.goto('/');
  await openJobs(page);
  await expect(page.locator('#jf-empty')).toBeVisible();
  hub.handlers['/funnel'] = (route) => route.fulfill({ status: 503, json: { error: 'Job search could not start.' } });
  await page.getByRole('button', { name: 'Past 7 days' }).click();
  await expect(page.locator('#jf-live')).toHaveText('Offline');
});

test('the job board funnel treats counts an older or newer backend leaves out as zero, never NaN', async ({ page }) => {
  const hub = await mockJobs(page);
  hub.handlers['/funnel'] = (route) => {
    const data = funnelData();
    delete data.counts.years;
    data.counts.unclear = 11; // a stage this page does not know
    data.counts.off_topic = 'many';
    route.fulfill({ json: data });
  };
  await page.goto('/');
  await openJobs(page);
  await expect(page.locator('#jf-live')).toHaveText('Live');
  await page.locator('.jf-details summary').click();
  await expect(page.locator('#job-funnel')).not.toContainText('NaN');
  await expect(page.locator('#jf-table tbody tr').first()).toContainText('35');
});

test('the funnel leads the tab and the search settings fold below it, storing nothing', async ({ page }) => {
  const hub = await mockJobs(page);
  hub.handlers['/funnel'] = (route) => route.fulfill({ json: funnelData() });
  await page.goto('/');
  await page.getByRole('tab', { name: 'Job search', exact: true }).click();
  await expect(page.locator('#jf-chart .jf-node').first()).toBeVisible();
  await expect(page.locator('#job-config')).not.toHaveAttribute('open', '');
  await expect(page.locator('#job-boards-form')).toBeHidden();
  await expect(page.locator('#job-discovery-form')).toBeHidden();
  const funnelBox = await page.locator('#job-funnel').boundingBox();
  const configBox = await page.locator('#job-config').boundingBox();
  expect(funnelBox.y + funnelBox.height).toBeLessThanOrEqual(configBox.y + 1);
  await page.locator('#job-config > summary').click();
  await expect(page.locator('#job-boards-form')).toBeVisible();
  await expect(page.locator('#job-discovery-form')).toBeVisible();
  await expect(page.locator('#job-saved-filters')).toBeVisible();
  await page.locator('#job-config > summary').click();
  await expect(page.locator('#job-boards-form')).toBeHidden();
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
});
