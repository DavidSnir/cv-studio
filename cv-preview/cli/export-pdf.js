/* global window, document */ // used only inside page.evaluate() callbacks (browser context)
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const appRoot = fileURLToPath(new URL('../', import.meta.url));
const maxBytes = 1024 * 1024;

export async function readMarkdown(input) {
  if (!/\.(md|markdown|txt)$/i.test(input)) throw new Error('Input must be a Markdown or text file (.md, .markdown, .txt).');
  let info;
  try { info = await stat(input); }
  catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Input file not found: ${input}`);
    throw error;
  }
  if (!info.isFile()) throw new Error('Input must be a file, not a directory.');
  if (info.size > maxBytes) throw new Error('Input must be under 1 MB.');
  const bytes = await readFile(input);
  if (bytes.length > maxBytes) throw new Error('Input must be under 1 MB.');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new Error('Input must be a UTF-8 text document.'); }
  if (text.includes('\0')) throw new Error('Input must be a UTF-8 text document.');
  if (!text.trim()) throw new Error('Input document is empty.');
  return text;
}

async function checkDestination(output, overwrite) {
  if (extname(output).toLowerCase() !== '.pdf') throw new Error('Output must have a .pdf extension.');
  try {
    const info = await lstat(output);
    if (info.isDirectory()) throw new Error('Output is a directory; choose a PDF filename.');
    if (!overwrite) throw new Error(`Output already exists: ${output}. Use --overwrite to replace it.`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export async function bundleRenderer() {
  // Build in memory from trusted application code. Markdown never becomes source code.
  const { build } = await import('vite');
  const result = await build({
    configFile: false,
    root: appRoot,
    publicDir: false,
    logLevel: 'silent',
    build: {
      write: false,
      emptyOutDir: false,
      lib: {
        entry: join(appRoot, 'src', 'pdf-entry.js'),
        name: 'CVRenderer',
        formats: ['iife'],
        fileName: 'cv-renderer',
      },
    },
  });
  const files = (Array.isArray(result) ? result : [result]).flatMap((entry) => entry.output);
  return {
    script: files.filter((file) => file.type === 'chunk').map((file) => file.code).join('\n'),
    css: files.filter((file) => file.type === 'asset' && file.fileName.endsWith('.css')).map((file) => typeof file.source === 'string' ? file.source : Buffer.from(file.source).toString('utf8')).join('\n'),
  };
}

export async function launchBrowser(choice) {
  const { chromium } = await import('playwright');
  const choices = choice === 'auto' ? ['edge', 'chrome', 'chromium'] : [choice];
  for (const name of choices) {
    try {
      const browser = await chromium.launch({
        headless: true,
        ...(name === 'chromium' ? {} : { channel: name === 'edge' ? 'msedge' : 'chrome' }),
      });
      return { browser, name };
    } catch {
      // Auto mode tries installed browsers before requiring a separate Chromium download.
    }
  }
  throw new Error(`Could not launch ${choice === 'auto' ? 'Edge, Chrome, or bundled Chromium' : choice}. Install Edge/Chrome, or run "npx playwright install chromium" in cv-preview and use --browser chromium.`);
}

async function writePdf(output, pdf, overwrite) {
  await mkdir(dirname(output), { recursive: true });
  const temporary = join(dirname(output), `.cv-pdf-${randomUUID()}.tmp`);
  let created = false;
  try {
    const file = await open(temporary, 'wx');
    created = true;
    try {
      await file.writeFile(pdf);
      await file.sync();
    } finally {
      await file.close();
    }
    if (overwrite) await rename(temporary, output);
    else await copyFile(temporary, output, constants.COPYFILE_EXCL);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Output already exists: ${output}. Use --overwrite to replace it.`);
    throw error;
  } finally {
    if (created) await unlink(temporary).catch(() => {});
  }
}

export async function exportPdf({ input, output, style = 'editorial', spacing = 'standard', browser = 'auto', overwrite = false }) {
  if (!input || !output) throw new Error('Provide an input file and --output PDF path.');
  if (!['editorial', 'modern'].includes(style)) throw new Error('Style must be editorial or modern.');
  if (!['standard', 'compact'].includes(spacing)) throw new Error('Spacing must be standard or compact.');
  if (!['auto', 'edge', 'chrome', 'chromium'].includes(browser)) throw new Error('Browser must be auto, edge, chrome, or chromium.');
  input = resolve(input);
  output = resolve(output);
  const markdown = await readMarkdown(input);
  await checkDestination(output, overwrite);
  const renderer = await bundleRenderer();
  const launched = await launchBrowser(browser);
  let pdf;
  try {
    const page = await launched.browser.newPage();
    page.setDefaultTimeout(15_000);
    // No server, external assets, or network access are needed for document conversion.
    await page.route('**/*', (route) => route.abort());
    await page.setContent(`<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'none'; font-src 'none'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"></head><body><article id="resume" class="resume" aria-label="Rendered CV"></article></body></html>`);
    await page.addStyleTag({ content: renderer.css });
    await page.addScriptTag({ content: renderer.script });
    await page.evaluate(({ markdown, style, spacing }) => {
      window.CVRenderer.renderCV(markdown, { style, spacing });
    }, { markdown, style, spacing });
    await page.emulateMedia({ media: 'print' });
    await page.evaluate(() => document.fonts.ready);
    pdf = await page.pdf({
      preferCSSPageSize: true,
      printBackground: true,
      displayHeaderFooter: false,
      scale: 1,
      tagged: true,
      outline: true,
      timeout: 30_000,
    });
  } finally {
    await launched.browser.close();
  }
  await writePdf(output, pdf, overwrite);
  return { input, output, bytes: pdf.length, style, spacing, browser: launched.name };
}
