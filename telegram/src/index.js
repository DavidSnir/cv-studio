import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { OpenCode } from '@opencode/client';
import { Service } from '@opencode/client/service';
import { resolveStudioPath } from '../../packages/core/apps/index.js';
import { createApplicationService } from '../../cv-preview/server/job-application.js';
import { createAgentService } from './agent.js';
import { createClaudeFallback, withClaudeFallback } from './claude-fallback.js';
import { createApplyService } from './apply.js';
import { createBot } from './bot.js';
import { ConfigError, loadConfig } from './config.js';
import { createJobHub } from './jobs.js';
import { loadProfile } from './profile.js';
import { pathExists } from './resume.js';
import { createScheduler } from './scheduler.js';
import { createWatchLoop } from './watch.js';
import { openStore } from './store.js';

function log(message, ...details) {
  const stamp = new Date().toISOString();
  if (details.length) console.log(`[${stamp}] ${message}`, ...details);
  else console.log(`[${stamp}] ${message}`);
}

function withTimeout(promise, milliseconds, message = 'timed out') {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ error: message }), milliseconds);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function unavailableAgent(message) {
  const fail = async () => { throw new Error(message); };
  return {
    createSession: fail,
    runTurn: fail,
    health: fail,
    interrupt: async () => {},
    messages: async () => [],
  };
}

async function connectAgent(config) {
  try {
    const endpoint = await Service.ensure();
    const client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });
    const turns = createAgentService({
      client,
      agentDir: config.agentDir,
      model: config.opencode.model,
      agent: config.opencode.agent,
      timeoutMs: config.opencode.timeoutMs,
      pollMs: config.opencode.pollMs,
      statusMs: config.opencode.statusMs,
      logger: console,
    });
    // Drafts run as plain agent turns in their own session. On a usage limit they move to Claude (herdr).
    const fallback = createClaudeFallback({
      agentDir: config.agentDir,
      timeoutMs: config.opencode.timeoutMs,
    });
    const service = withClaudeFallback({ agent: turns, fallback });
    return { service, client, endpoint };
  } catch (error) {
    log(`OpenCode is unavailable at startup: ${error.message}`);
    return {
      service: unavailableAgent('OpenCode is unavailable. Start the OpenCode service, then restart the bot.'),
      client: null,
      endpoint: null,
    };
  }
}

async function healthReport({ config, jobHub, agent, store }) {
  const [hub, opencode] = await Promise.allSettled([
    withTimeout(jobHub.status({ signal: AbortSignal.timeout(10_000) }), 11_000),
    withTimeout(agent.health(), 11_000),
  ]);
  log(hub.status === 'fulfilled' && !hub.value.error
    ? `Job Hub ready: ${hub.value.has_api_key ? 'Serper key configured' : 'Serper key missing'} (${hub.value.storage})`
    : `Job Hub check failed: ${hub.reason?.message || hub.value?.error || 'unknown'}`);
  log(opencode.status === 'fulfilled' && !opencode.value.error
    ? `OpenCode ready: v${opencode.value.version}`
    : `OpenCode check failed: ${opencode.reason?.message || opencode.value?.error || 'unknown'}`);
  try {
    const profile = await loadProfile(config.profilePath);
    log(profile ? 'Application profile: saved' : 'Application profile: not saved; run /setup before auto-apply.');
  } catch (error) {
    log(`Application profile: invalid (${error.message})`);
  }
  log(`PDF exporter: ${await pathExists(join(config.cvPreviewDir, 'bin', 'cv-to-pdf.js')) ? 'available' : 'missing'}`);
  log(`State database: ${store.getSetting('digest_paused') === 'true' ? 'digests paused' : 'digests enabled'}`);
}

async function main() {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message);
      console.error('Copy telegram/.env.example to telegram/.env and fill in the required values.');
      process.exitCode = 1;
      return;
    }
    throw error;
  }
  await mkdir(config.localDir, { recursive: true, mode: 0o700 });
  const studioPath = resolveStudioPath();
  const store = openStore(config.dbPath, { studioPath });
  const recovery = store.recover();
  if (recovery.digests || recovery.turns || recovery.applications) {
    log(`Restart recovery: ${recovery.digests} digest run(s), ${recovery.turns} agent turn(s), ${recovery.applications} application record(s).`);
  }

  const jobHub = createJobHub({ directory: config.jobHubDir });
  const applicationService = createApplicationService(join(config.cvPreviewDir, '.local'), { studioPath });
  const apply = createApplyService({
    applicationService,
    readProfile: () => loadProfile(config.profilePath),
    logger: console,
  });
  const { service: agent } = await connectAgent(config);
  const botService = createBot({ config, store, jobHub, agent, apply, logger: console });

  const scheduler = createScheduler({
    times: config.digest.times,
    timezone: config.telegram.timezone,
    enabled: config.digest.enabled && store.getSetting('digest_paused') !== 'true',
    graceMinutes: config.digest.graceMinutes,
    store,
    onDue: (trigger) => botService.digest.run(trigger),
    logger: console,
  });
  botService.attachScheduler(scheduler);

  await healthReport({ config, jobHub, agent, store });
  const identity = await botService.start();
  log(`Telegram bot @${identity.username || 'unknown'} is listening for user ${config.telegram.userId}.`);
  scheduler.start();
  const next = scheduler.nextRun();
  log(next ? `Next scheduled digest: ${next.toISOString()} (${config.telegram.timezone})` : 'No scheduled digest time is available.');
  const catchup = await scheduler.catchUp();
  if (catchup.ran) log(`Caught up the missed digest from ${catchup.latest.toISOString()}.`);
  else if (catchup.reason === 'outside-grace') log('A scheduled digest was missed outside the grace window; waiting for the next schedule.');

  const watchLoop = createWatchLoop({
    run: () => botService.watch.run(),
    intervalMs: config.watch.intervalMinutes * 60_000,
    isPaused: () => store.getSetting('digest_paused') === 'true',
    logger: console,
  });
  if (config.watch.enabled) {
    watchLoop.start();
    log(`Indeed watch: every ${config.watch.intervalMinutes} min for ${config.watch.keywords.join(', ')} (${config.watch.location}, past ${config.watch.hours} h).`);
    const { linkedin } = config.watch;
    if (linkedin.enabled) log(`LinkedIn watch: every ${linkedin.intervalMinutes} min for ${linkedin.keyword} (${config.watch.location}, past ${config.watch.hours} h).`);
  }

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`Stopping (${signal})…`);
    scheduler.stop();
    watchLoop.stop();
    await botService.stop().catch(() => {});
    await apply.close().catch(() => {});
    store.close();
    process.exit(0);
  }
  process.on('SIGINT', () => { void shutdown('SIGINT'); });
  process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
  process.on('unhandledRejection', (error) => {
    log(`Unhandled promise rejection: ${error?.stack || error}`);
  });
  process.on('uncaughtException', (error) => {
    log(`Uncaught exception: ${error?.stack || error}`);
    void shutdown('uncaughtException');
  });
}

await main();
