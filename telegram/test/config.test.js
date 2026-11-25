import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { ConfigError, loadConfig, parseDigestTimes, parseModel } from '../src/config.js';
import { temporaryDirectory } from './helpers.js';

const validToken = '123456789:abcdefghijklmnopqrstuvwxyzABCDEFGH';

function environment(overrides = {}) {
  return {
    TELEGRAM_BOT_TOKEN: validToken,
    TELEGRAM_USER_ID: '123456789',
    ...overrides,
  };
}

test('parseDigestTimes normalizes, deduplicates, and sorts valid times', () => {
  assert.deepEqual(parseDigestTimes('20:00, 08:00,20:00'), ['08:00', '20:00']);
  assert.deepEqual(parseDigestTimes('00:00'), ['00:00']);
  assert.throws(() => parseDigestTimes(''), /at least one/);
  assert.throws(() => parseDigestTimes('7:00'), /HH:MM/);
  assert.throws(() => parseDigestTimes('24:00'), /HH:MM/);
  assert.throws(() => parseDigestTimes('12:60'), /HH:MM/);
});

test('parseModel requires provider/model and keeps an optional variant', () => {
  assert.equal(parseModel(''), null);
  assert.deepEqual(parseModel('opencode/deepseek'), { providerID: 'opencode', id: 'deepseek' });
  assert.deepEqual(parseModel('opencode/deepseek#fast'), { providerID: 'opencode', id: 'deepseek', variant: 'fast' });
  assert.throws(() => parseModel('deepseek'), /provider\/model/);
  assert.throws(() => parseModel('/deepseek'), /provider\/model/);
  assert.throws(() => parseModel('opencode/'), /provider\/model/);
});

test('loadConfig applies safe defaults and resolves every runtime path', async (t) => {
  const directory = await temporaryDirectory(t);
  const config = loadConfig({ directory, environment: environment() });

  assert.equal(config.telegram.userId, 123456789);
  assert.equal(config.telegram.timezone, 'Asia/Jerusalem');
  assert.deepEqual(config.digest.times, ['08:00', '20:00']);
  assert.equal(config.digest.enabled, true);
  assert.equal(config.digest.emptyNotify, true);
  assert.equal(config.job.keywords, 'DevOps Junior');
  assert.equal(config.job.country, 'il');
  assert.equal(config.job.pages, 1);
  assert.equal(config.job.maxRequests, 6);
  assert.equal('language' in config.job, false);
  assert.equal(config.opencode.model, null);
  assert.equal(config.opencode.agent, 'build');
  assert.equal(config.opencode.timeoutMs, 20 * 60_000);
  assert.equal(config.dbPath, join(directory, '.local', 'telegram.sqlite3'));
  assert.equal(config.profilePath, join(directory, '.local', 'application-profile.json'));
  assert.equal(config.agentDir, join(directory, '..', 'agent'));
  assert.equal(config.cvPreviewDir, join(directory, '..', 'cv-preview'));
});

test('loadConfig honors configured limits, model, and booleans', async (t) => {
  const directory = await temporaryDirectory(t);
  const config = loadConfig({
    directory,
    environment: environment({
      TELEGRAM_TIMEZONE: 'Europe/Berlin',
      JOB_KEYWORDS: 'Platform Engineer',
      JOB_COUNTRY: 'DE',
      JOB_PAGES: '3',
      JOB_MAX_REQUESTS: '18',
      DIGEST_TIMES: '07:30,19:15',
      DIGEST_ENABLED: 'off',
      DIGEST_GRACE_MINUTES: '90',
      DIGEST_EMPTY_NOTIFY: 'no',
      OPENCODE_MODEL: 'opencode/kimi#fast',
      OPENCODE_AGENT: 'plan',
      AGENT_TIMEOUT_MINUTES: '45',
      TELEGRAM_DB_PATH: '.local/state/test.sqlite3',
    }),
  });

  assert.equal(config.telegram.timezone, 'Europe/Berlin');
  assert.equal(config.job.keywords, 'Platform Engineer');
  assert.equal(config.job.country, 'de');
  assert.equal(config.job.pages, 3);
  assert.equal(config.job.maxRequests, 18);
  assert.deepEqual(config.digest.times, ['07:30', '19:15']);
  assert.equal(config.digest.enabled, false);
  assert.equal(config.digest.graceMinutes, 90);
  assert.equal(config.digest.emptyNotify, false);
  assert.deepEqual(config.opencode.model, { providerID: 'opencode', id: 'kimi', variant: 'fast' });
  assert.equal(config.opencode.agent, 'plan');
  assert.equal(config.opencode.timeoutMs, 45 * 60_000);
  assert.equal(config.dbPath, join(directory, '.local', 'state', 'test.sqlite3'));
});

