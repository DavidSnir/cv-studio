import { test, expect } from '@playwright/test';

const nodes = [
  { id: 'experience-example', label: 'Example role', category: 'experience', file: 'experience.yaml', entry: { id: 'experience-example', title: 'Example role', contributions: ['Coordinated a fictional workflow.'] } },
  { id: 'project-example', label: 'Scheduling tool', category: 'projects', file: 'projects.yaml', entry: { id: 'project-example', title: 'Scheduling tool', tools: ['Python'], related_ids: ['experience-example'], sources: [{ reference: 'https://example.invalid/private-source' }] } },
  { id: 'skill-example', label: 'Python', category: 'skills', file: 'skills.yaml', entry: { id: 'skill-example', name: 'Python', evidence_ids: ['project-example'] } },
  { id: 'award-example', label: 'Fictional award', category: 'awards', file: 'awards.yaml', entry: { id: 'award-example', name: 'Fictional award' } },
  { id: 'private-example', label: 'Private example', category: 'projects', file: 'projects.yaml', entry: { id: 'private-example', title: 'Private example', visibility: 'private' } },
];
const edges = [
  { source: 'project-example', target: 'experience-example', kind: 'related_ids' },
  { source: 'skill-example', target: 'project-example', kind: 'evidence_ids' },
  { source: 'project-example', target: 'private-example', kind: 'related_ids' },
];

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // Inventory tests must never read the real user's files.
  await page.route('**/__cv-preview/inventory', (route) => route.fulfill({ json: { nodes, edges, issues: [] } }));
});

async function open(page) {
  await page.getByRole('tab', { name: 'Inventory graph', exact: true }).click();
  await expect(page.locator('#inventory-status')).toContainText('4 entries · 2 connections');
}

test('uses an in-app tab, loads only on request, and preserves both workspaces', async ({ page }) => {
  let reads = 0;
  page.on('request', (request) => { if (request.url().endsWith('/__cv-preview/inventory')) reads += 1; });
  await page.goto('/');
  await expect(page.getByRole('tab', { name: 'Job Hub', exact: true })).toHaveCount(0);
  await page.getByLabel('Resume Markdown', { exact: true }).fill('# Unsaved Example');
  expect(reads).toBe(0);
  await open(page);
  await expect(page.getByRole('tab', { name: 'Inventory graph', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#inventory-browser')).toHaveAttribute('role', 'tabpanel');
  await expect(page.locator('#editor-workspace')).not.toBeVisible();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  expect(reads).toBe(1);
  await expect(page.locator('.inventory-edge.related_ids')).toHaveCount(1);
  await expect(page.locator('.inventory-edge.evidence_ids')).toHaveCount(1);
  await expect(page.locator('.inventory-edge.evidence_ids')).toHaveAttribute('marker-end', 'url(#inventory-arrow-evidence_ids)');
  await expect(page.locator('.inventory-node[data-id="private-example"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Scheduling tool (project-example)', exact: true }).click();
  await expect(page.locator('#inventory-details')).toContainText('Python');
  await expect(page.locator('#inventory-details')).not.toContainText('private-source');
  await page.locator('#inventory-details').getByRole('button', { name: 'Evidence reference from ← Python' }).click();
  await expect(page.locator('#inventory-details h3')).toHaveText('Python');
  await page.getByRole('tab', { name: 'CV editor', exact: true }).click();
  await expect(page.getByLabel('Resume Markdown', { exact: true })).toHaveText('# Unsaved Example');
  await expect(page.locator('#edit-state')).toHaveText('Unsaved edits');
  await expect(page.locator('#inventory-browser')).not.toBeVisible();
  await page.getByRole('tab', { name: 'CV editor', exact: true }).press('ArrowRight');
  await expect(page.locator('#inventory-browser')).toBeVisible();
  await expect(page.locator('#inventory-details h3')).toHaveText('Python');
  expect(reads).toBe(1);
});

test('search shows matches and neighbors, private entries are opt-in, keyboard selects dots', async ({ page }) => {
  await page.goto('/');
  await open(page);
  await page.getByLabel('Find an entry').fill('skill-example');
  await expect(page.locator('.inventory-node')).toHaveCount(2);
  await expect(page.locator('#inventory-status')).toContainText('1 search matches');
  const python = page.getByRole('button', { name: 'Python (skill-example)', exact: true });
  await python.focus();
  await python.press('Enter');
  await expect(page.locator('#inventory-details h3')).toHaveText('Python');
  await page.getByLabel('Find an entry').fill('');
  await page.getByLabel('Show private entries').check();
  await expect(page.locator('.inventory-node')).toHaveCount(5);
  await expect(page.locator('.inventory-edge')).toHaveCount(3);
  await page.getByRole('button', { name: 'Private example (private-example)', exact: true }).click();
  await expect(page.locator('#inventory-details')).toContainText('Private');
  await page.getByLabel('Show private entries').uncheck();
  await expect(page.locator('#inventory-details')).not.toContainText('Private example');
  await page.getByLabel('Find an entry').fill('nothing-matches');
  await expect(page.locator('#inventory-status')).toContainText('0 entries');
  await expect(page.locator('.inventory-empty')).toHaveText('No entries match this view.');
});

test('zoom, pan, fit, and narrow layout work; graph is excluded from print', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await open(page);
  const graph = page.locator('#inventory-graph');
  const initial = await graph.getAttribute('viewBox');
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  const zoomed = await graph.getAttribute('viewBox');
  expect(zoomed).not.toBe(initial);
  const rect = await graph.boundingBox();
  await page.mouse.move(rect.x + 100, rect.y + 150);
  await page.mouse.down();
  await page.mouse.move(rect.x + 150, rect.y + 200, { steps: 5 });
  await page.mouse.up();
  expect(await graph.getAttribute('viewBox')).not.toBe(zoomed);
  await page.getByRole('button', { name: 'Fit graph', exact: true }).click();
  await expect(graph).toHaveAttribute('viewBox', initial);
  expect(await page.locator('#inventory-browser').evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1)).toBe(true);
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('#inventory-browser')).toHaveCSS('display', 'none');
  await expect(page.locator('#editor-workspace')).toHaveCSS('display', 'block');
});

