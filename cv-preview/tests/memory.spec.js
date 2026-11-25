import { test, expect } from '@playwright/test';
import { rm } from 'node:fs/promises';
import { openMemory } from '@cv-studio/core/memory';
import { memoryDataDir } from './memory-e2e-dirs.js';
import { seedMemory } from './memory-fixture.js';

// These tests share one dev server and one synthetic database, which each test deletes and reseeds,
// so they run one at a time (other spec files use a different server and are unaffected).
test.describe.configure({ mode: 'serial' });
test.use({ baseURL: 'http://127.0.0.1:4174' });

const databasePath = `${memoryDataDir}/memory.sqlite3`;

function readMemory(work) {
  const memory = openMemory({ path: databasePath });
  try { return work(memory); } finally { memory.close(); }
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await rm(memoryDataDir, { recursive: true, force: true });
  seedMemory(databasePath);
});

test.afterAll(async () => { await rm(memoryDataDir, { recursive: true, force: true }); });

async function open(page, status = '3 entries · 2 connections') {
  await page.goto('/');
  await page.getByRole('tab', { name: 'Inventory graph', exact: true }).click();
  await expect(page.locator('#inventory-status')).toContainText(status);
}

async function selectEntry(page) {
  await page.getByRole('button', { name: 'Engineer (acme-corp)', exact: true }).click();
  await expect(page.locator('#memory-detail')).toContainText('Cut report time');
}

test('graph comes from the database with typed links, a legend per type, and a profile-free view', async ({ page }) => {
  await open(page);
  await expect(page.locator('#inventory-badge')).toHaveText('Career memory · edits need your approval');
  await expect(page.locator('.inventory-edge.done_during')).toHaveCount(1);
  await expect(page.locator('.inventory-edge.demonstrates')).toHaveCount(1);
  await expect(page.locator('.inventory-edge.demonstrates')).toHaveAttribute('marker-end', 'url(#inventory-arrow-demonstrates)');
  await expect(page.locator('#inventory-link-legend .legend-item')).toHaveText(['Done during', 'Part of', 'Demonstrates', 'Follow-up of', 'Related']);
  await expect(page.locator('.inventory-node[data-id="secret-project"]')).toHaveCount(0);
  await expect(page.locator('.inventory-node[data-id="profile"]')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('test.person@example.invalid');
  await page.getByLabel('Show private entries').check();
  await expect(page.locator('.inventory-node')).toHaveCount(4);
  await page.getByLabel('Show private entries').uncheck();
  await expect(page.locator('#memory-editor-note')).toContainText('approve it before anything is saved');
  await selectEntry(page);
  await expect(page.locator('#memory-detail')).toContainText('Built the nightly report pipeline');
  await expect(page.locator('#memory-detail')).not.toContainText('must-not-leave');
  await expect(page.locator('#memory-detail')).toContainText('Done during');
  await expect(page.locator('#memory-preferences')).toContainText('Use plain wording');
});

test('editing a fact shows the diff, and only Approve saves it', async ({ page }) => {
  await open(page);
  await selectEntry(page);
  const edit = page.getByRole('button', { name: 'Edit fact acme-corp.f2', exact: true });
  await edit.click();
  await expect(page.getByLabel('Text', { exact: true })).toBeFocused();
  await page.getByLabel('Text', { exact: true }).fill('Cut report time by half');
  await page.getByRole('button', { name: 'Review change', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Review this change' });
  await expect(dialog).toBeVisible();
  await expect(page.locator('#memory-diff')).toContainText('Cut report time by half');
  await expect(page.locator('#memory-diff')).toBeFocused();
  // Proposing never changes memory.
  expect(readMemory((memory) => memory.get('acme-corp.f2').record.text)).toBe('Cut report time');
  // Tab never reaches the page behind the modal dialog (it may leave the document for browser UI).
  for (let press = 0; press < 5; press += 1) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement === document.body || document.activeElement.closest('dialog')?.id === 'memory-confirm')).toBe(true);
  }
  await page.locator('#memory-diff').focus();
  await dialog.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#memory-message')).toHaveText('Saved 1 change to memory.');
  await expect(page.locator('#memory-detail')).toContainText('Cut report time by half');
  await expect(page.locator('#memory-editor-heading')).toBeFocused();
  expect(readMemory((memory) => memory.get('acme-corp.f2').record.text)).toBe('Cut report time by half');
  expect(readMemory((memory) => memory.history({ limit: 1 })[0].actor)).toBe('cv-preview');
});

test('adding an entry and a link updates the graph', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Add entry', exact: true }).click();
  await page.getByLabel('Category', { exact: true }).fill('project');
  await page.getByLabel('Title', { exact: true }).fill('Side Project');
  await page.getByRole('button', { name: 'Review change', exact: true }).click();
  await expect(page.locator('#memory-diff')).toContainText('Side Project');
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.locator('#inventory-status')).toContainText('4 entries · 2 connections');

  await page.getByRole('button', { name: 'Add link', exact: true }).first().click();
  await page.getByLabel('From', { exact: true }).selectOption('side-project');
  await page.getByLabel('To', { exact: true }).selectOption('acme-corp');
  await page.getByLabel('Link type', { exact: true }).selectOption('part_of');
  await page.getByRole('button', { name: 'Review change', exact: true }).click();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.locator('#inventory-status')).toContainText('4 entries · 3 connections');
  await expect(page.locator('.inventory-edge.part_of')).toHaveCount(1);
});

