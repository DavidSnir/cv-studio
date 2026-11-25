import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function temporaryDirectory(t, prefix = 'cv-studio-telegram-') {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  t.after(async () => {
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => {});
  });
  return directory;
}

export function job(identity, overrides = {}) {
  return {
    identity,
    title: 'Junior DevOps Engineer',
    company: 'Acme',
    location: 'Tel Aviv, Israel',
    seniority: 'Junior',
    employment_type: 'Full-time',
    job_url: 'https://www.comeet.com/jobs/acme/A0.001/dev.123',
    apply_url: 'https://www.comeet.com/jobs/acme/A0.001/dev.123',
    description: '<p>Build and operate cloud infrastructure.</p>',
    requirements: '<ul><li>Linux</li><li>Docker</li></ul>',
    ...overrides,
  };
}

export function identity(character = 'a') {
  return character.repeat(64);
}

export function baseProfile(overrides = {}) {
  return {
    firstName: 'Dana',
    lastName: 'Levi',
    email: 'dana@example.com',
    phone: '+972 50 123 4567',
    city: 'Tel Aviv',
    country: 'Israel',
    linkedin: 'https://www.linkedin.com/in/dana-levi',
    ...overrides,
  };
}

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

export async function waitFor(predicate, { timeoutMs = 2000, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error('Timed out waiting for the expected condition.');
}

export function errorWithStatus(message, status) {
  return Object.assign(new Error(message), { status });
}

export function telegramUpdate({ userId = 42, text, callbackData, messageId = 1 } = {}) {
  const from = { id: userId, is_bot: false, first_name: 'Tester' };
  const chat = { id: userId, type: 'private' };
  if (callbackData !== undefined) {
    return {
      update_id: messageId,
      callback_query: {
        id: `callback-${messageId}`,
        from,
        chat_instance: 'instance',
        data: callbackData,
        message: { message_id: messageId, date: 0, chat, text: 'Previous message' },
      },
    };
  }
  return {
    update_id: messageId,
    message: {
      message_id: messageId,
      date: 0,
      chat,
      from,
      text,
      ...(text?.startsWith('/') ? { entities: [{ type: 'bot_command', offset: 0, length: text.split(/\s/)[0].length }] } : {}),
    },
  };
}
