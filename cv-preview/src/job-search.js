import DOMPurify from 'dompurify';
import './job-search.css';
import { initJobFunnel } from './job-funnel.js';
import { jobsApi } from './jobs-api.js';

const node = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};
const words = (value) => String(value || '').replaceAll('_', ' ');
const sources = { comeet: 'Comeet', indeed: 'Indeed', linkedin: 'LinkedIn', resume: 'Resume' };
const date = (value) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleDateString() : 'Unknown';
// Tracker dates are plain YYYY-MM-DD days; parse as local so they never shift across time zones.
const day = (value) => { const [y, m, d] = String(value).split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); };
const today = () => new Date().toLocaleDateString('en-CA');
const byFound = (a, b) => Date.parse(b.first_seen || 0) - Date.parse(a.first_seen || 0);

function url(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : null;
  } catch { return null; }
}

function externalLink(value, label) {
  const href = url(value);
  if (!href) return null;
  const anchor = node('a', label);
  anchor.href = href; anchor.target = '_blank'; anchor.rel = 'noopener noreferrer';
  return anchor;
}

function content(html) {
  const container = node('div', undefined, 'js-description');
  container.dir = 'auto';
  container.append(DOMPurify.sanitize(html || '', { RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ['p', 'br', 'ul', 'ol', 'li', 'strong', 'em', 'b', 'i', 'h3', 'h4', 'blockquote', 'a'],
    ALLOWED_ATTR: ['href'] }));
  for (const anchor of container.querySelectorAll('a')) {
    const href = url(anchor.getAttribute('href'));
    if (!href) anchor.replaceWith(document.createTextNode(anchor.textContent));
    else { anchor.href = href; anchor.target = '_blank'; anchor.rel = 'noopener noreferrer'; }
  }
  return container;
}

// Asks for the running search until it ends. A missed poll is retried; the search keeps running.
async function finished(run, onProgress) {
  let misses = 0;
  let current = run;
  while (current?.state === 'running') {
    onProgress(current);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    try {
      const next = (await jobsApi('/run')).run;
      if (next?.id !== run.id) break;
      current = next;
      misses = 0;
    } catch (error) {
      if ((misses += 1) >= 5) throw error;
    }
  }
  if (current?.state === 'done') return current.data;
  throw new Error(current?.state === 'failed' ? current.error : 'The search was interrupted.');
}

