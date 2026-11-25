import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import {
  emptyProfile, loadProfile, normalizeProfile, profileComplete, profileFields,
  ProfileError, ProfileWizard, profileSummary, saveProfile, validateField, validateProfile,
} from '../src/profile.js';
import { baseProfile, temporaryDirectory } from './helpers.js';

test('profile validation accepts complete values and optional LinkedIn', () => {
  const profile = baseProfile();
  assert.deepEqual(validateProfile(profile), []);
  assert.equal(profileComplete(profile), true);
  assert.deepEqual(validateProfile({ ...profile, linkedin: '' }), []);
  assert.equal(profileFields.filter((field) => field.required).length, 6);
});

test('profile validation reports missing and malformed fields', () => {
  const problems = validateProfile({
    firstName: '', lastName: '', email: 'not-an-email', phone: '0501234567',
    city: '', country: '', linkedin: 'http://linkedin.com/in/x',
  });
  const text = problems.join('\n');
  assert.match(text, /First name is required/);
  assert.match(text, /Last name is required/);
  assert.match(text, /valid email/);
  assert.match(text, /international phone/);
  assert.match(text, /City is required/);
  assert.match(text, /Country is required/);
  assert.match(text, /https LinkedIn/);
  assert.equal(validateField({ ...profileFields[0], required: false }, ''), null);
  assert.match(validateField(profileFields[0], 'x'.repeat(201)), /too long/);
});

test('normalizeProfile strips controls, unknown fields, and surrounding whitespace', () => {
  const normalized = normalizeProfile({
    firstName: ' Dana\u0000 ', email: 'a@b.co', unknown: 'ignored',
  });
  assert.equal(normalized.firstName, 'Dana');
  assert.equal(normalized.email, 'a@b.co');
  assert.equal('unknown' in normalized, false);
  assert.deepEqual(Object.keys(normalized), profileFields.map((field) => field.key));
  assert.deepEqual(normalizeProfile({}), emptyProfile());
});

test('saveProfile and loadProfile round-trip atomically', async (t) => {
  const directory = await temporaryDirectory(t);
  const path = join(directory, '.local', 'application-profile.json');
  assert.equal(await loadProfile(path), null);

  const first = await saveProfile(path, baseProfile());
  assert.deepEqual(await loadProfile(path), first);
  const stored = JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual(stored, first);
  assert.equal((await readFile(path, 'utf8')).endsWith('\n'), true);

  const second = await saveProfile(path, baseProfile({ phone: '+972 52 765 4321' }));
  assert.equal((await loadProfile(path)).phone, '+972 52 765 4321');
  assert.deepEqual(await loadProfile(path), second);
});

test('loadProfile rejects invalid JSON, wrong shapes, and invalid values', async (t) => {
  const directory = await temporaryDirectory(t);
  const path = join(directory, 'profile.json');

  await writeFile(path, '{not json');
  await assert.rejects(loadProfile(path), (error) => error instanceof ProfileError && /not valid JSON/.test(error.message));

  await writeFile(path, '[]');
  await assert.rejects(loadProfile(path), /not an object/);

  await writeFile(path, JSON.stringify({ ...baseProfile(), email: 'broken' }));
  await assert.rejects(loadProfile(path), (error) => error instanceof ProfileError && /valid email/.test(error.message));

  await assert.rejects(saveProfile(path, { ...baseProfile(), email: 'broken' }), ProfileError);
  assert.match(await readFile(path, 'utf8'), /broken/);
});

test('profileSummary omits blank optional fields', () => {
  const summary = profileSummary(baseProfile({ linkedin: '' }));
  assert.match(summary, /First name: Dana/);
  assert.match(summary, /Email: dana@example.com/);
  assert.doesNotMatch(summary, /LinkedIn/);
  assert.match(profileSummary(null), /No application profile saved/);
});

test('ProfileWizard walks all fields, keeps current values, and retries invalid answers', async (t) => {
  const wizard = new ProfileWizard({ firstName: 'Dana', email: 'old@example.com' });
  assert.match(wizard.prompt(), /First name/);
  assert.match(wizard.prompt(), /current: Dana/);

  let result = await wizard.handle('-');
  assert.equal(result.done, false);
  assert.match(result.prompt, /Last name/);

  result = await wizard.handle('Levi');
  assert.match(result.prompt, /Email/);

  result = await wizard.handle('not-an-email');
  assert.equal(result.done, false);
  assert.match(result.prompt, /valid email/);

  result = await wizard.handle('dana@example.com');
  assert.match(result.prompt, /Phone/);

  result = await wizard.handle('+972 50 123 4567');
  assert.match(result.prompt, /City/);
  result = await wizard.handle('Tel Aviv');
  assert.match(result.prompt, /Country/);
  result = await wizard.handle('Israel');
  assert.match(result.prompt, /LinkedIn/);

  result = await wizard.handle('/skip');
  assert.equal(result.done, true);
  assert.deepEqual(result.profile, {
    firstName: 'Dana', lastName: 'Levi', email: 'dana@example.com',
    phone: '+972 50 123 4567', city: 'Tel Aviv', country: 'Israel', linkedin: '',
  });
});

test('ProfileWizard refuses to skip required fields or keep missing values', async () => {
  const wizard = new ProfileWizard();
  let result = await wizard.handle('/skip');
  assert.equal(result.done, false);
  assert.match(result.prompt, /First name is required/);

  result = await wizard.handle('-');
  assert.equal(result.done, false);
  assert.match(result.prompt, /First name is required/);

  result = await wizard.handle('');
  assert.equal(result.done, false);
  assert.match(result.prompt, /Send a value/);
});
