import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

export const profileFields = [
  { key: 'firstName', label: 'First name', required: true, kind: 'name' },
  { key: 'lastName', label: 'Last name', required: true, kind: 'name' },
  { key: 'email', label: 'Email', required: true, kind: 'email' },
  { key: 'phone', label: 'Phone (international, starting with +)', required: true, kind: 'phone' },
  { key: 'city', label: 'City', required: true, kind: 'city' },
  { key: 'country', label: 'Country', required: true, kind: 'country' },
  { key: 'linkedin', label: 'LinkedIn URL (optional)', required: false, kind: 'linkedin' },
];

export class ProfileError extends Error {
  constructor(problems) {
    super(`The application profile is invalid:\n- ${problems.join('\n- ')}`);
    this.name = 'ProfileError';
    this.problems = problems;
  }
}

export function emptyProfile() {
  return Object.fromEntries(profileFields.map((field) => [field.key, '']));
}

function clean(value) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
}

export function normalizeProfile(value = {}) {
  const profile = emptyProfile();
  for (const field of profileFields) profile[field.key] = clean(value[field.key]);
  return profile;
}

export function validateField(field, value) {
  const text = clean(value);
  if (!text) return field.required ? `${field.label} is required.` : null;
  if (text.length > 200) return `${field.label} is too long.`;
  if (field.kind === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return 'Use a valid email address.';
  if (field.kind === 'phone' && !/^\+[\d ()-]{7,24}$/.test(text)) return 'Use an international phone number starting with + and its country code.';
  if (field.kind === 'linkedin' && !/^https:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/\S+$/i.test(text)) return 'Use an https LinkedIn profile URL, or send /skip.';
  return null;
}

export function validateProfile(value) {
  const profile = normalizeProfile(value);
  const problems = [];
  for (const field of profileFields) {
    const problem = validateField(field, profile[field.key]);
    if (problem) problems.push(problem);
  }
  return problems;
}

export function profileComplete(value) {
  return !!value && validateProfile(value).length === 0;
}

export async function loadProfile(path) {
  let raw;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new ProfileError(['The application profile could not be read.']);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ProfileError(['The application profile is not valid JSON.']);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new ProfileError(['The application profile is not an object.']);
  const profile = normalizeProfile(parsed);
  const problems = validateProfile(profile);
  if (problems.length) throw new ProfileError(problems);
  return profile;
}

export async function saveProfile(path, value) {
  const profile = normalizeProfile(value);
  const problems = validateProfile(profile);
  if (problems.length) throw new ProfileError(problems);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = join(dirname(path), `.application-profile-${randomUUID()}.tmp`);
  await writeFile(temporary, `${JSON.stringify(profile, null, 2)}\n`, { mode: 0o600, flag: 'wx', flush: true });
  await rename(temporary, path);
  return profile;
}

export function profileSummary(profile) {
  if (!profile) return 'No application profile saved. Run /setup before auto-apply.';
  return profileFields
    .filter((field) => profile[field.key])
    .map((field) => `${field.label.replace(/ \(.*\)$/, '')}: ${profile[field.key]}`)
    .join('\n');
}

export class ProfileWizard {
  constructor(existing = null) {
    this.draft = normalizeProfile(existing || {});
    this.index = 0;
    this.error = null;
  }

  get field() {
    return profileFields[this.index] || null;
  }

  prompt() {
    const field = this.field;
    if (!field) return 'Saving the application profile…';
    const current = this.draft[field.key];
    const suffix = current ? ` (current: ${current}; send - to keep)` : '';
    const optional = field.required ? '' : ' Send /skip to leave it blank.';
    const problem = this.error ? `\n${this.error}` : '';
    return `${field.label}${suffix}.${optional}${problem}`;
  }

  async handle(input) {
    const field = this.field;
    if (!field) return { done: true, profile: this.draft };
    const text = clean(input);
    if (!text) {
      this.error = 'Send a value, or /cancel to stop.';
      return { done: false, prompt: this.prompt() };
    }
    if (text === '-') {
      if (!this.draft[field.key]) {
        this.error = `${field.label} is required.`;
        return { done: false, prompt: this.prompt() };
      }
      this.error = null;
    } else if (text.toLowerCase() === '/skip') {
      if (field.required) {
        this.error = `${field.label} is required.`;
        return { done: false, prompt: this.prompt() };
      }
      this.draft[field.key] = '';
      this.error = null;
    } else {
      const problem = validateField(field, text);
      if (problem) {
        this.error = problem;
        return { done: false, prompt: this.prompt() };
      }
      this.draft[field.key] = text;
      this.error = null;
    }
    this.index += 1;
    if (this.index >= profileFields.length) return { done: true, profile: this.draft };
    return { done: false, prompt: this.prompt() };
  }
}
