import { profileSummary, ProfileWizard } from '../profile.js';

/** The application profile and its wizard. Answers stay local and never reach a model. */
export function createSetup({ bot, config, profileLoader, profileSaver, logger, flow, applying }) {
  async function readProfileSafe() {
    try {
      return await profileLoader(config.profilePath);
    } catch (error) {
      logger.warn?.('Application profile is invalid.', error.message);
      return null;
    }
  }

  async function continueIfWizard(ctx) {
    const text = ctx.message.text;
    const wizard = flow.wizard;
    if (!wizard) return false;
    if (text.trim().toLowerCase() === '/cancel') {
      flow.wizard = null;
      await ctx.reply('Profile setup cancelled.');
      return true;
    }
    const result = await wizard.handle(text);
    if (!result.done) {
      flow.wizard = wizard;
      await ctx.reply(result.prompt);
      return true;
    }
    try {
      await profileSaver(config.profilePath, result.profile);
    } catch (error) {
      flow.wizard = null;
      await ctx.reply(`Could not save the application profile: ${error.message}`);
      return true;
    }
    flow.wizard = null;
    await ctx.reply('Application profile saved. It stays local under telegram/.local and is never sent to the model.');
    if (applying.pendingApprovals.size) {
      void applying.continuePendingApplications().catch((error) => logger.error?.('Could not continue a pending application.', error));
    }
    return true;
  }

  async function promptSetup(ctx) {
    let existing = null;
    try { existing = await profileLoader(config.profilePath); } catch {}
    const wizard = new ProfileWizard(existing);
    flow.wizard = wizard;
    await ctx.reply([
      'Application profile setup. Answers are stored locally in telegram/.local/application-profile.json and are never sent to the model.',
      'Send - to keep an existing value, /skip to leave an optional field blank, or /cancel to stop.',
      '',
      wizard.prompt(),
    ].join('\n'));
  }

  function register() {
    bot.command('setup', async (ctx) => promptSetup(ctx));

    bot.command('profile', async (ctx) => {
      const profile = await readProfileSafe();
      await ctx.reply(profile ? profileSummary(profile) : 'No application profile saved. Run /setup.');
    });
  }

  return { readProfileSafe, continueIfWizard, register };
}
