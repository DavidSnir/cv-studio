import { readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

export const rootDirectory = fileURLToPath(new URL('../../', import.meta.url));
export const telegramDirectory = join(rootDirectory, 'telegram');

export class ConfigError extends Error {
  constructor(problems) {
    super(`Telegram configuration is incomplete:\n- ${problems.join('\n- ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

const fileKeys = new Set([
  'TELEGRAM_BOT_TOKEN', 'TELEGRAM_USER_ID', 'TELEGRAM_TIMEZONE',
  'JOB_KEYWORDS', 'JOB_COUNTRY', 'JOB_PAGES', 'JOB_MAX_REQUESTS',
  'DIGEST_TIMES', 'DIGEST_ENABLED', 'DIGEST_GRACE_MINUTES', 'DIGEST_EMPTY_NOTIFY',
  'WATCH_ENABLED', 'WATCH_KEYWORDS', 'WATCH_LOCATION', 'WATCH_INTERVAL_MINUTES', 'WATCH_HOURS', 'WATCH_RESULTS',
  'WATCH_LINKEDIN_ENABLED', 'WATCH_LINKEDIN_KEYWORD', 'WATCH_LINKEDIN_INTERVAL_MINUTES',
  'OPENCODE_MODEL', 'OPENCODE_AGENT', 'AGENT_TIMEOUT_MINUTES',
  'TELEGRAM_DB_PATH',
]);

function readEnvironment(directory) {
  let file = {};
  try {
    file = parseEnv(readFileSync(join(directory, '.env'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw new ConfigError([`telegram/.env could not be read (${error.code}).`]);
  }
  const merged = {};
  for (const key of fileKeys) {
    if (process.env[key] !== undefined) merged[key] = process.env[key];
    else if (file[key] !== undefined) merged[key] = file[key];
  }
  return merged;
}

function text(environment, key, fallback) {
  const value = environment[key];
  return value === undefined ? fallback : value;
}

function integer(environment, key, fallback, minimum, maximum, problems) {
  const raw = environment[key];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) {
    problems.push(`${key} must be a whole number.`);
    return fallback;
  }
  const value = Number(raw);
  if (value < minimum || value > maximum) {
    problems.push(`${key} must be between ${minimum} and ${maximum}.`);
    return fallback;
  }
  return value;
}

function boolean(environment, key, fallback, problems) {
  const raw = environment[key];
  if (raw === undefined || raw === '') return fallback;
  const normalized = raw.toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  problems.push(`${key} must be true or false.`);
  return fallback;
}

export function parseDigestTimes(value) {
  const times = [];
  for (const part of String(value).split(',')) {
    const candidate = part.trim();
    if (!candidate) continue;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(candidate)) throw new Error(`DIGEST_TIMES contains an invalid time: ${candidate}. Use HH:MM.`);
    if (!times.includes(candidate)) times.push(candidate);
  }
  if (!times.length) throw new Error('DIGEST_TIMES must contain at least one HH:MM time.');
  return times.sort();
}

export function parseModel(value) {
  if (!value) return null;
  const [reference, variant] = String(value).split('#', 2);
  const slash = reference.indexOf('/');
  if (slash < 1 || slash === reference.length - 1) throw new Error('OPENCODE_MODEL must use provider/model.');
  return { providerID: reference.slice(0, slash), id: reference.slice(slash + 1), ...(variant ? { variant } : {}) };
}

function localPath(telegramDir, value, label, problems) {
  const target = resolve(telegramDir, value);
  const prefix = telegramDir.endsWith(sep) ? telegramDir : `${telegramDir}${sep}`;
  if (target !== telegramDir && !target.startsWith(prefix)) {
    problems.push(`${label} must stay inside telegram/.`);
    return join(telegramDir, '.local', 'telegram.sqlite3');
  }
  return target;
}

export function loadConfig({ directory = telegramDirectory, environment = readEnvironment(directory) } = {}) {
  const problems = [];
  const token = text(environment, 'TELEGRAM_BOT_TOKEN', '').trim();
  if (!/^\d{6,}:[A-Za-z0-9_-]{20,}$/.test(token)) problems.push('TELEGRAM_BOT_TOKEN is missing or is not a Bot API token.');

  const userIdRaw = text(environment, 'TELEGRAM_USER_ID', '').trim();
  if (!/^\d{1,20}$/.test(userIdRaw) || Number(userIdRaw) <= 0) problems.push('TELEGRAM_USER_ID must be the numeric Telegram user ID.');
  const userId = Number(userIdRaw) || 0;

  const timezone = text(environment, 'TELEGRAM_TIMEZONE', 'Asia/Jerusalem').trim();
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: timezone }).format();
  } catch {
    problems.push('TELEGRAM_TIMEZONE must be a valid IANA time zone such as Asia/Jerusalem.');
  }

  let times = ['08:00', '20:00'];
  try {
    times = parseDigestTimes(text(environment, 'DIGEST_TIMES', '08:00,20:00'));
  } catch (error) {
    problems.push(error.message);
  }

  let model = null;
  try {
    model = parseModel(text(environment, 'OPENCODE_MODEL', '').trim());
  } catch (error) {
    problems.push(error.message);
  }

  const keywords = text(environment, 'JOB_KEYWORDS', 'DevOps Junior').trim();
  if (!keywords || keywords.length > 500) problems.push('JOB_KEYWORDS must contain 1–500 characters.');
  const country = text(environment, 'JOB_COUNTRY', 'il').trim();
  if (!/^[a-zA-Z]{2}$/.test(country)) problems.push('JOB_COUNTRY must be a two-letter country code such as il.');

  const watchKeywords = text(environment, 'WATCH_KEYWORDS', 'junior software engineer, junior DevOps, junior AI, מפתח תוכנה, מהנדס תוכנה, דבאופס, בינה מלאכותית')
    .split(',').map((part) => part.trim()).filter(Boolean);
  if (!watchKeywords.length || watchKeywords.length > 10 || watchKeywords.some((part) => part.length > 100)) {
    problems.push('WATCH_KEYWORDS must list 1–10 comma-separated searches of up to 100 characters.');
  }
  const watchLocation = text(environment, 'WATCH_LOCATION', 'Israel').trim() || 'Israel';

  const linkedinKeyword = text(environment, 'WATCH_LINKEDIN_KEYWORD', 'Junior').trim();
  if (!linkedinKeyword || linkedinKeyword.length > 100) problems.push('WATCH_LINKEDIN_KEYWORD must contain 1–100 characters.');

  const dbPath = localPath(directory, text(environment, 'TELEGRAM_DB_PATH', '').trim() || '.local/telegram.sqlite3', 'TELEGRAM_DB_PATH', problems);

  const config = {
    root: resolve(directory, '..'),
    telegramDir: directory,
    agentDir: join(resolve(directory, '..'), 'agent'),
    cvPreviewDir: join(resolve(directory, '..'), 'cv-preview'),
    jobHubDir: join(resolve(directory, '..'), 'job-hub'),
    localDir: join(directory, '.local'),
    dbPath,
    profilePath: join(directory, '.local', 'application-profile.json'),
    telegram: { token, userId, timezone },
    job: {
      keywords,
      country: country.toLowerCase(),
      pages: integer(environment, 'JOB_PAGES', 1, 1, 3, problems),
      maxRequests: integer(environment, 'JOB_MAX_REQUESTS', 6, 1, 18, problems),
    },
    digest: {
      times,
      enabled: boolean(environment, 'DIGEST_ENABLED', true, problems),
      graceMinutes: integer(environment, 'DIGEST_GRACE_MINUTES', 30, 0, 1440, problems),
      emptyNotify: boolean(environment, 'DIGEST_EMPTY_NOTIFY', true, problems),
      batchSize: 8,
      batchCharacters: 3400,
      throttleMs: 1000,
    },
    watch: {
      enabled: boolean(environment, 'WATCH_ENABLED', true, problems),
      keywords: watchKeywords,
      location: watchLocation,
      intervalMinutes: integer(environment, 'WATCH_INTERVAL_MINUTES', 10, 5, 1440, problems),
      hours: integer(environment, 'WATCH_HOURS', 24, 1, 720, problems),
      results: integer(environment, 'WATCH_RESULTS', 25, 1, 25, problems),
      linkedin: {
        enabled: boolean(environment, 'WATCH_LINKEDIN_ENABLED', true, problems),
        keyword: linkedinKeyword,
        intervalMinutes: integer(environment, 'WATCH_LINKEDIN_INTERVAL_MINUTES', 60, 30, 1440, problems),
      },
      maxPerRun: 24,
      failureNoticeAfter: 3,
    },
    opencode: {
      model,
      agent: text(environment, 'OPENCODE_AGENT', 'build').trim() || 'build',
      timeoutMs: integer(environment, 'AGENT_TIMEOUT_MINUTES', 20, 1, 180, problems) * 60_000,
      pollMs: 2500,
      statusMs: 3000,
    },
  };
  if (problems.length) throw new ConfigError(problems);
  return config;
}
