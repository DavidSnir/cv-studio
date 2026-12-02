import { Bot } from 'grammy';
import { createApplying } from './bot/applying.js';
import { createChat } from './bot/chat.js';
import { registerCommands } from './bot/commands.js';
import { createDrafting } from './bot/drafting.js';
import { createFlowState } from './bot/flow-state.js';
import { createJobsFlow } from './bot/jobs.js';
import { createSetup } from './bot/setup.js';
import { createTurns } from './bot/turns.js';
import { noNewJobsMessage } from './digest.js';
import { loadProfile, saveProfile } from './profile.js';
import { exportPdf } from './resume.js';

export function createBot({
  config, store, jobHub, agent, apply,
  profileLoader = loadProfile, profileSaver = saveProfile, pdfExporter = exportPdf, logger = console,
}) {
  const bot = new Bot(config.telegram.token);
  const chatId = config.telegram.userId;
  const shared = {
    bot, chatId, config, store, jobHub, agent, apply, profileLoader, profileSaver, pdfExporter, logger,
    chat: createChat({ bot, chatId, logger }),
    flow: createFlowState(store),
    // In memory only: what dies with the process.
    run: { active: null, starting: false, scheduler: null },
  };
  const turns = createTurns(shared);
  const jobs = createJobsFlow(shared);
  const drafting = createDrafting({ ...shared, turns });
  const applying = createApplying(shared);
  const setup = createSetup({ ...shared, applying });

  bot.use(async (ctx, next) => {
    const allowed = ctx.from?.id === config.telegram.userId &&
      ctx.chat?.type === 'private' &&
      ctx.chat?.id === config.telegram.userId;
    if (allowed) return next();
    if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: 'Not authorized.' }).catch(() => {});
  });

  jobs.register();
  drafting.register();
  applying.register();
  setup.register();
  // Last: typed messages go to whichever flow is waiting once no command matched.
  registerCommands({ ...shared, jobs, drafting, applying, setup });

  bot.catch(async (error) => {
    logger.error?.('Telegram update failed.', error.error || error);
    const ctx = error.ctx;
    try {
      if (ctx?.chat?.id === chatId) await ctx.reply('That update failed. Check /status.');
    } catch {}
  });

  return {
    bot,
    digest: jobs.digest,
    watch: jobs.watch,
    attachScheduler(value) { shared.run.scheduler = value; },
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
      if (shared.run.active) {
        shared.run.active.controller.abort();
        await shared.run.active.promise;
      }
      await bot.stop();
    },
    sendText: shared.chat.sendText,
    noNewJobsMessage,
  };
}
