import { InlineKeyboard } from 'grammy';
import { formatDateTime, inlineText } from '../format.js';
import { pathExists } from '../resume.js';
import { applicationLine, duration, extractUrl, parseVacancy, withTimeout } from './views.js';

/** The general commands, and routing of typed messages to whichever flow is waiting. */
export function registerCommands({ bot, config, store, jobHub, agent, apply, chat, flow, run, jobs, drafting, applying, setup }) {
  const { replyError } = chat;
  const { readProfileSafe } = setup;

  bot.command('start', async (ctx) => {
    await ctx.reply([
      'CV Studio Telegram is running.',
      `Digest: ${config.digest.times.join(', ')} (${config.telegram.timezone}).`,
      'Use /setup once, then /digest or wait for the schedule. /help lists every command.',
    ].join('\n'));
  });

  bot.command('help', async (ctx) => {
    await ctx.reply([
      'CV Studio commands',
      '/start — status and welcome',
      '/new — draft a resume from pasted requirements',
      '/setup — create or update the application profile',
      '/profile — show the saved application profile',
      '/digest — confirmed manual search (may spend Serper credits)',
      '/jobs — browse saved jobs without credits',
      '/status — draft, application, schedule, and backend health',
      '/stop — interrupt the active agent turn',
      '/cancel — close the application browser or abandon setup',
      '/pause, /resume — enable or disable scheduled digests',
      '/help — this list',
      '',
      'Only direct Comeet postings are auto-applied. Required custom questions, consent, demographics, or unsupported widgets fall back to manual. CAPTCHAs are never automated.',
    ].join('\n'));
  });

  bot.command('cancel', async (ctx) => {
    const submitting = store.applications().filter((row) => row.state === 'applying');
    if (submitting.length) {
      await ctx.reply('An application submission is in progress. Cancelling now could leave its outcome uncertain. Wait for the result, then use /status; do not resubmit.');
      return;
    }
    const hadWizard = !!flow.wizard;
    const hadNewVacancy = flow.awaitingNewVacancy;
    const hadRun = !!run.active;
    flow.wizard = null;
    flow.pendingRevision = null;
    flow.awaitingVacancy = null;
    flow.awaitingNewVacancy = false;
    applying.pendingApprovals.clear();
    const affected = new Set();
    if (run.active) {
      run.active.controller.abort();
      const app = store.application(run.active.applicationId);
      if (app && app.state === 'drafting') {
        store.updateApplication(app.id, { state: 'cancelled', message: 'Draft cancelled.' });
        affected.add(app.id);
      }
    }
    for (const app of store.applications()) {
      if (app.state === 'awaiting_reply') {
        store.updateApplication(app.id, { state: 'cancelled', message: 'Draft cancelled.' });
        affected.add(app.id);
      }
      if (['approved', 'awaiting_profile', 'revision_requested'].includes(app.state)) {
        store.updateApplication(app.id, { state: 'pdf_ready', message: 'Approval cancelled before submission.' });
        affected.add(app.id);
      }
    }
    await apply.close().catch(() => {});
    if (affected.size) {
      await ctx.reply(`Cancelled: ${[...affected].map((id) => `#${id}`).join(', ')}. The application browser was closed.`);
    } else if (hadWizard) {
      await ctx.reply('Profile setup cancelled.');
    } else if (hadNewVacancy) {
      await ctx.reply('New draft cancelled.');
    } else if (hadRun) {
      await ctx.reply('Stopped the active agent turn. The application browser, if open, was closed.');
    } else {
      await ctx.reply('Nothing to cancel. The application browser, if open, was closed.');
    }
  });

  bot.command('status', async (ctx) => {
    const lines = [];
    const lastRun = store.lastDigestRun();
    const paused = store.getSetting('digest_paused') === 'true';
    const next = run.scheduler?.nextRun();
    const digestState = !config.digest.enabled ? 'disabled by configuration' : paused ? 'paused' : 'enabled';
    lines.push(`Digest: ${digestState} · next ${next ? formatDateTime(next, config.telegram.timezone) : 'unknown'} (${config.telegram.timezone})`);
    if (lastRun) {
      let summary = {};
      try { summary = lastRun.summary_json ? JSON.parse(lastRun.summary_json) : {}; } catch {}
      lines.push(`Last search: ${lastRun.status} · ${formatDateTime(lastRun.started_at, config.telegram.timezone)} · new ${lastRun.new_jobs} · delivered ${lastRun.delivered} · search ${summary.status || 'unknown'}`);
      if (lastRun.error) lines.push(`Last search note: ${inlineText(lastRun.error, 300)}`);
    } else {
      lines.push('Last search: none');
    }
    if (run.active) lines.push(`Agent: running (${duration(Date.now() - run.active.startedAt)}${run.active.turnId ? `, turn #${run.active.turnId}` : ''})`);
    else lines.push('Agent: idle');
    const unfinished = store.unfinishedApplications();
    if (unfinished.length) {
      lines.push('', ...unfinished.slice(0, 3).map((app) => applicationLine(app)));
    } else {
      lines.push('', 'Applications: none unfinished.');
    }
    if (applying.pendingApprovals.size) lines.push(`Pending after /setup: ${applying.pendingApprovals.size}`);
    const profile = await readProfileSafe();
    lines.push(profile ? 'Application profile: saved.' : 'Application profile: missing or invalid. Run /setup.');

    const [hubResult, opencodeResult] = await Promise.allSettled([
      withTimeout(jobHub.status({ signal: AbortSignal.timeout(8000) }), 9000, 'timed out'),
      withTimeout(agent.health(), 9000, 'timed out'),
    ]);
    if (hubResult.status === 'fulfilled' && !hubResult.value?.error) {
      const hub = hubResult.value;
      lines.push(`Job Hub: ${hub.has_api_key ? 'API key configured' : 'API key missing'} · ${hub.storage || 'unknown storage'}`);
    } else {
      const error = hubResult.status === 'rejected' ? hubResult.reason : hubResult.value;
      lines.push(`Job Hub: unavailable (${error?.message || error?.error || 'unknown error'})`);
    }
    if (opencodeResult.status === 'fulfilled' && !opencodeResult.value?.error) {
      const opencode = opencodeResult.value;
      lines.push(`OpenCode: v${opencode.version || 'unknown'} · pid ${opencode.pid || 'unknown'}`);
    } else {
      const error = opencodeResult.status === 'rejected' ? opencodeResult.reason : opencodeResult.value;
      lines.push(`OpenCode: unavailable (${error?.message || error?.error || 'unknown error'})`);
    }
    lines.push(`PDF exporter: ${await pathExists(`${config.cvPreviewDir}/bin/cv-to-pdf.js`) ? 'available' : 'missing'}`);
    const keyboard = new InlineKeyboard();
    for (const app of unfinished.filter((row) => row.state === 'pdf_ready')) {
      keyboard.text(`Review PDF #${app.id}`, `pdf:${app.id}`).row();
    }
    await ctx.reply(lines.join('\n'), { reply_markup: keyboard });
  });

  bot.on('message:text', async (ctx) => {
    if (await setup.continueIfWizard(ctx)) return;
    const text = ctx.message.text;
    if (flow.awaitingNewVacancy) {
      flow.awaitingNewVacancy = false;
      if (text.startsWith('/')) {
        await ctx.reply('New draft cancelled (got a command). Use /new to start again.');
        return;
      }
      const { company, role } = parseVacancy(text);
      const postingUrl = extractUrl(text);
      try {
        await drafting.startDirectDraft({ description: text, company, role, postingUrl });
      } catch (error) {
        await replyError(error, 'Could not start the draft.');
      }
      return;
    }
    if (text.startsWith('/')) {
      await ctx.reply('Unknown command. Use /help.');
      return;
    }
    if (flow.awaitingVacancy) {
      const pending = flow.awaitingVacancy;
      flow.awaitingVacancy = null;
      flow.setVacancy(pending.identity, text.slice(0, 60_000));
      try { await jobs.showJob(pending.identity, pending.page); } catch (error) { await replyError(error, 'Could not open the job.'); }
      return;
    }
    if (flow.pendingRevision) {
      const pending = flow.pendingRevision;
      flow.pendingRevision = null;
      const app = store.application(pending.appId);
      if (!app || app.state !== 'revision_requested') {
        await ctx.reply('That revision request expired. Review the current PDF or use /jobs.');
        return;
      }
      try { await drafting.startRevision(app, text); } catch (error) { await replyError(error, 'Could not start the revision.'); }
      return;
    }
    if (await drafting.continueChat(ctx, text)) return;
    if (run.active || run.starting) {
      await ctx.reply('An agent turn is running or starting. Wait, use /stop to interrupt, or reply after it finishes.');
      return;
    }
    await ctx.reply('Nothing is waiting for chat input. Use /help, /jobs, or /digest.');
  });
}
