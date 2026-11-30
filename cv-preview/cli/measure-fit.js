/* global window, document, getComputedStyle */ // used only inside page.evaluate() callbacks (browser context)
import { resolve } from 'node:path';
import { bundleRenderer, launchBrowser, readMarkdown } from './export-pdf.js';

const PAGE_CONTENT_MM = 297 - 2 * 16; // A4 height minus the @page margin in styles.css
const CONTENT_WIDTH_MM = 210 - 2 * 16;
const MM = 96 / 25.4;

export async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

// Renders Markdown with the shared CV renderer in print mode and reports how far it is from one A4 page.
export async function measureFit({ input, markdown, style = 'editorial', spacing = 'standard', browser = 'auto' }) {
  if (markdown === undefined) {
    if (!input) throw new Error('Provide a Markdown file or --stdin.');
    markdown = await readMarkdown(resolve(input));
  } else if (!markdown.trim()) {
    throw new Error('Input document is empty.');
  }
  if (!['editorial', 'modern'].includes(style)) throw new Error('Style must be editorial or modern.');
  if (!['standard', 'compact'].includes(spacing)) throw new Error('Spacing must be standard or compact.');
  const renderer = await bundleRenderer();
  const launched = await launchBrowser(browser);
  try {
    const page = await launched.browser.newPage();
    page.setDefaultTimeout(15_000);
    await page.route('**/*', (route) => route.abort());
    await page.setViewportSize({ width: Math.round(CONTENT_WIDTH_MM * MM), height: 1200 });
    await page.setContent(`<!doctype html><html lang="en"><head><meta charset="UTF-8"></head><body><article id="resume" class="resume" aria-label="Rendered CV"></article></body></html>`);
    await page.addStyleTag({ content: renderer.css });
    await page.addScriptTag({ content: renderer.script });
    await page.evaluate(({ markdown, style, spacing }) => window.CVRenderer.renderCV(markdown, { style, spacing }), { markdown, style, spacing });
    await page.emulateMedia({ media: 'print' });
    await page.evaluate(() => document.fonts.ready);
    const dom = await page.evaluate(() => {
      const resume = document.querySelector('#resume');
      const top = resume.getBoundingClientRect().top;
      const body = resume.querySelector('li, p');
      let lineHeight = 14;
      if (body) {
        const cs = getComputedStyle(body);
        lineHeight = cs.lineHeight === 'normal' ? parseFloat(cs.fontSize) * 1.2 : parseFloat(cs.lineHeight);
      }
      const sections = [];
      let current = { title: '(header)', start: 0 };
      for (const child of resume.children) {
        if (child.tagName === 'H2') {
          const start = child.getBoundingClientRect().top - top;
          current.end = start;
          sections.push(current);
          current = { title: child.textContent.trim(), start };
        }
      }
      current.end = resume.scrollHeight;
      sections.push(current);
      return {
        height: resume.scrollHeight,
        lineHeight,
        words: (resume.innerText.match(/\S+/g) || []).length,
        sections: sections.map((s) => ({ title: s.title, height: Math.max(0, s.end - s.start) })),
      };
    });
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true, timeout: 30_000 });
    const pages = (pdf.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
    const heightMm = dom.height / MM;
    const overflowMm = heightMm - PAGE_CONTENT_MM;
    const lineMm = dom.lineHeight / MM;
    const lines = Math.ceil(Math.max(0, overflowMm) / lineMm);
    const r1 = (n) => Math.round(n * 10) / 10;
    return {
      fits: pages === 1,
      pages,
      pageContentMm: PAGE_CONTENT_MM,
      contentMm: r1(heightMm),
      // Positive = over one page; negative = free space left on the page.
      overflowMm: r1(overflowMm),
      overflowPercent: r1((overflowMm / PAGE_CONTENT_MM) * 100),
      overflowLines: lines,
      freeLines: overflowMm < 0 ? Math.floor(-overflowMm / lineMm) : 0,
      words: dom.words,
      sections: dom.sections.map((s) => ({ title: s.title, mm: r1(s.height / MM), lines: Math.round(s.height / dom.lineHeight) })),
      style,
      spacing,
      browser: launched.name,
      note:
        pages === 1
          ? 'Fits on one A4 page.'
          : `Over one page by about ${lines} body line(s) (${r1(overflowMm)} mm). Cut at least that much, ideally from the lowest-value bullets of the largest sections.`,
    };
  } finally {
    await launched.browser.close();
  }
}
