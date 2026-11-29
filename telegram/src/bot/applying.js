import { verifyApproval } from '../apply.js';
import { profileComplete } from '../profile.js';
import { hashFile } from '../resume.js';
import { applicationKeyboard, applicationResultText } from './views.js';

/** Approval and submission. Only an explicit approval of the current PDF gets here. */
export function createApplying({ bot, chatId, config, store, jobHub, apply, profileLoader, logger, chat }) {
  const { sendText, answer, edit, removeKeyboard } = chat;
  const pendingApprovals = new Map();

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

  function register() {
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
  }

  return { pendingApprovals, continuePendingApplications, register };
}