export function initJobSearch() {
  const select = (selector) => document.querySelector(selector);
  const panel = select('#job-search');
  const discoveryForm = select('#job-discovery-form');
  const filterForm = select('#job-saved-filters');
  const searchButton = select('#job-discover');
  const boardsForm = select('#job-boards-form');
  const boardsButton = select('#job-boards-search');
  const results = select('#job-results');
  const detail = select('#job-detail');
  const latestButton = select('#job-show-latest');
  const savedButton = select('#job-show-saved');
  const trackerButton = select('#job-show-tracker');
  const reload = select('#job-reload');
  const searchStatus = select('#job-search-status');
  const funnel = initJobFunnel();
  let initialized = false;
  let loading = false;
  let configured = false;
  let connected = false;
  let searching = false;
  let removing = false;
  let tracker = { items: [], statuses: [] };
  let trackerFilter = '';
  let mode = 'saved';
  let page = 1;
  let latest = null;
  let listVersion = 0;
  let detailVersion = 0;

  function empty(message) { return node('p', message, 'js-empty'); }
  function clearDetail() {
    ++detailVersion;
    detail.replaceChildren(node('h2', 'A closer look.'), node('p', 'Select a job to read its description, requirements, and source links.'));
  }
  function buttons() {
    searchButton.disabled = !configured || searching || removing || loading;
    for (const button of detail.querySelectorAll('.js-remove')) button.disabled = searching || removing;
    boardsButton.disabled = !connected || searching || removing || loading;
    select('#job-discovery-fields').disabled = searching;
    select('#job-boards-fields').disabled = searching;
    latestButton.disabled = !latest;
    latestButton.setAttribute('aria-pressed', String(mode === 'latest'));
    savedButton.setAttribute('aria-pressed', String(mode === 'saved'));
    trackerButton.setAttribute('aria-pressed', String(mode === 'tracker'));
    filterForm.hidden = mode !== 'saved';
    select('#job-pagination').hidden = mode !== 'saved';
  }
  function statusBadge(item) {
    return node('span', `${words(item.status)} · ${day(item.status_date)}`, `js-status js-status-${item.status}`);
  }
  function refreshBadges() {
    for (const card of results.querySelectorAll('.js-card[data-identity]')) {
      card.querySelector('.js-status')?.remove();
      const tracked = tracker.items.find((item) => item.identity === card.dataset.identity);
      if (tracked) card.append(statusBadge(tracked));
    }
  }
  function nextStatus(status) {
    const order = ['created', 'interested', 'applied', 'interview', 'offer'];
    const index = order.indexOf(status);
    return index >= 0 && index < order.length - 1 ? order[index + 1] : status;
  }
  // Dated status history plus a form to add the next step; onChange lets the owner redraw its own view.
  function trackPanel(identity, onChange) {
    const item = tracker.items.find((entry) => entry.identity === identity);
    const panel = node('section', undefined, 'js-track');
    panel.append(node('h3', 'Tracker'));
    panel.append(node('p', item ? `Current status: ${words(item.status)} since ${day(item.status_date)}` : 'Not tracked yet. Add a status to start a dated history.', 'js-note'));
    const form = node('form', undefined, 'js-track-form');
    const statusSelect = node('select'); statusSelect.name = 'status'; statusSelect.setAttribute('aria-label', 'Status');
    for (const status of tracker.statuses) { const option = node('option', words(status)); option.value = status; statusSelect.append(option); }
    const dateInput = node('input'); dateInput.type = 'date'; dateInput.name = 'event_date'; dateInput.required = true; dateInput.value = today(); dateInput.setAttribute('aria-label', 'Date');
    const noteInput = node('input'); noteInput.type = 'text'; noteInput.name = 'note'; noteInput.maxLength = 500; noteInput.placeholder = 'Note (optional)'; noteInput.setAttribute('aria-label', 'Note');
    const submit = node('button', 'Add to tracker', 'button button-secondary'); submit.type = 'submit';
    const message = node('p', '', 'js-note'); message.setAttribute('role', 'status');
    form.append(statusSelect, dateInput, noteInput, submit);
    if (item) statusSelect.value = nextStatus(item.status);
    form.addEventListener('submit', async (event) => {
      event.preventDefault(); submit.disabled = true; message.textContent = 'Saving…';
      try {
        tracker = await jobsApi('/track', { identity, status: statusSelect.value, event_date: dateInput.value, note: noteInput.value.trim() });
        refreshBadges(); onChange();
      } catch (error) { message.textContent = error.message; submit.disabled = false; }
    });
    panel.append(form, message);
    if (item) {
      const timeline = node('ol', undefined, 'js-timeline');
      for (const entry of [...item.events].reverse()) {
        const row = node('li');
        row.append(node('span', words(entry.status), `js-status js-status-${entry.status}`), node('time', day(entry.event_date)));
        if (entry.note) { const note = node('span', entry.note, 'js-note'); note.dir = 'auto'; row.append(note); }
        const drop = node('button', '×', 'js-event-remove'); drop.type = 'button';
        drop.setAttribute('aria-label', `Remove ${words(entry.status)} entry from ${day(entry.event_date)}`);
        drop.addEventListener('click', async () => {
          if (!window.confirm('Remove this tracker entry?')) return;
          try { tracker = await jobsApi('/untrack', { identity, event_id: entry.id }); refreshBadges(); onChange(); }
          catch (error) { message.textContent = error.message; }
        });
        row.append(drop); timeline.append(row);
      }
      panel.append(timeline);
    }
    return panel;
  }
  function renderJobs(jobs, title, emptyMessage) {
    select('#job-results-title').textContent = title;
    results.replaceChildren(...(jobs.length ? jobs.map((job) => {
      const card = node('button', undefined, 'js-card');
      card.type = 'button'; card.dataset.identity = job.identity;
      card.setAttribute('aria-pressed', 'false');
      const company = node('span', job.company || 'Employer not published', 'js-company'); company.dir = 'auto';
      const heading = node('h3', job.title); heading.dir = 'auto';
      card.append(company, heading,
        node('p', [job.location || 'Location not published', job.seniority || 'Seniority unknown', sources[job.source]].filter(Boolean).join(' · ')),
        node('small', `Found ${date(job.first_seen)} · last seen ${date(job.last_seen)}`));
      const tracked = tracker.items.find((item) => item.identity === job.identity);
      if (tracked) card.append(statusBadge(tracked));
      if (!job.description_available) card.append(node('p', 'Description unavailable'));
      card.addEventListener('click', () => showDetail(job.identity));
      return card;
    }) : [empty(emptyMessage)]));
  }
  async function showDetail(identity) {
    const version = ++detailVersion;
    for (const card of results.querySelectorAll('.js-card')) card.setAttribute('aria-pressed', String(card.dataset.identity === identity));
    detail.replaceChildren(node('p', 'Loading saved job details…'));
    try {
      const job = await jobsApi(`/detail/${encodeURIComponent(identity)}`);
      if (version !== detailVersion) return;
      const heading = node('h2', job.title); heading.dir = 'auto';
      detail.replaceChildren(node('span', job.company || 'Employer not published', 'js-company'), heading,
        node('p', [job.location || 'Location not published', job.employment_type, job.remote_type, job.seniority].filter(Boolean).join(' · ')),
        node('p', `Found ${date(job.first_seen)} · last seen ${date(job.last_seen)}`, 'js-note'),
        node('p', job.status === 'unavailable' ? 'Previously saved posting is now unavailable. Verify directly with the employer.' : 'Active status unverified. Public page presence does not confirm this job is still open.', 'js-warning'));
      const links = node('div', undefined, 'js-links');
      const posting = externalLink(job.job_url, 'Open posting ↗');
      const apply = externalLink(job.apply_url, 'Published application page ↗');
      if (posting) links.append(posting);
      if (apply) links.append(apply);
      detail.append(links);
      if (job.source === 'comeet' && posting) {
        const applyHere = node('button', 'Apply through CV Studio', 'button button-primary');
        applyHere.type = 'button';
        applyHere.addEventListener('click', () => window.dispatchEvent(new CustomEvent('studio:apply', { detail: { url: job.job_url } })));
        detail.append(applyHere);
      }
      const trackSlot = node('div');
      const drawTrack = () => trackSlot.replaceChildren(trackPanel(job.identity, () => { drawTrack(); if (mode === 'tracker') showTracker(true); }));
      drawTrack(); detail.append(trackSlot);
      const remove = node('button', 'Remove opportunity', 'js-remove');
      remove.type = 'button'; remove.disabled = searching || removing;
      const removalStatus = node('p', '', 'js-note'); removalStatus.setAttribute('role', 'status');
      remove.addEventListener('click', async () => {
        if (searching || removing || !window.confirm(`Remove “${job.title}” from saved opportunities? This only deletes the local record. A future search may find it again.`)) return;
        removing = true; buttons(); removalStatus.textContent = 'Removing saved opportunity…';
        try {
          await jobsApi('/remove', { identity: job.identity, removal_approved: true });
          if (latest) latest.jobs = latest.jobs.filter((item) => item.identity !== job.identity);
          if (mode === 'latest') showLatest();
          else await loadSaved();
          searchStatus.textContent = 'Opportunity removed from saved jobs. No Serper credits used. A future search may find it again.';
        } catch (error) { removalStatus.textContent = `${error.message} Reload saved jobs to check before retrying.`; }
        finally { removing = false; buttons(); }
      });
      detail.append(remove, removalStatus);
      if (!apply) detail.append(node('p', 'No explicit application URL was found. Use the posting link to check available options.', 'js-note'));
      detail.append(node('h3', 'Description'), job.description ? content(job.description) : node('p', 'Description not published or not extracted.'));
      detail.append(node('h3', 'Requirements'), job.requirements ? content(job.requirements) : node('p', 'Requirements were not extracted as a separate field; they may be included in the description.'));
      detail.append(node('p', `Found ${date(job.first_seen)} · last seen ${date(job.last_seen)} · ${words(job.extraction_method)} · original text, not translated`, 'js-note'));
      if (job.queries?.length) {
        const provenance = node('details'); provenance.append(node('summary', 'Queries that discovered this job'));
        provenance.append(...job.queries.map((query) => node('p', query, 'js-note')));
        detail.append(provenance);
      }
      if (window.matchMedia('(max-width: 760px)').matches) detail.scrollIntoView({ block: 'start', behavior: 'instant' });
    } catch (error) { if (version === detailVersion) detail.replaceChildren(empty(error.message)); }
  }

  async function loadSaved(reset = false) {
    if (reset) page = 1;
    const version = ++listVersion;
    clearDetail();
    results.replaceChildren(node('p', 'Reading saved jobs locally…', 'js-note'));
    const submit = filterForm.querySelector('button[type="submit"]');
    submit.disabled = true;
    select('#job-next').disabled = select('#job-previous').disabled = true;
    // Imported resume folders live on the My resumes page, not here.
    const params = new URLSearchParams({ source: 'comeet' });
    for (const [key, value] of new FormData(filterForm)) if (value) params.set(key, String(value));
    params.set('page', String(page));
    try {
      const data = await jobsApi(`/saved?${params}`);
      if (version !== listVersion || mode !== 'saved') return;
      const lastPage = Math.max(1, Math.ceil(data.total / data.page_size));
      if (page > lastPage) { page = lastPage; return await loadSaved(); }
      renderJobs(data.jobs, `${data.total} saved ${data.total === 1 ? 'opportunity' : 'opportunities'}`,
        'No saved jobs match these filters. Run a search to discover postings, or clear the saved filters. Unknown seniority is included when Any is selected.');
      select('#job-page').textContent = `Page ${page} of ${Math.max(1, Math.ceil(data.total / data.page_size))}`;
      select('#job-next').disabled = page * data.page_size >= data.total;
      select('#job-previous').disabled = page === 1;
    } catch (error) { if (version === listVersion && mode === 'saved') results.replaceChildren(empty(error.message)); }
    finally { if (version === listVersion) submit.disabled = false; }
  }
  function showTracked(item) {
    const version = ++detailVersion;
    for (const card of results.querySelectorAll('.js-card')) card.setAttribute('aria-pressed', String(card.dataset.identity === item.identity));
    const draw = () => {
      if (version !== detailVersion) return;
      const current = tracker.items.find((entry) => entry.identity === item.identity);
      if (!current) { clearDetail(); showTracker(true); return; }
      const heading = node('h2', current.title); heading.dir = 'auto';
      detail.replaceChildren(node('span', current.company || 'Employer not published', 'js-company'), heading);
      const links = node('div', undefined, 'js-links');
      for (const [value, label] of [[current.job_url, 'Open posting ↗'], [current.apply_url, 'Published application page ↗']]) {
        const link = externalLink(value, label); if (link) links.append(link);
      }
      const open = node('button', 'View saved job details', 'text-button'); open.type = 'button';
      open.addEventListener('click', () => showDetail(current.identity));
      detail.append(links, open, trackPanel(current.identity, () => { showTracker(true); draw(); }));
    };
    draw();
  }
  function showTracker(keepDetail = false) {
    mode = 'tracker'; ++listVersion;
    filterForm.querySelector('button[type="submit"]').disabled = false;
    buttons(); if (!keepDetail) clearDetail();
    const tracked = tracker.items.filter((item) => !item.job_url?.startsWith('resume://'));
    const items = tracked.filter((item) => !trackerFilter || item.status === trackerFilter);
    select('#job-results-title').textContent = `${tracked.length} tracked ${tracked.length === 1 ? 'job' : 'jobs'}`;
    const chips = node('div', undefined, 'js-chips'); chips.setAttribute('role', 'group'); chips.setAttribute('aria-label', 'Filter tracker by status');
    for (const status of ['', ...tracker.statuses]) {
      const count = status ? tracked.filter((item) => item.status === status).length : tracked.length;
      const chip = node('button', `${status ? words(status) : 'All'} ${count}`); chip.type = 'button';
      chip.setAttribute('aria-pressed', String(trackerFilter === status));
      chip.addEventListener('click', () => { trackerFilter = status; showTracker(); });
      chips.append(chip);
    }
    results.replaceChildren(chips, ...(items.length ? items.map((item) => {
      const card = node('button', undefined, 'js-card'); card.type = 'button'; card.dataset.identity = item.identity;
      card.setAttribute('aria-pressed', 'false');
      const company = node('span', item.company || 'Employer not published', 'js-company'); company.dir = 'auto';
      const heading = node('h3', item.title); heading.dir = 'auto';
      card.append(company, heading, statusBadge(item),
        node('small', `${item.events.length} ${item.events.length === 1 ? 'update' : 'updates'} · first logged ${day(item.events[0].event_date)}`));
      card.addEventListener('click', () => showTracked(item));
      return card;
    }) : [empty(tracked.length ? 'No tracked jobs with this status.' : 'Nothing tracked yet. Open a job and add a status to start tracking.')]));
  }
  function showLatest() {
    if (!latest) return;
    mode = 'latest'; ++listVersion;
    filterForm.querySelector('button[type="submit"]').disabled = false;
    buttons(); clearDetail();
    renderJobs([...latest.jobs].sort(byFound), `${latest.jobs.length} extracted ${latest.jobs.length === 1 ? 'job' : 'jobs'} from latest search`,
      latest.summary.status === 'partial' ? 'No job records extracted in this partial search. Discovered URLs are not validated job records. Review failures and limits above.' : 'No job records extracted. No search is complete; try different keywords.');
  }
  function renderReport(data, keywords) {
    const summary = data.summary;
    const report = select('#job-run'); report.hidden = false;
    report.dataset.partial = String(summary.status === 'partial');
    select('#job-run-title').textContent = `Search: ${keywords}`;
    const coverage = select('#job-run-coverage'); coverage.replaceChildren();
    const failed = data.failures.map((failure) => node('p', `${words(failure.stage)}: ${words(failure.code)}${failure.query ? ` · ${failure.query}` : ''}`, 'js-warning'));
    const outcome = summary.status === 'partial' ? 'Partial / limited search' : 'Search finished';
    if (summary.sites) {
      const perSite = summary.sites.map((site) => `${sources[site.site]}: ${site.found}${site.failed ? ' (failed or blocked)' : ''}`).join(' · ');
      select('#job-run-summary').textContent = `${outcome} · ${perSite} · ${summary.new_jobs_added} new / ${summary.existing_jobs_updated} updated. Not exhaustive coverage.`;
      coverage.append(node('p', `Up to ${summary.results_per_site} results per site in ${summary.location}.`),
        ...summary.sites.filter((site) => site.warnings).map((site) => node('p', `${sources[site.site]} warnings: ${site.warnings} (some details may be missing)`, 'js-warning')), ...failed);
      return;
    }
    const usage = summary.serper;
    const credits = `${usage.reported_credits} provider-reported credits${usage.responses_without_credit_count ? ` · ${usage.responses_without_credit_count} responses without credit counts` : ''}${usage.uncertain_requests ? ` · ${usage.uncertain_requests} requests with uncertain usage` : ''}`;
    select('#job-run-summary').textContent = `${outcome} · ${summary.google_results_retrieved} Google results · ${summary.distinct_posting_urls} distinct posting URLs · ${summary.valid_jobs_extracted} jobs extracted · ${summary.new_jobs_added} new / ${summary.existing_jobs_updated} updated · ${summary.failed_extractions} extraction failures · ${usage.request_attempts} Serper attempts · ${credits}. Not exhaustive coverage.`;
    coverage.append(node('p', summary.limits.length ? `Limits: ${summary.limits.map(words).join(', ')}` : 'No processing cap was reached. This does not establish complete market coverage.'));
    for (const query of summary.queries) coverage.append(node('p', `${query.query} · ${query.pages_received} pages · ${words(query.stop_reason || 'stopped')}${query.error_code ? ` · ${words(query.error_code)}` : ''}`));
    coverage.append(...failed);
  }
  async function connect() {
    if (loading) return;
    loading = true; reload.disabled = true; buttons();
    const status = select('#job-connection-status'); status.textContent = 'Connecting to the local Job Hub backend…';
    try {
      const metadata = await jobsApi('/status');
      configured = metadata.has_api_key;
      connected = true;
      select('#job-backend').textContent = configured ? 'Local backend · Serper key configured' : 'Local backend · API key missing';
      status.textContent = configured ? 'Connected. Saved jobs are local; only Search Comeet uses Serper credits.' : 'Saved jobs and board search remain available. Set SERPER_API_KEY locally in job-hub/.env to enable Search Comeet.';
    } catch (error) {
      configured = connected = false;
      select('#job-backend').textContent = 'Backend setup needed';
      status.textContent = `${error.message} CV editing remains available.`;
    } finally { loading = false; reload.disabled = false; buttons(); }
    // A reloaded page picks up a search that is still running, before anything else can start one.
    const run = await jobsApi('/run').then((data) => data.run, () => null);
    const following = run?.state === 'running' && !searching
      ? follow(async () => run, 'your keywords', 'A search is still running.') : null;
    try { tracker = await jobsApi('/tracker'); } catch { /* tracker stays empty until the backend is available */ }
    if (mode === 'saved') await loadSaved();
    await following;
  }

  discoveryForm.elements.max_requests.addEventListener('input', () => {
    select('#job-credit-limit').textContent = discoveryForm.elements.max_requests.value || 'the selected limit of';
  });
  discoveryForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!configured || searching || removing || loading) return;
    const fields = new FormData(discoveryForm);
    const keywords = String(fields.get('keywords')).trim();
    const payload = { keywords, country: String(fields.get('country')).trim().toLowerCase(),
      pages: Number(fields.get('pages')), max_requests: Number(fields.get('max_requests')), search_approved: true };
    const started = `Searching for “${keywords}”. Up to ${payload.max_requests} Serper attempts; Comeet pages are fetched sequentially. This may take several minutes. No applications are sent.`;
    await follow(async () => (await jobsApi('/search', payload)).run, keywords, started);
  });
  boardsForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!connected || searching || removing || loading) return;
    const fields = new FormData(boardsForm);
    const keywords = String(fields.get('keywords')).trim();
    const payload = { keywords, location: String(fields.get('location')).trim(), sites: fields.getAll('sites').map(String),
      results: Number(fields.get('results')), search_approved: true };
    if (!payload.sites.length) { searchStatus.textContent = 'Choose Indeed, LinkedIn, or both.'; return; }
    const started = `Searching ${payload.sites.map((site) => sources[site]).join(' and ')} for “${keywords}”. This may take a few minutes. No applications are sent.`;
    await follow(async () => (await jobsApi('/boards', payload)).run, keywords, started);
  });
  async function follow(start, keywords, started) {
    searching = true; buttons();
    searchStatus.textContent = started;
    try {
      const data = await finished(await start(), ({ progress }) => {
        if (progress?.results) searchStatus.textContent = `${started} So far: ${progress.results} results, ${progress.jobs} jobs extracted.`;
      });
      latest = data; renderReport(data, keywords); showLatest();
      searchStatus.textContent = `${data.jobs.length} extracted jobs are available below and saved in SQLite. ${data.summary.status === 'partial' ? 'The search was partial; review the report.' : 'Search finished.'}`;
    } catch (error) {
      searchStatus.textContent = `${error.message} Previously saved jobs are preserved. Reload saved jobs before retrying; no automatic retry will run.`;
    } finally { searching = false; buttons(); funnel.refresh(); }
  }
  latestButton.addEventListener('click', showLatest);
  savedButton.addEventListener('click', () => { mode = 'saved'; buttons(); loadSaved(); });
  trackerButton.addEventListener('click', async () => {
    try { tracker = await jobsApi('/tracker'); } catch (error) { searchStatus.textContent = error.message; }
    showTracker();
  });
  reload.addEventListener('click', () => { mode = 'saved'; buttons(); connect(); });
  filterForm.addEventListener('submit', (event) => { event.preventDefault(); loadSaved(true); });
  select('#job-previous').addEventListener('click', () => { if (page > 1) { page -= 1; loadSaved(); } });
  select('#job-next').addEventListener('click', () => { page += 1; loadSaved(); });
  window.addEventListener('studio:workspace', ({ detail }) => {
    if (detail.workspace === 'jobs' && !initialized) { initialized = true; connect(); }
  });
  panel.dataset.source = 'comeet';
}
