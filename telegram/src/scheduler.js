import { Cron } from 'croner';

function pattern(time) {
  const [hour, minute] = time.split(':');
  return `${Number(minute)} ${Number(hour)} * * *`;
}

export function createScheduler({
  times, timezone, enabled, graceMinutes, store, onDue,
  now = () => new Date(), logger = console,
}) {
  const patterns = times.map((time) => ({ time, pattern: pattern(time) }));
  // Paused schedules are used only to compute the most recent occurrence.
  const calendars = patterns.map(({ pattern: expression }) => new Cron(expression, {
    timezone, paused: true, unref: true,
  }));
  const active = patterns.map(({ pattern: expression }) => new Cron(expression, {
    timezone, paused: true, unref: true, protect: true,
    catch: (error) => logger.error?.('Scheduled digest failed.', error),
  }, () => { void fire('scheduled'); }));
  let isEnabled = enabled;
  let running = false;

  async function fire(trigger) {
    if (!isEnabled || running) return false;
    running = true;
    try {
      await onDue(trigger);
      return true;
    } catch (error) {
      logger.error?.(`Digest trigger (${trigger}) failed.`, error);
      return true;
    } finally {
      running = false;
    }
  }

  function latestScheduled(reference) {
    let latest = null;
    for (const calendar of calendars) {
      const [previous] = calendar.previousRuns(1, reference);
      if (previous && (!latest || previous > latest)) latest = previous;
    }
    return latest;
  }

  function nextRun(reference = now()) {
    const candidates = active.map((cron) => cron.nextRun(reference)).filter(Boolean);
    if (!candidates.length) return null;
    return new Date(Math.min(...candidates.map((date) => date.getTime())));
  }

  return {
    start() {
      if (isEnabled) for (const cron of active) cron.resume();
      return { times, timezone, enabled: isEnabled, next: nextRun() };
    },
    stop() {
      for (const cron of [...active, ...calendars]) cron.stop();
    },
    pause() {
      isEnabled = false;
      for (const cron of active) cron.pause();
    },
    resume() {
      isEnabled = true;
      for (const cron of active) cron.resume();
    },
    get enabled() { return isEnabled; },
    get running() { return running; },
    nextRun,
    latestScheduled,
    async catchUp(reference = now()) {
      if (!isEnabled) return { ran: false, reason: 'disabled' };
      const latest = latestScheduled(reference);
      if (!latest) return { ran: false, reason: 'no-schedule' };
      if (reference.getTime() - latest.getTime() > graceMinutes * 60_000) return { ran: false, reason: 'outside-grace', latest };
      const lastStarted = store.lastDigestStartedAt();
      if (lastStarted && new Date(lastStarted).getTime() >= latest.getTime()) return { ran: false, reason: 'already-ran', latest };
      if (running) return { ran: false, reason: 'running', latest };
      const ran = await fire('catchup');
      return ran ? { ran: true, latest } : { ran: false, reason: 'running', latest };
    },
  };
}
