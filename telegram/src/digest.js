import { inlineText } from './format.js';

export function jobCard(job) {
  const title = inlineText(job.title, 200) || 'Untitled role';
  const company = inlineText(job.company, 160);
  const location = inlineText(job.location, 160);
  const seniority = inlineText(job.seniority, 80);
  const experience = inlineText(job.experience, 40);
  const unstated = job.relevant === true && !seniority && 'level not stated';
  const details = [location, seniority || unstated, experience && `needs ${experience}`].filter(Boolean).join(' · ');
  return `${company ? `${title} — ${company}` : title}${details ? `\n${details}` : ''}`;
}

export function batchJobs(jobs, { maxJobs = 8, maxCharacters = 3400 } = {}) {
  const batches = [];
  let current = [];
  let length = 0;
  for (const job of jobs) {
    const cardLength = jobCard(job).length + 2;
    if (current.length && (current.length >= maxJobs || length + cardLength > maxCharacters)) {
      batches.push(current);
      current = [];
      length = 0;
    }
    current.push(job);
    length += cardLength;
  }
  if (current.length) batches.push(current);
  return batches;
}

export function warningLines(summary = {}, failures = []) {
  const lines = ['Search notes'];
  const status = summary.status === 'partial' ? 'partial' : 'completed within its configured limits';
  lines.push(`Coverage is not exhaustive; this run ${status}.`);
  if (Array.isArray(summary.limits) && summary.limits.length) {
    lines.push(`Limits reached: ${summary.limits.join(', ')}.`);
  }
  const extractionFailures = Number(summary.failed_extractions || 0);
  if (extractionFailures > 0) {
    lines.push(`${extractionFailures} discovered posting${extractionFailures === 1 ? '' : 's'} could not be extracted.`);
  }
  const failedShares = Number(summary.failures || failures.length || 0);
  if (failedShares > 0) lines.push(`Search/extraction failures: ${failedShares}.`);
  const usage = summary.serper || {};
  const attempts = Number(usage.request_attempts || 0);
  const credits = Number(usage.reported_credits || 0);
  if (attempts || credits) {
    lines.push(`Serper request attempts: ${attempts}; reported credits: ${credits}.`);
  }
  if (Number(usage.uncertain_requests || 0) > 0) {
    lines.push(`Requests with uncertain credit use: ${usage.uncertain_requests}.`);
  }
  if (Number(usage.responses_without_credit_count || 0) > 0) {
    lines.push(`Responses without a credit count: ${usage.responses_without_credit_count}.`);
  }
  return lines;
}

export function noNewJobsMessage(summary = {}) {
  const suffix = summary.status === 'partial' ? ' The search was partial; coverage is not exhaustive.' : '';
  return `No new jobs since the last delivery.${suffix}`;
}

export function createDigestService({
  store, jobHub, config, deliverBatch, notify,
  now = () => new Date(), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  logger = console,
}) {
  let running = false;

  async function run(trigger = 'scheduled') {
    if (running) return { skipped: true, reason: 'A digest is already running.' };
    running = true;
    const startedAt = now().toISOString();
    let runId = null;
    let delivered = 0;
    let newJobs = 0;
    let summary = null;
    async function flushPending(knownJobs = []) {
      const known = new Map(knownJobs.map((job) => [job.identity, job]));
      const pending = [];
      for (const { identity } of store.pendingDeliveries()) {
        try {
          pending.push(known.get(identity) || await jobHub.detail(identity));
        } catch (error) {
          // Explicitly deleted saved opportunities cannot be rendered again.
          if (error.status === 404) store.removePendingDelivery(identity);
          else throw error;
        }
      }
      newJobs += pending.length;
      const batches = batchJobs(pending, {
        maxJobs: config.digest.batchSize, maxCharacters: config.digest.batchCharacters,
      });
      for (const [index, batch] of batches.entries()) {
        await deliverBatch(batch, { index: index + 1, total: batches.length, newCount: pending.length, runId });
        store.markDelivered(batch.map((job) => job.identity), runId, now().toISOString());
        delivered += batch.length;
        if (index < batches.length - 1 && config.digest.throttleMs > 0) await sleep(config.digest.throttleMs);
      }
    }
    try {
      runId = store.startDigestRun(trigger, startedAt);
      // Retry local delivery before spending any search credits. Identities are
      // durable; descriptions remain exclusively in Job Hub's database.
      try {
        await flushPending();
      } catch (error) {
        const message = 'Pending delivery failed. No new search was run; queued jobs will be retried on the next run.';
        store.finishDigestRun(runId, { status: 'partial', newJobs, delivered, error: message, finishedAt: now().toISOString() });
        await notify(message).catch(() => {});
        return { status: 'partial', newJobs, delivered, runId, error: message };
      }
      let result;
      try {
        result = await jobHub.search(config.job);
      } catch (error) {
        const message = error.status ? error.message : 'The search backend is unavailable.';
        store.finishDigestRun(runId, { status: 'failed', newJobs, delivered, error: message, finishedAt: now().toISOString() });
        await notify(`Search failed: ${message}\n\nNo automatic retry was attempted. Use /digest to retry after checking job-hub/.env.`).catch(() => {});
        return { status: 'failed', error: message, runId };
      }

      summary = result?.summary || {};
      const failures = Array.isArray(result?.failures) ? result.failures : [];
      const seen = new Set();
      const jobs = Array.isArray(result?.jobs)
        ? result.jobs.filter((job) => {
          if (typeof job?.identity !== 'string' || seen.has(job.identity)) return false;
          seen.add(job.identity);
          return true;
        })
        : [];
      const fresh = store.filterUndelivered(jobs);
      store.enqueueDeliveries(fresh, now().toISOString());
      try {
        await flushPending(fresh);
      } catch (error) {
        const message = 'Delivery stopped. Undelivered jobs remain queued for the next run without repeating this search.';
        store.finishDigestRun(runId, {
          status: 'partial', newJobs, delivered, summary,
          error: `${message} ${error?.message || ''}`.trim(), finishedAt: now().toISOString(),
        });
        await notify(`Delivery failed: ${error?.message || 'Telegram rejected a message.'}\n\n${message}`).catch(() => {});
        return { status: 'partial', newJobs, delivered, runId, summary, error: message };
      }
      if (!newJobs && config.digest.emptyNotify) await notify(noNewJobsMessage(summary)).catch(() => {});
      const notes = warningLines(summary, failures);
      if (notes.length) await notify(notes.join('\n')).catch((error) => logger.warn?.('Could not send search notes.', error));
      store.finishDigestRun(runId, {
        status: 'completed', newJobs, delivered, summary, finishedAt: now().toISOString(),
      });
      return { status: 'completed', newJobs, delivered, runId, summary };
    } catch (error) {
      const message = 'The digest stopped unexpectedly. No automatic retry was attempted.';
      if (runId !== null) {
        try {
          store.finishDigestRun(runId, {
            status: 'failed', newJobs, delivered, summary, error: error?.message || message, finishedAt: now().toISOString(),
          });
        } catch {}
      }
      await notify(`${message}\n${error?.message || 'Unknown error.'}`).catch(() => {});
      return { status: 'failed', error: message, runId };
    } finally {
      running = false;
    }
  }

  return { run, get running() { return running; } };
}