test('dragging a dot moves connected dots dynamically, wheel zooms, and hidden simulations stop', async ({ page }) => {
  await page.goto('/');
  await open(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const node = page.locator('.inventory-node[data-id="project-example"]');
  const neighbor = page.locator('.inventory-node[data-id="skill-example"]');
  const before = await node.getAttribute('transform');
  const neighborBefore = await neighbor.getAttribute('transform');
  const camera = await page.locator('#inventory-graph').getAttribute('viewBox');
  const dot = await node.locator('circle').boundingBox();
  await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
  await page.mouse.down();
  await page.mouse.move(dot.x + 130, dot.y + 70, { steps: 12 });
  await expect(node).not.toHaveAttribute('transform', before);
  await expect(neighbor).not.toHaveAttribute('transform', neighborBefore);
  await page.mouse.up();
  await expect(page.locator('#inventory-graph')).toHaveAttribute('viewBox', camera);
  await page.mouse.wheel(0, -100);
  await expect(page.locator('#inventory-graph')).not.toHaveAttribute('viewBox', camera);
  await page.getByRole('tab', { name: 'CV editor', exact: true }).click();
  const paused = await node.getAttribute('transform');
  await page.getByLabel('Resume Markdown', { exact: true }).fill('# Still editable');
  await expect(node).toHaveAttribute('transform', paused);
  await page.getByRole('tab', { name: 'Inventory graph', exact: true }).click();
  await expect(node).not.toHaveAttribute('transform', paused);
});

test('reports structural issues and treats hostile inventory text as data without external requests', async ({ page }) => {
  const external = [];
  page.on('request', (request) => { if (!request.url().startsWith('http://127.0.0.1:4173')) external.push(request.url()); });
  await page.route('**/__cv-preview/inventory', (route) => route.fulfill({ json: {
    nodes: [{ ...nodes[0], label: '<img src="https://example.invalid/pixel">', entry: { ...nodes[0].entry, context: '<script>window.compromised=true</script>' } }],
    edges: [], issues: ['broken.yaml: invalid YAML; file not shown.'],
  } }));
  await page.goto('/');
  await page.getByRole('tab', { name: 'Inventory graph', exact: true }).click();
  await expect(page.locator('#inventory-status')).toContainText('1 inventory issues');
  await page.locator('#inventory-issues summary').click();
  await expect(page.locator('#inventory-issues')).toContainText('broken.yaml');
  await page.locator('.inventory-node').click();
  await expect(page.locator('#inventory-details')).toContainText('<script>window.compromised=true</script>');
  await expect(page.locator('#inventory-browser img, #inventory-browser script')).toHaveCount(0);
  expect(await page.evaluate(() => window.compromised)).toBeUndefined();
  expect(external).toEqual([]);
});

test('load failures clear stale data and allow a retry; empty inventories remain explicit', async ({ page }) => {
  await page.goto('/');
  await open(page);
  await page.route('**/__cv-preview/inventory', (route) => route.fulfill({ status: 500, json: { error: 'Inventory unavailable.' } }));
  await page.getByRole('button', { name: 'Reload inventory', exact: true }).click();
  await expect(page.locator('#inventory-status')).toHaveText('Inventory unavailable.');
  await expect(page.locator('.inventory-node')).toHaveCount(0);
  await page.route('**/__cv-preview/inventory', (route) => route.fulfill({ json: { nodes: [], edges: [], issues: [] } }));
  await page.getByRole('button', { name: 'Reload inventory', exact: true }).click();
  await expect(page.locator('#inventory-status')).toContainText('0 entries');
  await expect(page.locator('.inventory-empty')).toHaveText('No readable inventory entries yet.');
});
