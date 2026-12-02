import { batchJobs } from './digest.js';

const identityPattern = /^[a-f0-9]{64}$/;
const juniorSource = String.raw`\b(?:junior|jr|entry[ -]level|graduate|grad|intern|internship|student|trainee)\b|ג'וניור|זוטר`;
const juniorAnywhere = new RegExp(juniorSource, 'giu');
const juniorWords = new RegExp(juniorSource, 'iu');
const seniorWords = /\b(senior|sr|lead|principal|staff|head|director|manager|architect|vp|expert)\b/iu;

/** Indeed Israel returns nothing for queries containing "junior", so the search drops it. */
export function searchTerm(keyword) {
  const stripped = keyword.replace(juniorAnywhere, ' ').replace(/\s+/g, ' ').trim();
  return stripped || keyword.trim();
}

/** Junior-looking titles and unlabelled ones stay; titles that name a senior level go. */
export function keepTitle(title) {
  const text = String(title || '');
  return juniorWords.test(text) || !seniorWords.test(text);
}

export function watchTerms(keywords) {
  return [...new Set(keywords.map(searchTerm))];
}

export function createWatchService({
  store, jobHub, config, deliverBatch, notify,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const { watch } = config;
  let running = false;
  let failureStreak = 0;
  let noticeSent = false;

  async function run() {
    if (running) return { skipped: true };
    running = true;
    try {
      const matches = new Map();
      let completed = 0;
      let failed = 0;
      for (const keywords of watchTerms(watch.keywords)) {
        let result;
        try {
          result = await jobHub.boards({
            keywords, location: watch.location, sites: watch.sites, results: watch.results, hours: watch.hours,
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
          if (identityPattern.test(job?.identity) && keepTitle(job.title)) matches.set(job.identity, job);
        }
      }

      if (failed && !completed) {
        failureStreak += 1;
        if (failureStreak >= watch.failureNoticeAfter && !noticeSent) {
          noticeSent = true;
          await notify(`The Indeed watch has failed ${failureStreak} checks in a row, probably a block or rate limit. It keeps trying every ${watch.intervalMinutes} minutes and will not repeat this message.`).catch(() => {});
        }
        return { status: 'failed', failed };
      }
      failureStreak = 0;
      if (noticeSent) {
        noticeSent = false;
        await notify('The Indeed watch is working again.').catch(() => {});
      }

      const fresh = store.filterUndelivered([...matches.values()]);
      if (store.getSetting('watch_baseline') !== 'done') {
        // Without this the first check would send everything posted in the window.
        if (failed) return { status: 'partial', failed, new: 0 };
        store.markDelivered(fresh.map((job) => job.identity), null);
        store.setSetting('watch_baseline', 'done');
        await notify(`Indeed watch started: ${watch.keywords.join(', ')} in ${watch.location}, every ${watch.intervalMinutes} minutes. ${fresh.length} current posting${fresh.length === 1 ? '' : 's'} recorded; you will be messaged about new ones only.`).catch(() => {});
        return { status: 'baseline', recorded: fresh.length };
      }

      // Anything over the cap is not marked, so the next check sends it.
      const due = fresh.slice(0, watch.maxPerRun);
      const batches = batchJobs(due, { maxJobs: config.digest.batchSize, maxCharacters: config.digest.batchCharacters });
      let delivered = 0;
      for (const [index, batch] of batches.entries()) {
        await deliverBatch(batch, { index: index + 1, total: batches.length, newCount: due.length });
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
        logger.error?.('Indeed watch check failed.', error);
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
