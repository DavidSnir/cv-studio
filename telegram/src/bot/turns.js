import { createReadStream } from 'node:fs';
import { InlineKeyboard, InputFile } from 'grammy';
import { frontMatter } from '../../../packages/core/apps/index.js';
import { inlineText } from '../format.js';
import { findWritten, pathExists, pdfName, verifyArtifacts, versionPaths } from '../resume.js';
import { approvalKeyboard, duration, terminalApplicationStates } from './views.js';

/** One drafting turn at a time: run it, check the two files, export the PDF and ask for approval. */
export function createTurns({ bot, chatId, config, store, agent, profileLoader, pdfExporter, logger, chat, run }) {
  const { sendText, sendLong, edit } = chat;

  async function runTurn({ app, kind, prompt, request }) {
    const placeholder = run.active;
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

    let current = store.application(app.id);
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
    // The agent names and creates the folder itself, so look for what it wrote during this turn.
    // A reply in an open chat refers to the folder already recorded, if there is one.
    const startedMs = Number(result.startedAt) || Date.now();
    const located = kind === 'chat' && current.slug
      ? { slug: current.slug, version: current.version }
      : await findWritten(config.agentDir, kind === 'chat' ? 0 : startedMs);
    if (located && (located.slug !== current.slug || Number(located.version) !== Number(current.version))) {
      current = store.updateApplication(current.id, { slug: located.slug, version: located.version });
    }
    const paths = located ? versionPaths(config.agentDir, located.slug, located.version) : null;
    const verified = paths
      ? await verifyArtifacts({ resume: paths.resume, gaps: paths.gaps, startedAt: kind === 'chat' ? null : startedMs })
      : { ok: false, missing: ['resume.md', 'gaps.md'] };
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
    // The agent reads the real company and role from the vacancy; replace the stand-ins a direct draft started with.
    const named = frontMatter(paths.gaps);
    const stand = (value) => !value || /^(unknown( company)?|unspecified role|resume)$/i.test(String(value).trim());
    const names = {};
    if (stand(current.company) && !stand(named.company)) names.company = inlineText(named.company, 200);
    if (stand(current.title) && !stand(named.role)) names.title = inlineText(named.role, 200);
    if (Object.keys(names).length) current = store.updateApplication(current.id, names);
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
    // No usable profile only means the name is left out; the PDF is still sent.
    const profile = await Promise.resolve().then(() => profileLoader(config.profilePath)).catch(() => null);
    const filename = pdfName({ profile, company: app.company, title: app.title });
    await bot.api.sendDocument(chatId, new InputFile(createReadStream(app.pdf_path), filename), {
      caption,
      reply_markup: keyboard,
    });
  }

  function launchTurn({ app, kind, prompt, request }) {
    if (run.active) return false;
    const controller = new AbortController();
    const placeholder = { turnId: null, applicationId: app.id, controller, startedAt: Date.now() };
    run.active = placeholder;
    placeholder.promise = runTurn({ app, kind, prompt, request }).catch(async (error) => {
      logger.error?.('Agent turn failed unexpectedly.', error);
      const current = store.application(app.id);
      if (current && current.state === 'drafting') {
        store.updateApplication(current.id, { state: 'drafting_failed', message: 'The agent turn failed unexpectedly. Nothing was retried.' });
      }
      await sendText('The agent turn failed unexpectedly. Nothing was retried automatically.').catch(() => {});
    }).finally(() => {
      if (run.active === placeholder) run.active = null;
    });
    return true;
  }
  return { launchTurn, sendApprovalDocument };
}
