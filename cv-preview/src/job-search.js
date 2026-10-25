import DOMPurify from 'dompurify';
import './job-search.css';

const endpoint = '/__cv-preview/jobs';
const node = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};
const words = (value) => String(value || '').replaceAll('_', ' ');
const date = (value) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleDateString() : 'Unknown';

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

async function api(route, payload) {
  const response = await fetch(endpoint + route, { method: payload === undefined ? 'GET' : 'POST',
    cache: 'no-store', credentials: 'same-origin',
    headers: { 'X-CV-Studio': 'job-search', ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Job search requires the local npm run dev or npm run preview server.');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Job search could not complete this request.');
  return result;
}

export function initJobSearch() {
  const select = (selector) => document.querySelector(selector);
  const panel = select('#job-search');
  const discoveryForm = select('#job-discovery-form');
  const filterForm = select('#job-saved-filters');
  const searchButton = select('#job-discover');
  const results = select('#job-results');
  const detail = select('#job-detail');
  const latestButton = select('#job-show-latest');
  const savedButton = select('#job-show-saved');
  const reload = select('#job-reload');
  const searchStatus = select('#job-search-status');
  let initialized = false;
  let loading = false;
  let configured = false;
  let searching = false;
  let removing = false;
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
    select('#job-discovery-fields').disabled = searching;
    latestButton.disabled = !latest;
    latestButton.setAttribute('aria-pressed', String(mode === 'latest'));
    savedButton.setAttribute('aria-pressed', String(mode === 'saved'));
    filterForm.hidden = mode !== 'saved';
    select('#job-pagination').hidden = mode !== 'saved';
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
        node('p', [job.location || 'Location not published', job.seniority || 'Seniority unknown'].join(' · ')),
        node('small', `${words(job.status)} · last seen ${date(job.last_seen)}`));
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
      const job = await api(`/detail/${encodeURIComponent(identity)}`);
      if (version !== detailVersion) return;
      const heading = node('h2', job.title); heading.dir = 'auto';
      detail.replaceChildren(node('span', job.company || 'Employer not published', 'js-company'), heading,
        node('p', [job.location || 'Location not published', job.employment_type, job.remote_type, job.seniority].filter(Boolean).join(' · ')),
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
      const remove = node('button', 'Remove opportunity', 'js-remove');
      remove.type = 'button'; remove.disabled = searching || removing;
      const removalStatus = node('p', '', 'js-note'); removalStatus.setAttribute('role', 'status');
      remove.addEventListener('click', async () => {
        if (searching || removing || !window.confirm(`Remove “${job.title}” from saved opportunities? This only deletes the local record. A future search may find it again.`)) return;
        removing = true; buttons(); removalStatus.textContent = 'Removing saved opportunity…';
        try {
          await api('/remove', { identity: job.identity, removal_approved: true });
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
      detail.append(node('p', `First seen ${date(job.first_seen)} · last seen ${date(job.last_seen)} · ${words(job.extraction_method)} · original text, not translated`, 'js-note'));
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
    const params = new URLSearchParams();
    for (const [key, value] of new FormData(filterForm)) if (value) params.set(key, String(value));
    params.set('page', String(page));
    try {
      const data = await api(`/saved?${params}`);
      if (version !== listVersion || mode !== 'saved') return;
      const lastPage = Math.max(1, Math.ceil(data.total / data.page_size));
      if (page > lastPage) { page = lastPage; return await loadSaved(); }
      renderJobs(data.jobs, `${data.total} saved ${data.total === 1 ? 'opportunity' : 'opportunities'}`,
        'No saved jobs match these filters. Run Search Comeet to discover postings, or clear the saved filters. Unknown seniority is included when Any is selected.');
      select('#job-page').textContent = `Page ${page} of ${Math.max(1, Math.ceil(data.total / data.page_size))}`;
      select('#job-next').disabled = page * data.page_size >= data.total;
      select('#job-previous').disabled = page === 1;
    } catch (error) { if (version === listVersion && mode === 'saved') results.replaceChildren(empty(error.message)); }
    finally { if (version === listVersion) submit.disabled = false; }
  }
  function showLatest() {
    if (!latest) return;
    mode = 'latest'; ++listVersion;
    filterForm.querySelector('button[type="submit"]').disabled = false;
    buttons(); clearDetail();
    renderJobs(latest.jobs, `${latest.jobs.length} extracted ${latest.jobs.length === 1 ? 'job' : 'jobs'} from latest search`,
      latest.summary.status === 'partial' ? 'No job records extracted in this partial search. Discovered URLs are not validated job records. Review failures and limits above.' : 'No job records extracted. Google is not a complete index; try different keywords.');
  }
  function renderReport(data, keywords) {
    const summary = data.summary;
    const usage = summary.serper;
    const report = select('#job-run'); report.hidden = false;
    report.dataset.partial = String(summary.status === 'partial');
    select('#job-run-title').textContent = `Search: ${keywords}`;
    const credits = `${usage.reported_credits} provider-reported credits${usage.responses_without_credit_count ? ` · ${usage.responses_without_credit_count} responses without credit counts` : ''}${usage.uncertain_requests ? ` · ${usage.uncertain_requests} requests with uncertain usage` : ''}`;
    select('#job-run-summary').textContent = `${summary.status === 'partial' ? 'Partial / limited search' : 'Search finished'} · ${summary.google_results_retrieved} Google results · ${summary.distinct_posting_urls} distinct posting URLs · ${summary.valid_jobs_extracted} jobs extracted · ${summary.new_jobs_added} new / ${summary.existing_jobs_updated} updated · ${summary.failed_extractions} extraction failures · ${usage.request_attempts} Serper attempts · ${credits}. Not exhaustive coverage.`;
    const coverage = select('#job-run-coverage'); coverage.replaceChildren();
    coverage.append(node('p', summary.limits.length ? `Limits: ${summary.limits.map(words).join(', ')}` : 'No processing cap was reached. This does not establish complete market coverage.'));
    for (const query of summary.queries) coverage.append(node('p', `${query.query} · ${query.pages_received} pages · ${words(query.stop_reason || 'stopped')}${query.error_code ? ` · ${words(query.error_code)}` : ''}`));
    for (const failure of data.failures) coverage.append(node('p', `${words(failure.stage)}: ${words(failure.code)}${failure.query ? ` · ${failure.query}` : ''}`, 'js-warning'));
  }
  async function connect() {
    if (loading) return;
    loading = true; reload.disabled = true; buttons();
    const status = select('#job-connection-status'); status.textContent = 'Connecting to the local Job Hub backend…';
    try {
      const metadata = await api('/status');
      configured = metadata.has_api_key;
      select('#job-backend').textContent = configured ? 'Local backend · Serper key configured' : 'Local backend · API key missing';
      status.textContent = configured ? 'Connected. Saved jobs are local; only Search Comeet uses Serper credits.' : 'Saved jobs remain available. Set SERPER_API_KEY locally in job-hub/.env to enable new searches.';
    } catch (error) {
      configured = false;
      select('#job-backend').textContent = 'Backend setup needed';
      status.textContent = `${error.message} CV editing remains available.`;
    } finally { loading = false; reload.disabled = false; buttons(); }
    if (mode === 'saved') await loadSaved();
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
    searching = true; buttons();
    searchStatus.textContent = `Searching for “${keywords}”. Up to ${payload.max_requests} Serper attempts; Comeet pages are fetched sequentially. This may take several minutes. No applications are sent.`;
    try {
      const data = await api('/search', payload);
      latest = data; renderReport(data, keywords); showLatest();
      searchStatus.textContent = `${data.jobs.length} extracted jobs are available below and saved in SQLite. ${data.summary.status === 'partial' ? 'The search was partial; review the report.' : 'Search finished.'}`;
    } catch (error) {
      searchStatus.textContent = `${error.message} Previously saved jobs are preserved. Reload saved jobs before retrying; no automatic paid retry will run.`;
    } finally { searching = false; buttons(); }
  });
  latestButton.addEventListener('click', showLatest);
  savedButton.addEventListener('click', () => { mode = 'saved'; buttons(); loadSaved(); });
  reload.addEventListener('click', () => { mode = 'saved'; buttons(); connect(); });
  filterForm.addEventListener('submit', (event) => { event.preventDefault(); loadSaved(true); });
  select('#job-previous').addEventListener('click', () => { if (page > 1) { page -= 1; loadSaved(); } });
  select('#job-next').addEventListener('click', () => { page += 1; loadSaved(); });
  window.addEventListener('studio:workspace', ({ detail }) => {
    if (detail.workspace === 'jobs' && !initialized) { initialized = true; connect(); }
  });
  panel.dataset.source = 'comeet';
}
