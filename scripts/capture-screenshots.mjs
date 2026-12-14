// Regenerates docs/screenshots/*.png from SYNTHETIC data only (a fictional candidate and invented companies).
// Never reads your real data: it builds a throw-away data folder, points the app at it, and deletes it.
//   node scripts/capture-screenshots.mjs        (needs cv-preview/node_modules and job-hub/.venv)
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const { openMemory } = await import(pathToFileURL(join(root, 'packages/core/memory/index.js')));
const { openStudio } = await import(pathToFileURL(join(root, 'packages/core/apps/index.js')));
const { chromium } = await import(pathToFileURL(join(root, 'cv-preview/node_modules/playwright/index.mjs')));

const data = mkdtempSync(join(tmpdir(), 'cv-studio-shots-'));
const out = join(root, 'docs', 'screenshots');
mkdirSync(out, { recursive: true });
const port = Number(process.env.CV_STUDIO_PORT) || 4180;
let server;
const resumeRoot = join(root, 'agent', 'resumes');
const created = [];

// The app reads resume folders from agent/resumes only. Refuse to run next to real resumes, and remove every
// folder this script made, so it can never read, change or delete personal data.
const existing = existsSync(resumeRoot) ? readdirSync(resumeRoot).filter((name) => name !== '.gitkeep') : [];
if (existing.length) {
  rmSync(data, { recursive: true, force: true });
  throw new Error('agent/resumes has real resumes. Run this in a fresh clone, never next to your own data.');
}

try {
  // 1. Career memory: the fictional candidate used by the evals.
  const memory = openMemory({ path: join(data, 'memory.sqlite3') });
  const changes = JSON.parse(readFileSync(join(root, 'evals/fixtures/memory.json'), 'utf8')).changes;
  const proposal = memory.propose(changes, { actor: 'screenshots' });
  if (!proposal.ok) throw new Error(`Fixture rejected: ${JSON.stringify(proposal.errors)}`);
  memory.commit(proposal.id, { actor: 'screenshots' });
  memory.close();

  // 2. Studio database, then invented jobs tracked into it, then a resume version per application.
  const studio = openStudio({ path: join(data, 'studio.sqlite3') });
  studio.close();
  const python = join(root, 'job-hub', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  execFileSync(python, [join(root, 'scripts/screenshots/seed_jobs.py'), join(data, 'jobs.sqlite3'), join(data, 'studio.sqlite3')], { stdio: 'inherit' });
  const again = openStudio({ path: join(data, 'studio.sqlite3') });
  for (const app of again.listApplications()) {
    const slug = `${app.company}-${app.role}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-$/, '');
    again.ensureApplication({ job_identity: app.job_identity, slug, company: app.company, role: app.role });
    const dir = join(resumeRoot, slug, 'v1');
    mkdirSync(dir, { recursive: true });
    created.push(join(resumeRoot, slug));
    writeFileSync(join(dir, 'resume.md'), readFileSync(join(root, 'cv-preview/src/example.md'), 'utf8'));
    writeFileSync(join(dir, 'gaps.md'), '# Gaps\n\nSynthetic example.\n');
    again.addVersion(app.id, { version: 1, resume_path: `${slug}/v1/resume.md`, gaps_path: `${slug}/v1/gaps.md`, engine: 'opencode' });
  }
  again.close();

  // 3. The app, pointed at the synthetic folder.
  server = spawn(process.execPath, [join(root, 'scripts/preview.mjs')], {
    cwd: join(root, 'cv-preview'),
    env: { ...process.env, CV_STUDIO_DATA: data, JOBHUB_DATABASE: join(data, 'jobs.sqlite3'), JOBHUB_RESUMES: resumeRoot, CV_STUDIO_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((ready, reject) => {
    server.stdout.on('data', (chunk) => String(chunk).includes('http://') && ready());
    server.once('exit', (code) => reject(new Error(`Server exited (${code})`)));
  });

  // 4. One screenshot per tab.
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${port}/`);
  const shot = async (name) => { await page.waitForTimeout(1200); await page.screenshot({ path: join(out, `${name}.png`) }); console.log('wrote', name); };

  await page.locator('#editor-help').click();
  await page.locator('#load-example').click();
  await shot('cv-editor');
  await page.locator('#open-inventory').click();
  await page.waitForTimeout(4000); // let the force layout settle
  await shot('inventory-graph');
  await page.locator('#job-search-tab').click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(out, 'job-search-funnel.png') });
  await page.locator('summary', { hasText: 'Search settings and saved jobs' }).click();
  await page.locator('summary', { hasText: 'Search settings and saved jobs' }).evaluate((el) => el.scrollIntoView());
  await shot('job-search-saved');
  await page.locator('#resume-tracker-tab').click();
  await shot('my-resumes');
  await browser.close();
} finally {
  server?.kill();
  for (const folder of created) rmSync(folder, { recursive: true, force: true });
  rmSync(data, { recursive: true, force: true });
}