test('Discard and Escape leave memory unchanged and return focus', async ({ page }) => {
  await open(page);
  await selectEntry(page);
  const edit = page.getByRole('button', { name: 'Edit fact acme-corp.f2', exact: true });
  const before = readMemory((memory) => memory.history({ limit: 1000 }).length);
  for (const close of ['Discard', 'Escape']) {
    await edit.click();
    await page.getByLabel('Text', { exact: true }).fill(`Changed by ${close}`);
    await page.getByRole('button', { name: 'Review change', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Review this change' })).toBeVisible();
    if (close === 'Escape') await page.keyboard.press('Escape');
    else await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('#memory-message')).toHaveText('');
    await expect(edit).toBeFocused();
    expect(readMemory((memory) => memory.get('acme-corp.f2').record.text)).toBe('Cut report time');
    expect(readMemory((memory) => memory.history({ limit: 1000 }).length)).toBe(before);
  }
  await expect(page.locator('#memory-detail')).toContainText('Cut report time');
  // Both proposals were closed rather than left open.
  expect(readMemory((memory) => memory.validate().errors)).toEqual([]);
});

test('a rejected proposal shows its errors next to the form and opens no dialog', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Add entry', exact: true }).click();
  await page.getByLabel('Category', { exact: true }).fill('project');
  await page.getByLabel('Title', { exact: true }).fill('Bad dates');
  await page.getByLabel('Start date', { exact: true }).fill('soon');
  await page.getByRole('button', { name: 'Review change', exact: true }).click();
  await expect(page.locator('#memory-form-error')).not.toBeEmpty();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('#memory-form')).toBeVisible();
  // Invalid extra JSON is caught before anything is sent.
  await page.getByLabel('Extra fields (JSON)', { exact: true }).fill('[1]');
  await page.getByRole('button', { name: 'Review change', exact: true }).click();
  await expect(page.locator('#memory-form-error')).toContainText('JSON object');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.locator('#memory-form')).toBeHidden();
  expect(readMemory((memory) => memory.search('Bad dates').length)).toBe(0);
});

test('a stale proposal cannot be approved', async ({ page }) => {
  await open(page);
  await selectEntry(page);
  await page.getByRole('button', { name: 'Edit fact acme-corp.f2', exact: true }).click();
  await page.getByLabel('Text', { exact: true }).fill('Edited in the browser');
  await page.getByRole('button', { name: 'Review change', exact: true }).click();
  await expect(page.locator('#memory-diff')).toBeVisible();
  // Memory changes elsewhere (for example from the CLI) while the dialog is open.
  readMemory((memory) => {
    const other = memory.propose([{ op: 'upsert_preference', preference: { id: 'short-bullets', rule: 'Keep bullets short', scope: 'style', active: true } }], { actor: 'test-cli' });
    memory.commit(other.id, { actor: 'test-cli' });
  });
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.locator('#memory-confirm-error')).toContainText('Memory changed');
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Discard', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  expect(readMemory((memory) => memory.get('acme-corp.f2').record.text)).toBe('Cut report time');
});

test('deleting a fact and removing a link go through the same review', async ({ page }) => {
  await open(page);
  await selectEntry(page);
  await page.getByRole('button', { name: 'Delete fact acme-corp.f1', exact: true }).click();
  await expect(page.locator('#memory-diff')).toContainText('acme-corp.f1');
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.locator('#memory-detail')).not.toContainText('Built the nightly report pipeline');
  await page.getByRole('button', { name: /^Remove Done during link/ }).click();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.locator('#inventory-status')).toContainText('3 entries · 1 connections');
});

test('without a database the editor says memory is not imported yet and the YAML legend shows', async ({ page }) => {
  // The YAML reader is mocked: this test must never read the real inventory folder.
  await page.route('**/__cv-preview/inventory', (route) => route.fulfill({ json: {
    nodes: [{ id: 'yaml-example', label: 'From YAML', category: 'projects', file: 'projects.yaml', entry: { id: 'yaml-example', title: 'From YAML' } }],
    edges: [], issues: [],
  } }));
  await rm(memoryDataDir, { recursive: true, force: true });
  await open(page, '1 entries');
  await expect(page.locator('#memory-editor-note')).toContainText('Memory is not imported yet');
  await expect(page.locator('#memory-editor-controls')).toBeHidden();
  await expect(page.locator('#inventory-badge')).toHaveText('Read-only · force-directed graph');
  await expect(page.locator('#inventory-link-legend .legend-item')).toHaveText(['Association', 'Evidence reference']);
  await expect(page.getByRole('button', { name: 'Add entry' })).toBeHidden();
});

test('reading the real endpoint without a database falls back and never creates one', async ({ page }) => {
  await rm(memoryDataDir, { recursive: true, force: true });
  // Only the memory endpoints are exercised; the YAML folder is not read.
  const response = await page.request.post('/__cv-preview/memory/propose', {
    headers: { 'X-CV-Studio': 'memory', Origin: 'http://127.0.0.1:4174' },
    data: { changes: [{ op: 'delete_fact', id: 'x.f1' }] },
  });
  expect(response.status()).toBe(409);
  const { existsSync } = await import('node:fs');
  expect(existsSync(databasePath)).toBe(false);
});

test('overlapping proposals never replace the review on screen', async ({ page }) => {
  await open(page);
  await selectEntry(page);
  const before = readMemory((memory) => memory.history({ limit: 1000 }).length);
  // A double click starts two proposals; only one review may appear and approving it saves one change.
  await page.getByRole('button', { name: 'Delete fact acme-corp.f1', exact: true }).dblclick();
  await expect(page.getByRole('dialog', { name: 'Review this change' })).toBeVisible();
  await expect(page.locator('#memory-diff')).toContainText('acme-corp.f1');
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.locator('#memory-message')).toHaveText('Saved 1 change to memory.');
  expect(readMemory((memory) => memory.history({ limit: 1000 }).length)).toBe(before + 1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
