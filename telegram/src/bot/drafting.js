import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { InlineKeyboard } from 'grammy';
import { buildContinuationPrompt, buildDraftPrompt, buildRevisionPrompt } from '../agent.js';
import { htmlToText, inlineText } from '../format.js';
import { applicationSlug, nextVersion, pathExists, versionPaths } from '../resume.js';
import { applicationLine, terminalApplicationStates } from './views.js';

/** Starting drafts and revisions, and the buttons under a finished PDF. */
export function createDrafting({ bot, config, store, jobHub, agent, chat, flow, run, turns }) {
  const { sendText, sendLong, answer, removeKeyboard, replyError } = chat;
  const { launchTurn, sendApprovalDocument } = turns;

  async function startDraft(identity) {
    if (run.active || run.starting) {
      await sendText('A draft is already running. Wait, or use /stop.');
      return;
    }
    run.starting = true;
    try {
      const job = await jobHub.detail(identity);
      const pasted = flow.vacancy(identity);
      const description = htmlToText(job.description) || htmlToText(pasted);
      if (!description) {
        flow.awaitingVacancy = { identity, page: 1 };
        await sendText('Paste the vacancy description first; it will be used only for this draft.');
        return;
      }
      let app = store.applicationForJob(identity);
      if (app && terminalApplicationStates.has(app.state)) {
        await sendText(`This job already has an application record.\n${applicationLine(app)}`);
        return;
      }
      if (app && ['applying', 'approved', 'awaiting_profile'].includes(app.state)) {
        await sendText(`This application is already approved or in progress.\n${applicationLine(app)}`);
        return;
      }
      if (app && app.state === 'revision_requested') {
        await sendText('A change request is open for this application. Send the changes, or use /cancel and approve the current PDF again.');
        return;
      }
      let version;
      if (!app) {
        const slug = applicationSlug({
          company: job.company,
          role: job.title,
          jobIdentity: identity,
          existing: store.applicationSlugs(),
        });
        version = await nextVersion(config.agentDir, slug);
        app = store.createApplication({
          jobIdentity: identity,
          slug,
          version,
          title: inlineText(job.title, 200),
          company: inlineText(job.company, 200),
          jobUrl: job.job_url,
          applyUrl: job.apply_url || null,
          state: 'drafting',
        });
      } else {
        version = Math.max(await nextVersion(config.agentDir, app.slug), Number(app.version) + 1);
        app = store.updateApplication(app.id, {
          version,
          title: inlineText(job.title, 200),
          company: inlineText(job.company, 200),
          job_url: job.job_url,
          apply_url: job.apply_url || null,
          state: 'drafting',
          pdf_path: null,
          pdf_hash: null,
          approved_at: null,
          message: null,
        });
      }

      let sessionId = app.session_id;
      if (!sessionId) {
        try {
          const session = await agent.createSession(`CV Studio: ${inlineText(app.company, 80)} — ${inlineText(app.title, 80)} (v${version})`);
          sessionId = session.id;
        } catch (error) {
          store.updateApplication(app.id, { state: 'drafting_failed', message: 'Could not create an OpenCode session.' });
          await replyError(error, 'Could not create an OpenCode session.');
          return;
        }
      }
      app = store.updateApplication(app.id, { session_id: sessionId, version, state: 'drafting' });

      const targetDirectory = `resumes/${app.slug}/v${version}`;
      const prompt = buildDraftPrompt({
        company: job.company,
        role: job.title,
        postingUrl: job.job_url,
        description,
        requirements: htmlToText(job.requirements),
        targetDirectory,
      });
      const request = {
        vacancy: {
          company: job.company, role: job.title, posting_url: job.job_url, job_identity: identity,
          text: [description, htmlToText(job.requirements)].filter(Boolean).join('\n\n'),
        },
        targetDirectory,
      };
      if (!launchTurn({ app, kind: 'draft', prompt, request })) {
        store.updateApplication(app.id, { state: 'drafting_failed', message: 'Could not start the agent turn.' });
        await sendText('A draft is already running. Wait, or use /stop.');
        return;
      }
      await sendText(`Drafting v${version} for ${inlineText(app.company, 80)} — ${inlineText(app.title, 80)}.\nTarget: ${targetDirectory}`);
    } finally {
      run.starting = false;
    }
  }

  async function startDirectDraft({ description, company, role, postingUrl }) {
    if (run.active || run.starting) {
      await sendText('A draft is already running. Wait, or use /stop.');
      return;
    }
    run.starting = true;
    try {
      const identity = randomBytes(32).toString('hex');
      const slug = applicationSlug({
        company,
        role,
        jobIdentity: identity,
        existing: store.applicationSlugs(),
      });
      const version = await nextVersion(config.agentDir, slug);
      flow.keepVacancy(identity, description);
      let app = store.createApplication({
        jobIdentity: identity,
        slug,
        version,
        title: inlineText(role || 'resume', 200),
        company: inlineText(company || 'unknown', 200),
        jobUrl: postingUrl || '',
        state: 'drafting',
      });
      let sessionId;
      try {
        const session = await agent.createSession(`CV Studio: ${inlineText(company || 'unknown', 80)} — ${inlineText(role || 'resume', 80)} (v${version})`);
        sessionId = session.id;
      } catch (error) {
        store.updateApplication(app.id, { state: 'drafting_failed', message: 'Could not create an OpenCode session.' });
        await replyError(error, 'Could not create an OpenCode session.');
        return;
      }
      app = store.updateApplication(app.id, { session_id: sessionId });
      const targetDirectory = `resumes/${slug}/v${version}`;
      const prompt = buildDraftPrompt({
        company: company || '',
        role: role || '',
        postingUrl: postingUrl || '',
        description,
        requirements: '',
        targetDirectory,
      });
      const request = {
        vacancy: { company: company || 'unknown company', role: role || 'unspecified role', posting_url: postingUrl || undefined, job_identity: identity, text: description },
        targetDirectory,
      };
      if (!launchTurn({ app, kind: 'draft', prompt, request })) {
        store.updateApplication(app.id, { state: 'drafting_failed', message: 'Could not start the agent turn.' });
        await sendText('A draft is already running. Wait, or use /stop.');
        return;
      }
      await sendText(`Drafting v${version} for ${inlineText(company || 'unknown', 80)} — ${inlineText(role || 'resume', 80)}.\nTarget: ${targetDirectory}`);
    } finally {
      run.starting = false;
    }
  }

  async function startRevision(app, changes) {
    if (run.active || run.starting) {
      await sendText('A draft is already running. Wait, or use /stop.');
      return;
    }
    run.starting = true;
    try {
      const version = Math.max(await nextVersion(config.agentDir, app.slug), Number(app.version) + 1);
      // A failed draft leaves no files behind, so revise the newest version that actually exists.
      let previousVersion = Number(app.version);
      while (previousVersion > 0) {
        const paths = versionPaths(config.agentDir, app.slug, previousVersion);
        if (await pathExists(paths.resume) && await pathExists(paths.gaps)) break;
        previousVersion -= 1;
      }
      const previousDirectory = `resumes/${app.slug}/v${previousVersion || app.version}`;
      const updated = store.updateApplication(app.id, {
        version,
        state: 'drafting',
        pdf_path: null,
        pdf_hash: null,
        approved_at: null,
        message: null,
      });
      let sessionId = updated.session_id;
      if (!sessionId) {
        try {
          const session = await agent.createSession(`CV Studio: ${inlineText(updated.company, 80)} — ${inlineText(updated.title, 80)} (v${version})`);
          sessionId = session.id;
          store.updateApplication(updated.id, { session_id: sessionId });
        } catch (error) {
          store.updateApplication(updated.id, {
            state: 'drafting_failed',
            message: 'Could not create an OpenCode session for the revision.',
          });
          await replyError(error, 'Could not create an OpenCode session for the revision.');
          return;
        }
      }
      let description = '';
      let requirements = '';
      try {
        const job = await jobHub.detail(updated.job_identity);
        description = htmlToText(job.description);
        requirements = htmlToText(job.requirements);
      } catch {}
      if (!description) description = htmlToText(flow.vacancy(updated.job_identity));
      const targetDirectory = `resumes/${updated.slug}/v${version}`;
      const prompt = buildRevisionPrompt({
        company: updated.company,
        role: updated.title,
        postingUrl: updated.job_url,
        previousDirectory,
        targetDirectory,
        changes,
        description,
        requirements,
      });
      const request = {
        vacancy: {
          company: updated.company, role: updated.title, posting_url: updated.job_url || undefined, job_identity: updated.job_identity,
          text: [description, requirements].filter(Boolean).join('\n\n'),
        },
        targetDirectory,
        previousDirectory: previousVersion ? previousDirectory : null,
        changes,
      };
      if (!launchTurn({ app: { ...updated, session_id: sessionId }, kind: 'revision', prompt, request })) {
        store.updateApplication(updated.id, { state: 'drafting_failed', message: 'Could not start the revision turn.' });
        await sendText('A draft is already running. Wait, or use /stop.');
        return;
      }
      await sendText(`Revising as v${version}. Target: ${targetDirectory}`);
    } finally {
      run.starting = false;
    }
  }

  function activeChatApplication() {
    return store.applications().find((app) => ['awaiting_reply', 'drafting_failed'].includes(app.state) && app.session_id) || null;
  }

  /** A message while a draft waits for the user: answer the agent, or retry a failed draft. */
  async function continueChat(ctx, text) {
    const app = activeChatApplication();
    if (app && !run.active && !run.starting) {
      if (app.state === 'drafting_failed') {
        try { await startRevision(app, text); } catch (error) { await replyError(error, 'Could not restart the draft in a new version.'); }
        return true;
      }
      const current = store.updateApplication(app.id, { state: 'drafting', message: null });
      const prompt = buildContinuationPrompt({ targetDirectory: `resumes/${app.slug}/v${app.version}`, reply: text });
      if (!launchTurn({ app: current, kind: 'chat', prompt })) {
        await ctx.reply('A draft is already running. Wait, or use /stop.');
      }
      return true;
    }
    return false;
  }

  function register() {
    bot.command('new', async (ctx) => {
      if (run.active || run.starting) {
        await ctx.reply('A draft is already running. Wait, or use /stop.');
        return;
      }
      flow.awaitingNewVacancy = true;
      await ctx.reply('Paste the job requirements. Add "Company: X" and "Role: Y" lines if the posting does not make them clear. /cancel to stop.');
    });

    bot.command('stop', async (ctx) => {
      if (!run.active) {
        await ctx.reply(run.starting ? 'A draft is starting; wait for it to begin before stopping.' : 'No agent turn is running.');
        return;
      }
      run.active.controller.abort();
      await ctx.reply('Stopping the active turn. Partial files are kept; the next attempt uses a new version.');
    });

    bot.callbackQuery(/^draft:[a-f0-9]{16}$/, async (ctx) => {
      await answer(ctx, 'Starting the draft…');
      const token = ctx.callbackQuery.data.split(':')[1];
      const record = store.resolveToken(token);
      if (!record || record.kind !== 'job') {
        await ctx.reply('This job button is no longer valid. Use /jobs.');
        return;
      }
      try { await startDraft(record.ref); } catch (error) { await replyError(error, 'Could not start the draft.'); }
    });

    bot.callbackQuery(/^rc:\d+:\d+$/, async (ctx) => {
      const [, id, version] = ctx.callbackQuery.data.split(':');
      const app = store.application(Number(id));
      if (!app || Number(app.version) !== Number(version) || app.state !== 'pdf_ready') {
        await answer(ctx, 'This approval is no longer current. Review the latest PDF.', true);
        return;
      }
      store.updateApplication(app.id, { state: 'revision_requested', message: 'Waiting for your change request.' });
      flow.pendingRevision = { appId: app.id, version: app.version };
      await answer(ctx, 'Send the changes.');
      await removeKeyboard(ctx);
      await sendText(`Send the changes for v${app.version}. Your next message becomes the revision request. /cancel keeps the current PDF.`);
    });

    bot.callbackQuery(/^gaps:\d+:\d+$/, async (ctx) => {
      const [, id, version] = ctx.callbackQuery.data.split(':');
      const app = store.application(Number(id));
      if (!app || Number(app.version) !== Number(version)) {
        await answer(ctx, 'This version is no longer current.', true);
        return;
      }
      await answer(ctx);
      if (!app.gaps_path || !(await pathExists(app.gaps_path))) {
        await sendText('The gaps report is missing for this version.');
        return;
      }
      const text = await readFile(app.gaps_path, 'utf8');
      await sendLong(`Gaps for v${app.version} — for you only; never sent to the employer.\n\n${text}`);
    });

    bot.callbackQuery(/^pdf:\d+$/, async (ctx) => {
      const id = Number(ctx.callbackQuery.data.split(':')[1]);
      const app = store.application(id);
      if (!app || app.state !== 'pdf_ready') {
        await answer(ctx, 'This PDF is no longer waiting for delivery.', true);
        return;
      }
      await answer(ctx, 'Sending the PDF…');
      try {
        await sendApprovalDocument(app);
        store.updateApplication(app.id, { message: null });
      } catch (error) {
        await sendText(`Could not send the PDF: ${error.message}`, {
          reply_markup: new InlineKeyboard().text('Retry PDF', `pdf:${app.id}`),
        }).catch(() => {});
      }
    });
  }

  return { startDraft, startDirectDraft, startRevision, continueChat, register };
}
