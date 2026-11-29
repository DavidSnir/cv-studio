import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { Bot, InlineKeyboard, InputFile } from 'grammy';
import { buildContinuationPrompt, buildDraftPrompt, buildRevisionPrompt } from './agent.js';
import { createDigestService, jobCard, noNewJobsMessage } from './digest.js';
import { formatDateTime, htmlToText, inlineText, splitText } from './format.js';
import { loadProfile, profileComplete, profileSummary, ProfileWizard, saveProfile } from './profile.js';
import { applicationSlug, exportPdf, hashFile, nextVersion, pathExists, verifyArtifacts, versionPaths } from './resume.js';
import { verifyApproval } from './apply.js';

const terminalApplicationStates = new Set(['submitted', 'manual', 'needs_check']);

function withTimeout(promise, milliseconds, message = 'timed out') {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ error: message }), milliseconds);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function duration(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return `${minutes}m ${rest}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function stateLabel(state) {
  return ({
    drafting: 'drafting',
    drafting_failed: 'draft failed',
    awaiting_reply: 'waiting for your reply',
    pdf_ready: 'PDF ready for approval',
    approved: 'approved',
    applying: 'applying',
    awaiting_profile: 'waiting for /setup',
    needs_check: 'needs verification',
    submitted: 'submitted',
    manual: 'manual application needed',
    revision_requested: 'waiting for change request',
    cancelled: 'cancelled',
  })[state] || state;
}

function safeUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function createBot({
  config, store, jobHub, agent, apply,
  profileLoader = loadProfile, profileSaver = saveProfile, pdfExporter = exportPdf, logger = console,
}) {
  const bot = new Bot(config.telegram.token);
  const chatId = config.telegram.userId;
  let scheduler = null;
  let wizard = null;
  let pendingRevision = null;
  let awaitingVacancy = null;
  let awaitingNewVacancy = false;
  let activeRun = null;
  let startingRun = false;
  const pendingApprovals = new Map();
  const pastedVacancies = new Map();

  function parseVacancy(text) {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let company = '';
    let role = '';
    for (const line of lines.slice(0, 20)) {
      if (!company) {
        const m = /^(?:company|employer|organization)[:\s]+(.+)/i.exec(line);
        if (m) { company = m[1].trim().slice(0, 200); continue; }
      }
      if (!role) {
        const m = /^(?:role|position|job title|title)[:\s]+(.+)/i.exec(line);
        if (m) { role = m[1].trim().slice(0, 200); continue; }
      }
      if (company && role) break;
    }
    if (!company || !role) {
      for (const line of lines.slice(0, 3)) {
        const m = /^(.+?)\s+(?:at|@)\s+(.+)$/i.exec(line);
        if (m) {
          if (!role) role = m[1].trim().slice(0, 200);
          if (!company) company = m[2].trim().slice(0, 200);
          break;
        }
      }
    }
    return { company, role };
  }

  function extractUrl(text) {
    const m = /https?:\/\/[^\s<>"']+/.exec(text);
    return m ? m[0] : null;
  }

  const sendText = async (text, options = {}) => bot.api.sendMessage(chatId, text, options);
  const sendLong = async (text, options = {}) => {
    const chunks = splitText(text);
    const ids = [];
    for (const [index, chunk] of chunks.entries()) {
      const extra = index === chunks.length - 1 ? options : { ...options, reply_markup: undefined };
      ids.push(await sendText(chunk, extra));
    }
    return ids;
  };
  const answer = async (ctx, text, showAlert = false) => {
    try { await ctx.answerCallbackQuery({ text, show_alert: showAlert }); } catch {}
  };
  const edit = async (messageId, text, options = {}) => {
    try { await bot.api.editMessageText(chatId, messageId, text, options); } catch {}
  };
  const removeKeyboard = async (ctx) => {
    try { await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } }); } catch {}
  };
  const replyError = async (error, prefix = '') => {
    const message = error?.status ? error.message : 'That operation failed. Check /status and try again.';
    await sendText(`${prefix}${prefix ? '\n' : ''}${message}`).catch(() => {});
    if (!error?.status) logger.error?.('Telegram bot operation failed.', error);
  };

  async function readProfileSafe() {
    try {
      return await profileLoader(config.profilePath);
    } catch (error) {
      logger.warn?.('Application profile is invalid.', error.message);
      return null;
    }
  }

  function applicationJobUrl(app) {
    return safeUrl(app?.job_url) || safeUrl(app?.apply_url);
  }

  function applicationKeyboard(app, { check = false } = {}) {
    const keyboard = new InlineKeyboard();
    if (check) keyboard.text('Check status', `check:${app.id}`).row();
    const url = applicationJobUrl(app);
    if (url) keyboard.url('Open posting', url);
    return keyboard;
  }

  function approvalKeyboard(app) {
    const version = Number(app.version);
    const prefix = String(app.pdf_hash || '').slice(0, 8);
    const keyboard = new InlineKeyboard()
      .text('Approve & apply', `ap:${app.id}:${version}:${prefix}`).row()
      .text('Request changes', `rc:${app.id}:${version}`).row()
      .text('View gaps', `gaps:${app.id}:${version}`);
    const url = applicationJobUrl(app);
    if (url) keyboard.row().url('Open posting', url);
    return keyboard;
  }

  function applicationLine(app, { message = true } = {}) {
    if (!app) return 'No application records.';
    return `#${app.id} ${app.company || 'unknown company'} — ${app.title || 'role'}\nVersion v${app.version} · ${stateLabel(app.state)}${message && app.message ? `\n${app.message}` : ''}`;
  }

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
    const pasted = pastedVacancies.get(identity);
    const description = htmlToText(job.description) || htmlToText(pasted);
    const requirements = htmlToText(job.requirements);
    const token = store.tokenFor('job', identity);
    if (!description) {
      awaitingVacancy = { identity, page };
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

  async function runTurn({ app, kind, prompt, request }) {
    const placeholder = activeRun;
    if (!placeholder || placeholder.applicationId !== app.id) throw new Error('No active turn placeholder.');
    const startedAt = new Date().toISOString();
    const turn = store.startTurn({ applicationId: app.id, sessionId: app.session_id, kind, startedAt });
    placeholder.turnId = turn.id;
    const statusMessage = await sendText('Thinking…\nElapsed: 0s').catch(() => null);
    const typing = setInterval(() => {
      bot.api.sendChatAction(chatId, 'typing').catch(() => {});
    }, 4500);
    typing.unref?.();
    void bot.api.sendChatAction(chatId, 'typing').catch(() => {});

    let result;
    try {
      result = await agent.runTurn({
        sessionID: app.session_id,
        text: prompt,
        request,
        signal: placeholder.controller.signal,
        onStatus: ({ label, elapsedMs }) => {
          if (statusMessage) void edit(statusMessage.message_id, `${label}…\nElapsed: ${duration(elapsedMs)}`);
        },
      });
    } catch (error) {
      result = { state: 'failed', startedAt: Date.now(), error: error.message || 'The agent turn could not start.' };
    } finally {
      clearInterval(typing);
    }
    const elapsed = Date.now() - (Number(result.startedAt) || Date.now());
    const finishedLabel = result.state === 'completed' ? 'Finished'
      : result.state === 'timed_out' ? 'Timed out'
        : result.state === 'interrupted' ? 'Stopped' : 'Failed';
    if (statusMessage) await edit(statusMessage.message_id, `${finishedLabel} in ${duration(elapsed)}.`);

    const alreadySent = result.messageId && store.recentTurns(app.id).some((previous) => previous.last_message_id === result.messageId);
    store.finishTurn(turn.id, {
      state: result.state === 'completed' ? 'completed' : result.state,
      lastMessageId: result.messageId || null,
      note: result.error || null,
    });

    if (result.text && !alreadySent) await sendLong(result.text).catch((error) => logger.warn?.('Could not relay the agent message.', error));

    const current = store.application(app.id);
    if (!current || current.state === 'cancelled') return;

    if (result.state !== 'completed') {
      const message = result.state === 'timed_out'
        ? `The agent exceeded ${Math.round(config.opencode.timeoutMs / 60_000)} minutes and was interrupted. Nothing was retried automatically.`
        : result.state === 'interrupted'
          ? 'The agent turn was stopped. Partial files were kept; the next attempt uses a new version.'
          : (result.error || 'The agent turn failed. Nothing was retried automatically.');
      if (!terminalApplicationStates.has(current.state) && current.state !== 'applying') {
        store.updateApplication(current.id, { state: 'drafting_failed', message });
      }
      await sendText(message).catch(() => {});
      return;
    }

    if (current.state !== 'drafting') return;
    const paths = versionPaths(config.agentDir, current.slug, current.version);
    const verified = await verifyArtifacts({ resume: paths.resume, gaps: paths.gaps, startedAt: kind === 'chat' ? null : Number(result.startedAt) || Date.now() });
    if (!verified.ok) {
      if (result.text) {
        store.updateApplication(current.id, { state: 'awaiting_reply', message: 'The agent has not completed both files. Reply here to continue the same session.' });
        await sendText('Reply here to continue this draft in the same session. No PDF is ready yet.').catch(() => {});
        return;
      }
      const message = `The agent finished but these files are missing or unchanged: ${verified.missing.join(', ')}. Partial files were kept; use Draft a Resume for a new version.`;
      store.updateApplication(current.id, { state: 'drafting_failed', message });
      await sendText(message).catch(() => {});
      return;
    }

    if (statusMessage) await edit(statusMessage.message_id, 'Exporting the PDF…');
    let pdf;
    try {
      pdf = await pdfExporter({
        input: paths.resume,
        output: paths.pdf,
        cvPreviewDir: config.cvPreviewDir,
      });
    } catch (error) {
      const message = `The resume files exist but the PDF export failed: ${error.message}\nUse Draft a Resume for a new version.`;
      store.updateApplication(current.id, { state: 'drafting_failed', message });
      await sendText(message).catch(() => {});
      return;
    }
    const latest = store.application(current.id);
    if (placeholder.controller.signal.aborted) {
      if (latest?.state === 'drafting') store.updateApplication(current.id, { state: 'drafting_failed', message: 'Stopped during PDF export. Files were kept; the next attempt uses a new version.' });
      return;
    }
    if (latest?.state !== 'drafting' || latest.version !== current.version) return;
    const updated = store.updateApplication(current.id, {
      state: 'pdf_ready',
      resume_path: paths.resume,
      gaps_path: paths.gaps,
      pdf_path: pdf.path,
      pdf_hash: pdf.hash,
      approved_at: null,
      message: null,
    });
    if (statusMessage) await edit(statusMessage.message_id, `PDF exported in ${duration(elapsed)}.`);
    try {
      await sendApprovalDocument(updated);
    } catch (error) {
      const message = `The PDF was exported to ${pdf.path} but Telegram delivery failed: ${error.message}`;
      store.updateApplication(updated.id, { state: 'pdf_ready', message });
      await sendText(`${message}\nUse Retry PDF when Telegram is available.`, {
        reply_markup: new InlineKeyboard().text('Retry PDF', `pdf:${updated.id}`),
      }).catch(() => {});
    }
  }

  async function sendApprovalDocument(app) {
    if (!app.pdf_path || !(await pathExists(app.pdf_path))) throw new Error('The approved PDF is missing.');
    const keyboard = approvalKeyboard(app);
    const caption = [
      `Version v${app.version} — ${inlineText(app.company, 80)} ${inlineText(app.title, 80)}`,
      'Approve & apply authorizes this PDF and the application submission.',
      'If a required custom question or consent cannot be answered safely, the bot stops and gives you the posting link.',
    ].join('\n');
    await bot.api.sendDocument(chatId, new InputFile(createReadStream(app.pdf_path), basename(app.pdf_path)), {
      caption,
      reply_markup: keyboard,
    });
  }

  function launchTurn({ app, kind, prompt, request }) {
    if (activeRun) return false;
    const controller = new AbortController();
    const placeholder = { turnId: null, applicationId: app.id, controller, startedAt: Date.now() };
    activeRun = placeholder;
    placeholder.promise = runTurn({ app, kind, prompt, request }).catch(async (error) => {
      logger.error?.('Agent turn failed unexpectedly.', error);
      const current = store.application(app.id);
      if (current && current.state === 'drafting') {
        store.updateApplication(current.id, { state: 'drafting_failed', message: 'The agent turn failed unexpectedly. Nothing was retried.' });
      }
      await sendText('The agent turn failed unexpectedly. Nothing was retried automatically.').catch(() => {});
    }).finally(() => {
      if (activeRun === placeholder) activeRun = null;
    });
    return true;
  }

  async function startDraft(identity) {
    if (activeRun || startingRun) {
      await sendText('A draft is already running. Wait, or use /stop.');
      return;
    }
    startingRun = true;
    try {
      const job = await jobHub.detail(identity);
      const pasted = pastedVacancies.get(identity);
      const description = htmlToText(job.description) || htmlToText(pasted);
      if (!description) {
        awaitingVacancy = { identity, page: 1 };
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
      startingRun = false;
    }
  }

  async function startDirectDraft({ description, company, role, postingUrl }) {
    if (activeRun || startingRun) {
      await sendText('A draft is already running. Wait, or use /stop.');
      return;
    }
    startingRun = true;
    try {
      const identity = randomBytes(32).toString('hex');
      const slug = applicationSlug({
        company,
        role,
        jobIdentity: identity,
        existing: store.applicationSlugs(),
      });
      const version = await nextVersion(config.agentDir, slug);
      pastedVacancies.set(identity, description);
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
      startingRun = false;
    }
  }

  async function startRevision(app, changes) {
    if (activeRun || startingRun) {
      await sendText('A draft is already running. Wait, or use /stop.');
      return;
    }
    startingRun = true;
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
      if (!description) description = htmlToText(pastedVacancies.get(updated.job_identity));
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
      startingRun = false;
    }
  }

  async function runApplication(app, { pdfPath, version, progressId = null }) {
    const current = store.application(app.id);
    if (!current) return;
    if (!['applying', 'approved'].includes(current.state)) return;
    if (Number(current.version) !== Number(version)) {
      await sendText('The application version changed. Review and approve the current PDF again.');
      return;
    }
    let hash;
    try {
      hash = await hashFile(pdfPath);
    } catch {
      store.updateApplication(current.id, { state: 'manual', message: 'The approved PDF is missing.' });
      await sendText('The approved PDF is missing. Approve a fresh export.');
      return;
    }
    if (current.pdf_hash !== hash) {
      store.updateApplication(current.id, { state: 'pdf_ready', message: 'The PDF changed after approval.' });
      await sendText('The PDF changed after approval. Approve the current file again.');
      return;
    }
    let progress = progressId;
    if (!progress) {
      const message = await sendText('Approved. Opening the Comeet form in a visible browser…').catch(() => null);
      progress = message?.message_id || null;
    }
    const showResult = async (text, keyboard) => {
      if (progress) {
        try {
          await bot.api.editMessageText(chatId, progress, text, { reply_markup: keyboard });
          return;
        } catch {}
      }
      await sendText(text, { reply_markup: keyboard });
    };
    const setProgress = async (text) => { if (progress) await edit(progress, text); };

    store.updateApplication(current.id, { state: 'applying', approved_at: new Date().toISOString(), message: null });
    let job;
    try {
      job = await jobHub.detail(current.job_identity);
    } catch {
      const updated = store.updateApplication(current.id, { state: 'manual', message: 'The job is no longer in the saved database.' });
      await showResult(applicationResultText(updated, { state: 'manual' }), applicationKeyboard(updated));
      return;
    }
    const started = await apply.start({ job });
    if (started.state !== 'started') {
      const state = started.state === 'needs_check' ? 'needs_check' : 'manual';
      const updated = store.updateApplication(current.id, { state, message: started.message || null });
      await showResult(
        applicationResultText(updated, started),
        applicationKeyboard(updated, { check: state === 'needs_check' }),
      );
      return;
    }

    store.updateApplication(current.id, { application_session_id: started.sessionId });

    await setProgress('Form loaded. Filling confidently mapped fields and submitting…');
    const result = await apply.submit({
      app: store.application(current.id),
      sessionId: started.sessionId,
      schema: started.schema,
      pdfPath,
      version,
    });
    const updated = store.updateApplication(current.id, { state: result.state, message: result.message || null });
    await showResult(
      applicationResultText(updated, result),
      applicationKeyboard(updated, { check: result.state === 'needs_check' }),
    );
    if (result.state === 'submitted') await apply.close().catch(() => {});
    if (result.state === 'awaiting_profile') {
      pendingApprovals.set(updated.id, { sessionId: started.sessionId, schema: started.schema, pdfPath, version });
      await sendText('Run /setup to finish the application profile; this application will continue afterwards.');
    }
  }

  function applicationResultText(app, result) {
    const lines = [applicationLine(app, { message: false })];
    const detail = result?.message || app?.message || '';
    if (result?.state === 'submitted') {
      lines.push('', detail || 'Comeet showed its success panel and the application request succeeded.');
    } else if (result?.state === 'needs_check') {
      lines.push('', detail || 'The outcome is uncertain. Check the visible browser or the employer.');
      if (!/do not resubmit/i.test(detail)) lines.push('Do not resubmit. Use Check status after you verify, or check the employer directly.');
    } else if (result?.state === 'manual') {
      lines.push('', detail || 'Complete this application manually from the posting link.');
      if (Array.isArray(result.labels) && result.labels.length) lines.push(`Unresolved required fields: ${result.labels.join('; ')}`);
    } else if (result?.state === 'awaiting_profile') {
      lines.push('', detail || 'Run /setup to finish the application profile.');
    } else if (detail) {
      lines.push('', detail);
    }
    return lines.join('\n').slice(0, 3900);
  }

  async function continuePendingApplications() {
    const entries = [...pendingApprovals.entries()];
    pendingApprovals.clear();
    for (const [appId, pending] of entries) {
      try {
        const app = store.application(appId);
        if (!app || ['submitted', 'manual', 'needs_check', 'cancelled'].includes(app.state)) continue;
        if (pending.sessionId) {
          const approved = store.updateApplication(appId, { state: 'applying', approved_at: new Date().toISOString() });
          const result = await apply.submit({
            app: approved, sessionId: pending.sessionId, schema: pending.schema,
            pdfPath: pending.pdfPath, version: pending.version,
          });
          const updated = store.updateApplication(appId, { state: result.state, message: result.message || null });
          if (result.state === 'submitted') await apply.close().catch(() => {});
          await sendText(applicationResultText(updated, result), {
            reply_markup: applicationKeyboard(updated, { check: result.state === 'needs_check' }),
          });
        } else {
          store.updateApplication(appId, {
            state: 'applying',
            approved_at: new Date().toISOString(),
            message: null,
          });
          await runApplication(store.application(appId), pending);
        }
      } catch (error) {
        logger.error?.('Could not continue a pending application.', error);
        const current = store.application(appId);
        if (current && ['applying', 'approved', 'awaiting_profile'].includes(current.state)) {
          store.updateApplication(appId, {
            state: 'needs_check',
            message: 'Continuing this application failed before a confirmed result. Verify it with the employer; do not resubmit.',
          });
        }
        await sendText('A pending application could not continue. Check /status and verify it with the employer; do not resubmit.').catch(() => {});
      }
    }
  }

  function activeChatApplication() {
    return store.applications().find((app) => ['awaiting_reply', 'drafting_failed'].includes(app.state) && app.session_id) || null;
  }

  async function continueIfWizard(ctx) {
    const text = ctx.message.text;
    if (!wizard) return false;
    if (text.trim().toLowerCase() === '/cancel') {
      wizard = null;
      await ctx.reply('Profile setup cancelled.');
      return true;
    }
    const result = await wizard.handle(text);
    if (!result.done) {
      await ctx.reply(result.prompt);
      return true;
    }
    try {
      await profileSaver(config.profilePath, result.profile);
    } catch (error) {
      wizard = null;
      await ctx.reply(`Could not save the application profile: ${error.message}`);
      return true;
    }
    wizard = null;
    await ctx.reply('Application profile saved. It stays local under telegram/.local and is never sent to the model.');
    if (pendingApprovals.size) {
      void continuePendingApplications().catch((error) => logger.error?.('Could not continue a pending application.', error));
    }
    return true;
  }

  async function promptSetup(ctx) {
    let existing = null;
    try { existing = await profileLoader(config.profilePath); } catch {}
    wizard = new ProfileWizard(existing);
    await ctx.reply([
      'Application profile setup. Answers are stored locally in telegram/.local/application-profile.json and are never sent to the model.',
      'Send - to keep an existing value, /skip to leave an optional field blank, or /cancel to stop.',
      '',
      wizard.prompt(),
    ].join('\n'));
  }

  bot.use(async (ctx, next) => {
    const allowed = ctx.from?.id === config.telegram.userId &&
      ctx.chat?.type === 'private' &&
      ctx.chat?.id === config.telegram.userId;
    if (allowed) return next();
    if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: 'Not authorized.' }).catch(() => {});
  });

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

  bot.command('setup', async (ctx) => promptSetup(ctx));

  bot.command('new', async (ctx) => {
    if (activeRun || startingRun) {
      await ctx.reply('A draft is already running. Wait, or use /stop.');
      return;
    }
    awaitingNewVacancy = true;
    await ctx.reply('Paste the job requirements. Add "Company: X" and "Role: Y" lines if the posting does not make them clear. /cancel to stop.');
  });

  bot.command('cancel', async (ctx) => {
    const applying = store.applications().filter((row) => row.state === 'applying');
    if (applying.length) {
      await ctx.reply('An application submission is in progress. Cancelling now could leave its outcome uncertain. Wait for the result, then use /status; do not resubmit.');
      return;
    }
    const hadWizard = !!wizard;
    const hadNewVacancy = awaitingNewVacancy;
    const hadRun = !!activeRun;
    wizard = null;
    pendingRevision = null;
    awaitingVacancy = null;
    awaitingNewVacancy = false;
    pendingApprovals.clear();
    const affected = new Set();
    if (activeRun) {
      activeRun.controller.abort();
      const app = store.application(activeRun.applicationId);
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

  bot.command('profile', async (ctx) => {
    const profile = await readProfileSafe();
    await ctx.reply(profile ? profileSummary(profile) : 'No application profile saved. Run /setup.');
  });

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
    scheduler?.pause();
    await ctx.reply('Scheduled digests paused. /digest still works; /resume re-enables the schedule.');
  });

  bot.command('resume', async (ctx) => {
    if (!config.digest.enabled) {
      await ctx.reply('Scheduled digests are disabled by DIGEST_ENABLED=false in telegram/.env. Change it and restart the bot; /digest still runs manually.');
      return;
    }
    store.clearSetting('digest_paused');
    scheduler?.resume();
    const next = scheduler?.nextRun();
    await ctx.reply(`Scheduled digests resumed. Next run: ${next ? formatDateTime(next, config.telegram.timezone) : 'not scheduled'}.`);
  });

  bot.command('stop', async (ctx) => {
    if (!activeRun) {
      await ctx.reply(startingRun ? 'A draft is starting; wait for it to begin before stopping.' : 'No agent turn is running.');
      return;
    }
    activeRun.controller.abort();
    await ctx.reply('Stopping the active turn. Partial files are kept; the next attempt uses a new version.');
  });

  bot.command('status', async (ctx) => {
    const lines = [];
    const lastRun = store.lastDigestRun();
    const paused = store.getSetting('digest_paused') === 'true';
    const next = scheduler?.nextRun();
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
    if (activeRun) lines.push(`Agent: running (${duration(Date.now() - activeRun.startedAt)}${activeRun.turnId ? `, turn #${activeRun.turnId}` : ''})`);
    else lines.push('Agent: idle');
    const unfinished = store.unfinishedApplications();
    if (unfinished.length) {
      lines.push('', ...unfinished.slice(0, 3).map((app) => applicationLine(app)));
    } else {
      lines.push('', 'Applications: none unfinished.');
    }
    if (pendingApprovals.size) lines.push(`Pending after /setup: ${pendingApprovals.size}`);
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
    pendingRevision = { appId: app.id, version: app.version };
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

  bot.callbackQuery(/^ap:\d+:\d+:[a-f0-9]{8}$/, async (ctx) => {
    const [, id, version, prefix] = ctx.callbackQuery.data.split(':');
    const app = store.application(Number(id));
    const check = verifyApproval(app, { version: Number(version), hash: app?.pdf_hash });
    if (!check.ok) {
      await answer(ctx, check.message, true);
      return;
    }
    if (!String(app.pdf_hash).startsWith(prefix)) {
      await answer(ctx, 'This approval does not match the reviewed PDF.', true);
      return;
    }
    let actual;
    try { actual = await hashFile(app.pdf_path); } catch { actual = null; }
    if (actual !== app.pdf_hash) {
      await answer(ctx, 'The PDF changed after review. Approve the current file again.', true);
      return;
    }
    if (store.applications().some((row) => row.id !== app.id && row.state === 'applying')) {
      await answer(ctx, 'Another application is submitting. Wait for its result before approving this one.', true);
      return;
    }
    let profile = null;
    try { profile = await profileLoader(config.profilePath); } catch {}
    // Hash/profile I/O yields to other updates. Recheck before the synchronous
    // state claim so duplicate clicks and revision/cancel races cannot apply.
    const latest = store.application(app.id);
    const stillCurrent = verifyApproval(latest, { version: Number(version), hash: app.pdf_hash });
    if (!stillCurrent.ok) {
      await answer(ctx, stillCurrent.message, true);
      return;
    }
    if (!profileComplete(profile)) {
      store.updateApplication(app.id, { state: 'awaiting_profile', message: 'Run /setup to finish the application profile.' });
      pendingApprovals.set(app.id, { jobIdentity: app.job_identity, pdfPath: app.pdf_path, version: app.version });
      await answer(ctx, 'Approval recorded; profile needed.');
      await removeKeyboard(ctx);
      await sendText('Approval recorded. The application profile is incomplete; run /setup and this application will continue afterwards.');
      return;
    }
    if (store.applications().some((row) => row.id !== app.id && row.state === 'applying')) {
      await answer(ctx, 'Another application is submitting. Wait for its result before approving this one.', true);
      return;
    }
    const approved = store.updateApplication(app.id, {
      state: 'applying',
      approved_at: new Date().toISOString(),
      message: null,
    });
    await answer(ctx, 'Approved.');
    await removeKeyboard(ctx);
    void runApplication(approved, { pdfPath: app.pdf_path, version: app.version }).catch(async (error) => {
      logger.error?.('Application run failed.', error);
      const current = store.application(app.id);
      if (current && current.state === 'applying') {
        store.updateApplication(app.id, { state: 'needs_check', message: 'The application run failed before a confirmed result. Verify the attempt; do not resubmit.' });
        await sendText('The application run failed before a confirmed result. Verify the attempt with the employer; do not resubmit.').catch(() => {});
      }
    });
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

  bot.callbackQuery(/^check:\d+$/, async (ctx) => {
    const id = Number(ctx.callbackQuery.data.split(':')[1]);
    const app = store.application(id);
    if (!app || app.state !== 'needs_check') {
      await answer(ctx, 'This application is not waiting for a status check.', true);
      return;
    }
    await answer(ctx, 'Checking…');
    const result = await apply.checkStatus({ sessionId: app.application_session_id });
    const state = result.state === 'submitted' ? 'submitted' : result.state === 'manual' ? 'manual' : 'needs_check';
    const updated = store.updateApplication(app.id, { state, message: result.message });
    await sendText(applicationResultText(updated, result), {
      reply_markup: applicationKeyboard(updated, { check: state === 'needs_check' }),
    });
  });

  bot.on('message:text', async (ctx) => {
    if (await continueIfWizard(ctx)) return;
    const text = ctx.message.text;
    if (awaitingNewVacancy) {
      awaitingNewVacancy = false;
      if (text.startsWith('/')) {
        await ctx.reply('New draft cancelled (got a command). Use /new to start again.');
        return;
      }
      const { company, role } = parseVacancy(text);
      const postingUrl = extractUrl(text);
      try {
        await startDirectDraft({ description: text, company, role, postingUrl });
      } catch (error) {
        await replyError(error, 'Could not start the draft.');
      }
      return;
    }
    if (text.startsWith('/')) {
      await ctx.reply('Unknown command. Use /help.');
      return;
    }
    if (awaitingVacancy) {
      const pending = awaitingVacancy;
      awaitingVacancy = null;
      pastedVacancies.set(pending.identity, text.slice(0, 60_000));
      try { await showJob(pending.identity, pending.page); } catch (error) { await replyError(error, 'Could not open the job.'); }
      return;
    }
    if (pendingRevision) {
      const pending = pendingRevision;
      pendingRevision = null;
      const app = store.application(pending.appId);
      if (!app || app.state !== 'revision_requested') {
        await ctx.reply('That revision request expired. Review the current PDF or use /jobs.');
        return;
      }
      try { await startRevision(app, text); } catch (error) { await replyError(error, 'Could not start the revision.'); }
      return;
    }
    const app = activeChatApplication();
    if (app && !activeRun && !startingRun) {
      if (app.state === 'drafting_failed') {
        try { await startRevision(app, text); } catch (error) { await replyError(error, 'Could not restart the draft in a new version.'); }
        return;
      }
      const current = store.updateApplication(app.id, { state: 'drafting', message: null });
      const prompt = buildContinuationPrompt({ targetDirectory: `resumes/${app.slug}/v${app.version}`, reply: text });
      if (!launchTurn({ app: current, kind: 'chat', prompt })) {
        await ctx.reply('A draft is already running. Wait, or use /stop.');
      }
      return;
    }
    if (activeRun || startingRun) {
      await ctx.reply('An agent turn is running or starting. Wait, use /stop to interrupt, or reply after it finishes.');
      return;
    }
    await ctx.reply('Nothing is waiting for chat input. Use /help, /jobs, or /digest.');
  });

  bot.catch(async (error) => {
    logger.error?.('Telegram update failed.', error.error || error);
    const ctx = error.ctx;
    try {
      if (ctx?.chat?.id === chatId) await ctx.reply('That update failed. Check /status.');
    } catch {}
  });

  return {
    bot,
    digest,
    attachScheduler(value) { scheduler = value; },
    async start() {
      await bot.init();
      await bot.api.setMyCommands([
        { command: 'start', description: 'Welcome and status' },
        { command: 'new', description: 'Draft a resume from pasted requirements' },
        { command: 'setup', description: 'Create or update the application profile' },
        { command: 'profile', description: 'Show the application profile' },
        { command: 'digest', description: 'Run a confirmed manual search' },
        { command: 'jobs', description: 'Browse saved jobs' },
        { command: 'status', description: 'Draft, application, and backend status' },
        { command: 'stop', description: 'Interrupt the active agent turn' },
        { command: 'cancel', description: 'Close the application browser or abandon setup' },
        { command: 'pause', description: 'Pause scheduled digests' },
        { command: 'resume', description: 'Resume scheduled digests' },
        { command: 'help', description: 'List commands' },
      ]);
      void bot.start();
      return { username: bot.botInfo?.username || null };
    },
    async stop() {
      if (activeRun) {
        activeRun.controller.abort();
        await activeRun.promise;
      }
      await bot.stop();
    },
    sendText,
    noNewJobsMessage,
  };
}
