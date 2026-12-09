import { batchJobs } from './digest.js';

const identityPattern = /^[a-f0-9]{64}$/;
const juniorSource = String.raw`\b(?:junior|jr|entry[ -]level|graduate|grad|intern|internship|student|trainee)\b|ג'וניור|זוטר`;
const juniorAnywhere = new RegExp(juniorSource, 'giu');
/** Indeed Israel returns nothing for queries containing "junior", so the search drops it. */
export function searchTerm(keyword) {
  const stripped = keyword.replace(juniorAnywhere, ' ').replace(/\s+/g, ' ').trim();
  return stripped || keyword.trim();
}

/** Job Hub decides: junior by title or description, and a title on topic (job-hub/src/job_hub/boards.py). */
export function keepJob(job) {
  return job?.relevant === true;
}

export function watchTerms(keywords) {
  return [...new Set(keywords.map(searchTerm))];
}

/** The sites watched. LinkedIn rate-limits quickly, so it has one search and a longer interval of its own. */
function watchSources(watch) {
  const { linkedin } = watch;
  return [
    {
      site: 'indeed', label: 'Indeed', terms: watchTerms(watch.keywords), searches: watch.keywords,
      intervalMinutes: watch.intervalMinutes, baselineKey: 'watch_baseline',
    },
    linkedin?.enabled && {
      site: 'linkedin', label: 'LinkedIn', terms: [linkedin.keyword], searches: [linkedin.keyword],
      intervalMinutes: linkedin.intervalMinutes, baselineKey: 'watch_baseline_linkedin', checkedKey: 'watch_checked_linkedin',
    },
  ].filter(Boolean).map((source) => ({ ...source, failureStreak: 0, noticeSent: false }));
}

export function createWatchService({
  store, jobHub, config, deliverBatch, notify,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
}) {
  const { watch } = config;
  let sources = null;
  let running = false;

  /** A source with its own interval is skipped until that has passed, across restarts too. */
  function due(source) {
    if (!source.checkedKey) return true;
    return now() - Number(store.getSetting(source.checkedKey) || 0) >= source.intervalMinutes * 60_000;
  }

  async function search(source) {
    if (source.checkedKey) store.setSetting(source.checkedKey, now());
    const matches = new Map();
    let completed = 0;
    let failed = 0;
    for (const keywords of source.terms) {
      let result;
      try {
        result = await jobHub.boards({
          keywords, location: watch.location, sites: [source.site], results: watch.results, hours: watch.hours,
        });
      } catch {
        failed += 1;
        continue;
      }
      if (result?.summary?.sites?.some((site) => site.failed)) {
        failed += 1;
        continue;
      }
      completed += 1;
      for (const job of Array.isArray(result?.jobs) ? result.jobs : []) {
        if (identityPattern.test(job?.identity) && keepJob(job)) matches.set(job.identity, job);
      }
    }
    return { source, matches, completed, failed };
  }

  async function reportHealth({ source, completed, failed }) {
    if (failed && !completed) {
      source.failureStreak += 1;
      if (source.failureStreak >= watch.failureNoticeAfter && !source.noticeSent) {
        source.noticeSent = true;
        await notify(`The ${source.label} watch has failed ${source.failureStreak} checks in a row, probably a block or rate limit. It keeps trying every ${source.intervalMinutes} minutes and will not repeat this message.`).catch(() => {});
      }
      return;
    }
    source.failureStreak = 0;
    if (source.noticeSent) {
      source.noticeSent = false;
      await notify(`The ${source.label} watch is working again.`).catch(() => {});
    }
  }

  async function run() {
    if (running) return { skipped: true };
    running = true;
    try {
      sources ??= watchSources(watch);
      const checks = [];
      for (const source of sources.filter(due)) checks.push(await search(source));
      for (const check of checks) await reportHealth(check);

      const failed = checks.reduce((sum, check) => sum + check.failed, 0);
      if (failed && !checks.some((check) => check.completed)) return { status: 'failed', failed };

      const fresh = [];
      let started = false;
      let recorded = null;
      for (const { source, matches, completed, failed: sourceFailed } of checks) {
        const found = store.filterUndelivered([...matches.values()]);
        if (store.getSetting(source.baselineKey) === 'done') {
          started = true;
          fresh.push(...found);
        } else if (completed && !sourceFailed) {
          // Without this a source's first check would send everything posted in the window.
          store.markDelivered(found.map((job) => job.identity), null);
          store.setSetting(source.baselineKey, 'done');
          recorded = (recorded ?? 0) + found.length;
          await notify(`${source.label} watch started: ${source.searches.join(', ')} in ${watch.location}, every ${source.intervalMinutes} minutes. ${found.length} current posting${found.length === 1 ? '' : 's'} recorded; you will be messaged about new ones only.`).catch(() => {});
        }
      }
      if (!started) return recorded === null ? { status: 'partial', failed, new: 0 } : { status: 'baseline', recorded };

      // Anything over the cap is not marked, so a later check sends it.
      const sending = fresh.slice(0, watch.maxPerRun);
      const batches = batchJobs(sending, { maxJobs: config.digest.batchSize, maxCharacters: config.digest.batchCharacters });
      let delivered = 0;
      for (const [index, batch] of batches.entries()) {
        await deliverBatch(batch, { index: index + 1, total: batches.length, newCount: sending.length });
        store.markDelivered(batch.map((job) => job.identity), null);
        delivered += batch.length;
        if (index < batches.length - 1 && config.digest.throttleMs > 0) await sleep(config.digest.throttleMs);
      }
      return { status: failed ? 'partial' : 'completed', failed, new: fresh.length, delivered };
    } finally {
      running = false;
    }
  }

  return { run, get running() { return running; } };
}

/** One check at a time: the next starts a full interval after the previous finished. */
export function createWatchLoop({ run, intervalMs, isPaused = () => false, startDelayMs = 5000, logger = console }) {
  let timer = null;
  let stopped = true;

  function schedule(delay) {
    if (stopped) return;
    timer = setTimeout(async () => {
      try {
        if (!isPaused()) await run();
      } catch (error) {
        logger.error?.('Job board watch check failed.', error);
      }
      schedule(intervalMs);
    }, delay);
    timer.unref?.();
  }

  return {
    start() {
      stopped = false;
      schedule(startDelayMs);
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
