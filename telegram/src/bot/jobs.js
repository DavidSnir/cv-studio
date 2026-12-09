import { InlineKeyboard } from 'grammy';
import { createDigestService, jobCard } from '../digest.js';
import { createWatchService } from '../watch.js';
import { formatDateTime, htmlToText, inlineText, splitText } from '../format.js';
import { safeUrl } from './views.js';

/** Digests and saved jobs. */
export function createJobsFlow({ bot, config, store, jobHub, logger, chat, flow, run }) {
  const { sendText, sendLong, answer, edit, replyError } = chat;

  async function deliverBatch(jobs, meta) {
    const lines = [`New jobs — message ${meta.index}/${meta.total} (${meta.newCount} new)`];
    const keyboard = new InlineKeyboard();
    for (const job of jobs) {
      lines.push('', jobCard(job));
      const token = store.tokenFor('job', job.identity);
      keyboard.text(`Details: ${inlineText(job.title, 40)}`, `job:${token}`).row();
    }
    await sendText(lines.join('\n'), { reply_markup: keyboard });
  }

  const digest = createDigestService({
    store,
    jobHub,
    config,
    deliverBatch,
    notify: (text) => sendLong(text),
    logger,
  });

  async function deliverWatchBatch(jobs, meta) {
    const sites = [['indeed', 'Indeed'], ['linkedin', 'LinkedIn']]
      .filter(([site]) => jobs.some((job) => job.source === site)).map(([, name]) => name);
    const lines = [`New on ${sites.join(' and ') || 'job boards'} — ${meta.newCount} new${meta.total > 1 ? ` (message ${meta.index}/${meta.total})` : ''}`];
    const keyboard = new InlineKeyboard();
    for (const job of jobs) {
      lines.push('', jobCard(job));
      const token = store.tokenFor('job', job.identity);
      keyboard.text(`Details: ${inlineText(job.title, 40)}`, `job:${token}`).row();
    }
    await sendText(lines.join('\n'), { reply_markup: keyboard });
  }

  const watch = createWatchService({
    store,
    jobHub,
    config,
    deliverBatch: deliverWatchBatch,
    notify: (text) => sendLong(text),
    logger,
  });

  async function showSavedJobs(page = 1) {
    const result = await jobHub.saved({ page });
    const total = Number(result.total || 0);
    const jobs = Array.isArray(result.jobs) ? result.jobs : [];
    const shownPage = Number(result.page || page);
    const pageSize = Number(result.page_size || 20);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    if (!jobs.length) {
      await sendText('No saved jobs. Run /digest to search Comeet.');
      return;
    }
    const lines = [`Saved jobs — page ${shownPage}/${totalPages} (${total} total)`];
    const keyboard = new InlineKeyboard();
    for (const [index, job] of jobs.entries()) {
      lines.push('', `${index + 1 + (shownPage - 1) * pageSize}. ${inlineText(job.title, 120)}${job.company ? ` — ${inlineText(job.company, 100)}` : ''}${job.location ? `\n${inlineText(job.location, 100)}` : ''}`);
      const token = store.tokenFor('job', job.identity);
      keyboard.text(`${index + 1}. ${inlineText(job.title, 40)}`, `job:${token}`).row();
    }
    if (shownPage > 1) keyboard.text('Newer', `jobs:${shownPage - 1}`);
    if (shownPage < totalPages) keyboard.text('Older', `jobs:${shownPage + 1}`);
    const chunks = splitText(lines.join('\n'));
    for (const [index, chunk] of chunks.entries()) {
      await sendText(chunk, index === chunks.length - 1 ? { reply_markup: keyboard } : {});
    }
  }

  async function showJob(identity, page = 1) {
    const job = await jobHub.detail(identity);
    const pasted = flow.vacancy(identity);
    const description = htmlToText(job.description) || htmlToText(pasted);
    const requirements = htmlToText(job.requirements);
    const token = store.tokenFor('job', identity);
    if (!description) {
      flow.awaitingVacancy = { identity, page };
      await sendText(
        `The description for “${inlineText(job.title, 120)}” is missing.\n\nPaste the vacancy description here and I will use it only for this draft. /cancel to stop.`,
        { reply_markup: new InlineKeyboard().text('Back', `jobs:${page}`) },
      );
      return;
    }
    const header = [
      `${inlineText(job.title, 200)}${job.company ? ` — ${inlineText(job.company, 160)}` : ''}`,
      [job.location, job.seniority, job.employment_type].map((value) => inlineText(value, 120)).filter(Boolean).join(' · '),
      job.job_url ? `Posting: ${job.job_url}` : '',
    ].filter(Boolean).join('\n');
    const parts = [header, '', 'Description', description.slice(0, 40_000)];
    if (requirements) parts.push('', 'Requirements', requirements.slice(0, 20_000));
    if (pasted && !htmlToText(job.description)) parts.push('', '(Description supplied by you for this draft only.)');
    const chunks = splitText(parts.join('\n'));
    for (const [index, chunk] of chunks.entries()) {
      const keyboard = index === chunks.length - 1
        ? (() => {
          const row = new InlineKeyboard()
            .text('Draft a Resume', `draft:${token}`).row();
          const url = safeUrl(job.job_url);
          if (url) row.url('Open posting', url).row();
          row.text('Back', `jobs:${page}`);
          return row;
        })()
        : undefined;
      await sendText(chunk, keyboard ? { reply_markup: keyboard } : {});
    }
  }

  function register() {
    bot.command('digest', async (ctx) => {
      if (digest.running) {
        await ctx.reply('A digest is already running.');
        return;
      }
      const token = store.tokenFor('digest', String(ctx.update.update_id));
      await ctx.reply([
        'Run a Comeet search now?',
        `Keywords: ${config.job.keywords} · country: ${config.job.country} · pages: ${config.job.pages} · request attempts: ${config.job.maxRequests}`,
        'This may spend Serper credits. A failed search is not retried automatically.',
      ].join('\n'), {
        reply_markup: new InlineKeyboard().text('Run search', `digest:run:${token}`).row().text('Cancel', `digest:cancel:${token}`),
      });
    });

    bot.command('jobs', async () => {
      try { await showSavedJobs(1); } catch (error) { await replyError(error, 'Could not load saved jobs.'); }
    });

    bot.command('pause', async (ctx) => {
      store.setSetting('digest_paused', 'true');
      run.scheduler?.pause();
      await ctx.reply('Scheduled digests paused. /digest still works; /resume re-enables the schedule.');
    });

    bot.command('resume', async (ctx) => {
      if (!config.digest.enabled) {
        await ctx.reply('Scheduled digests are disabled by DIGEST_ENABLED=false in telegram/.env. Change it and restart the bot; /digest still runs manually.');
        return;
      }
      store.clearSetting('digest_paused');
      run.scheduler?.resume();
      const next = run.scheduler?.nextRun();
      await ctx.reply(`Scheduled digests resumed. Next run: ${next ? formatDateTime(next, config.telegram.timezone) : 'not scheduled'}.`);
    });

    bot.callbackQuery(/^digest:run:[a-f0-9]{16}$/, async (ctx) => {
      const token = ctx.callbackQuery.data.split(':')[2];
      if (!store.consumeToken(token, 'digest')) {
        await answer(ctx, 'This confirmation was used or cancelled. Use /digest to confirm a new search.', true);
        return;
      }
      await answer(ctx, 'Searching…');
      await edit(ctx.callbackQuery.message.message_id, 'Searching Comeet now. This may take a few minutes…').catch(() => {});
      const report = await digest.run('manual');
      if (report.skipped) {
        await edit(ctx.callbackQuery.message.message_id, report.reason || 'A digest is already running.');
      } else if (report.status === 'failed') {
        await edit(ctx.callbackQuery.message.message_id, 'Search failed. No automatic retry was attempted.');
      } else if (report.status === 'partial') {
        await edit(ctx.callbackQuery.message.message_id, `Delivery stopped early after ${report.delivered} delivered job(s). Undelivered jobs stay queued for the next run.`);
      } else {
        await edit(ctx.callbackQuery.message.message_id, `Search finished: ${report.newJobs} new job(s), ${report.delivered} delivered.`);
      }
    });

    bot.callbackQuery(/^digest:cancel:[a-f0-9]{16}$/, async (ctx) => {
      const token = ctx.callbackQuery.data.split(':')[2];
      if (!store.consumeToken(token, 'digest')) {
        await answer(ctx, 'This confirmation was already used or cancelled.', true);
        return;
      }
      await answer(ctx, 'Cancelled.');
      await edit(ctx.callbackQuery.message.message_id, 'Manual search cancelled. No Serper credits were spent.');
    });

    bot.callbackQuery(/^digest:/, async (ctx) => {
      await answer(ctx, 'This search confirmation is invalid. Use /digest.', true);
    });

    bot.callbackQuery(/^jobs:\d+$/, async (ctx) => {
      await answer(ctx);
      const page = Number(ctx.callbackQuery.data.split(':')[1]);
      try { await showSavedJobs(page); } catch (error) { await replyError(error, 'Could not load saved jobs.'); }
    });

    bot.callbackQuery(/^job:[a-f0-9]{16}$/, async (ctx) => {
      await answer(ctx);
      const token = ctx.callbackQuery.data.split(':')[1];
      const record = store.resolveToken(token);
      if (!record || record.kind !== 'job') {
        await ctx.reply('This job button is no longer valid. Use /jobs.');
        return;
      }
      try { await showJob(record.ref); } catch (error) { await replyError(error, 'Could not load this job.'); }
    });
  }

  return { digest, watch, showSavedJobs, showJob, register };
}