test('loadConfig reports every invalid setting without echoing secrets', async (t) => {
  const directory = await temporaryDirectory(t);
  let caught;
  try {
    loadConfig({
      directory,
      environment: environment({
        TELEGRAM_BOT_TOKEN: 'not-a-token',
        TELEGRAM_USER_ID: 'abc',
        TELEGRAM_TIMEZONE: 'Mars/Olympus',
        DIGEST_TIMES: '8am',
        JOB_KEYWORDS: '',
        JOB_COUNTRY: 'israel',
        JOB_PAGES: '4',
        JOB_MAX_REQUESTS: 'nineteen',
        DIGEST_ENABLED: 'maybe',
        OPENCODE_MODEL: 'missing-provider',
        AGENT_TIMEOUT_MINUTES: '0',
        TELEGRAM_DB_PATH: '../outside.sqlite3',
      }),
    });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof ConfigError);
  assert.ok(caught.problems.length >= 10);
  const text = caught.message;
  assert.match(text, /TELEGRAM_BOT_TOKEN/);
  assert.match(text, /TELEGRAM_USER_ID/);
  assert.match(text, /TELEGRAM_TIMEZONE/);
  assert.match(text, /DIGEST_TIMES/);
  assert.match(text, /JOB_KEYWORDS/);
  assert.match(text, /JOB_COUNTRY/);
  assert.match(text, /JOB_PAGES/);
  assert.match(text, /JOB_MAX_REQUESTS/);
  assert.match(text, /DIGEST_ENABLED/);
  assert.match(text, /OPENCODE_MODEL/);
  assert.match(text, /AGENT_TIMEOUT_MINUTES/);
  assert.match(text, /TELEGRAM_DB_PATH must stay inside telegram\//);
  assert.doesNotMatch(text, /not-a-token/);
});

test('loadConfig reads telegram/.env and lets process variables override it', async (t) => {
  const directory = await temporaryDirectory(t);
  await writeFile(join(directory, '.env'), [
    'TELEGRAM_BOT_TOKEN=111111:abcdefghijklmnopqrstuvwxyzABCDEFGH',
    'TELEGRAM_USER_ID=555',
    'JOB_KEYWORDS=From file',
    '',
  ].join('\n'));

  const previousToken = process.env.TELEGRAM_BOT_TOKEN;
  const previousKeywords = process.env.JOB_KEYWORDS;
  try {
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.JOB_KEYWORDS;
    const fromFile = loadConfig({ directory });
    assert.equal(fromFile.telegram.userId, 555);
    assert.equal(fromFile.job.keywords, 'From file');

    process.env.TELEGRAM_BOT_TOKEN = validToken;
    process.env.JOB_KEYWORDS = 'From process';
    const merged = loadConfig({ directory });
    assert.equal(merged.telegram.token, validToken);
    assert.equal(merged.job.keywords, 'From process');
  } finally {
    if (previousToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = previousToken;
    if (previousKeywords === undefined) delete process.env.JOB_KEYWORDS;
    else process.env.JOB_KEYWORDS = previousKeywords;
  }
});

test('quoted model selection in .env preserves the high reasoning variant', async (t) => {
  const directory = await temporaryDirectory(t);
  await writeFile(join(directory, '.env'), [
    `TELEGRAM_BOT_TOKEN=${validToken}`,
    'TELEGRAM_USER_ID=555',
    'OPENCODE_MODEL="openai/gpt-6.1-sol#high"',
    '',
  ].join('\n'));
  const previous = process.env.OPENCODE_MODEL;
  try {
    delete process.env.OPENCODE_MODEL;
    assert.deepEqual(loadConfig({ directory }).opencode.model, {
      providerID: 'openai', id: 'gpt-6.1-sol', variant: 'high',
    });
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_MODEL;
    else process.env.OPENCODE_MODEL = previous;
  }
});
