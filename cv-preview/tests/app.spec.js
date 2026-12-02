import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  // Never use personal resumes as development fixtures.
  await page.route('**/__cv-preview/jobs/**', (route) => route.fulfill({ status: 503, json: { error: 'No backend in this test' } }));
  await page.route('**/__cv-preview/resumes?*', (route) => route.fulfill({
    json: { kind: 'directory', path: '', entries: [] },
  }));
});

async function browseOtherFiles(page) {
  await page.getByRole('button', { name: 'Open Markdown', exact: true }).click();
  await page.getByRole('button', { name: 'Browse other files', exact: true }).click();
}

async function loadExample(page) {
  await page.locator('.markdown-help > summary').click();
  await page.getByRole('button', { name: 'Load fictional example' }).click();
  await expect(page.locator('#resume h1')).toHaveText('Alex Morgan');
}

async function mockWritableFile(page, mode = 'success') {
  await page.addInitScript((saveMode) => {
    window.nativeDisk = '# Native Example';
    window.permissionRequests = [];
    window.saveAborted = false;
    window.showOpenFilePicker = async () => [{
      name: 'native.md',
      kind: 'file',
      getFile: async () => new File([window.nativeDisk], 'native.md', { type: 'text/markdown' }),
      requestPermission: async (options) => {
        window.permissionRequests.push(options);
        return saveMode === 'denied' ? 'denied' : 'granted';
      },
      createWritable: async () => {
        let pending;
        return {
          write: async (text) => { pending = text; },
          close: async () => {
            if (saveMode === 'failed') throw new Error('Disk is full');
            window.nativeDisk = pending;
          },
          abort: async () => { window.saveAborted = true; },
        };
      },
    }];
  }, mode);
}

test('starts empty with a CV chooser and updates the preview as you type', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Choose a CV to get started.' })).toBeVisible();
  await expect(page.locator('#resume h1')).toHaveCount(0);
  await expect(page.locator('#markdown-input .cm-placeholder')).toBeVisible();
  await expect(page.locator('#file-name')).toHaveText('No CV selected');
  await expect(page.locator('#edit-state')).toHaveText('Choose a CV');
  await expect(page.getByRole('button', { name: 'Export PDF' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Download .md' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Save as…', exact: true })).toBeDisabled();
  await page.getByLabel('Resume Markdown', { exact: true }).fill('# Taylor Example\n\n## Experience\n\n- Clear communication');
  await expect(page.locator('#resume h1')).toHaveText('Taylor Example');
  await expect(page.locator('#resume li')).toHaveText('Clear communication');
  await expect(page.locator('#edit-state')).toHaveText('Unsaved edits');
  await expect(page.locator('#word-count')).toHaveText('5 words');
  await expect(page.locator('#empty-editor')).not.toBeVisible();
});

test('opens Markdown locally and downloads edited Markdown', async ({ page }) => {
  await page.goto('/');
  await page.locator('#file-input').setInputFiles({ name: 'my-resume.md', mimeType: 'text/markdown', buffer: Buffer.from('# Local Candidate\n\n## Education\nExample course') });
  await expect(page.locator('#resume h1')).toHaveText('Local Candidate');
  await expect(page.locator('#file-name')).toHaveText('my-resume.md');
  await page.getByLabel('Resume Markdown', { exact: true }).fill('# Updated Candidate');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download .md' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('my-resume.md');
  const stream = await download.createReadStream();
  let body = '';
  for await (const chunk of stream) body += chunk.toString();
  expect(body).toBe('# Updated Candidate');
  await expect(page.locator('#edit-state')).toHaveText('Loaded locally');
});

test('treats hostile Markdown as data and never fetches embedded resources', async ({ page }) => {
  const externalRequests = [];
  page.on('request', (request) => {
    if (!request.url().startsWith('http://127.0.0.1:4173')) externalRequests.push(request.url());
  });
  await page.goto('/');
  await page.getByLabel('Resume Markdown', { exact: true }).fill(`# Safe Name

<script>window.compromised = true</script>
<img src="https://example.com/tracker" onerror="window.compromised = true">
<iframe src="https://example.com"></iframe>

![Tracking image](https://example.com/pixel)
[Bad link](javascript:alert(1))
[Relative](../private)
[Good link](https://example.com/profile)
`);
  await expect(page.locator('#resume h1')).toHaveText('Safe Name');
  await expect(page.locator('#resume img, #resume script, #resume iframe')).toHaveCount(0);
  await expect(page.locator('#resume a[href^="javascript:"]')).toHaveCount(0);
  await expect(page.locator('#resume a[href^=".."]')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Good link', exact: true })).toHaveAttribute('rel', 'noopener noreferrer');
  expect(await page.evaluate(() => window.compromised)).toBeUndefined();
  expect(externalRequests).toEqual([]);
});

test('styles, overflow notice, and empty state work', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Style', { exact: true }).selectOption('modern');
  await page.getByLabel('Spacing', { exact: true }).selectOption('compact');
  await expect(page.locator('#resume')).toHaveAttribute('data-style', 'modern');
  await expect(page.locator('#resume')).toHaveAttribute('data-density', 'compact');
  await page.getByLabel('Resume Markdown', { exact: true }).fill('# Long CV\n\n' + '- A longer example bullet with enough content to fill the document.\n'.repeat(100));
  await expect(page.locator('#page-note')).toContainText('Longer than one A4 page');
  await page.getByLabel('Resume Markdown', { exact: true }).fill('');
  await expect(page.getByRole('button', { name: 'Export PDF' })).toBeDisabled();
  await expect(page.locator('#word-count')).toHaveText('0 words');
});

const rtlSource = `# דנה לדוגמה

[dana@example.com](mailto:dana@example.com) · [GitHub](https://example.com/dana)

## ניסיון

### מפתחת תוכנה — Example Ltd

*2024–2026 · תל אביב*

- פיתוח עם JavaScript ו-Python
  - בדיקות אוטומטיות

1. עבודה בצוות

> תקשורת ושיתוף פעולה

| מיומנות | רמה |
| --- | --- |
| Python | טובה |

\`const value = 42;\`
`;

for (const name of ['דנה לדוגמה', 'سارة مثال']) {
  test(`automatically detects RTL for ${name} and returns to LTR on edits`, async ({ page }) => {
    await page.goto('/');
    const editor = page.getByLabel('Resume Markdown', { exact: true });
    await editor.fill(`# ${name}\n\n## Experience\n\n- Python ו-JavaScript`);
    await expect(page.getByLabel('Direction', { exact: true })).toHaveValue('auto');
    await expect(page.locator('#resume')).toHaveCSS('direction', 'rtl');
    await expect(editor).toHaveCSS('direction', 'rtl');
    await expect(page.locator('.app-header')).toHaveCSS('direction', 'ltr');
    await editor.fill('# English Example\n\n- English content');
    await expect(page.locator('#resume')).toHaveCSS('direction', 'ltr');
    await expect(editor).toHaveCSS('direction', 'ltr');
    await editor.fill('');
    await expect(page.locator('#resume')).toHaveCSS('direction', 'ltr');
  });
}

test('direction overrides preserve Markdown, saved state, and editor history', async ({ page }) => {
  await page.goto('/');
  const source = '# English Name\n\nתוכן בעברית\n';
  await page.locator('#file-input').setInputFiles({ name: 'rtl.md', mimeType: 'text/markdown', buffer: Buffer.from(source) });
  const editor = page.getByLabel('Resume Markdown', { exact: true });
  const direction = page.getByLabel('Direction', { exact: true });
  await direction.selectOption('rtl');
  await expect(page.locator('#resume')).toHaveCSS('direction', 'rtl');
  await expect(editor).toHaveCSS('direction', 'rtl');
  await expect(page.locator('#edit-state')).toHaveText('Loaded locally');
  await editor.press('ControlOrMeta+End');
  await editor.pressSequentially('תוספת');
  await direction.selectOption('ltr');
  await expect(editor).toHaveCSS('direction', 'ltr');
  await expect(page.locator('#resume')).toHaveCSS('direction', 'ltr');
  await editor.press('ControlOrMeta+z');
  await expect(page.locator('#edit-state')).toHaveText('Loaded locally');
  await direction.selectOption('auto');
  await expect(page.locator('#resume')).toHaveCSS('direction', 'ltr');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download .md' }).click();
  const stream = await (await downloadPromise).createReadStream();
  let downloaded = '';
  for await (const chunk of stream) downloaded += chunk.toString();
  expect(downloaded).toBe(source);
  await direction.selectOption('rtl');
  await page.locator('#file-input').setInputFiles({ name: 'next.md', mimeType: 'text/markdown', buffer: Buffer.from('# Next Example') });
  await expect(editor).toHaveCSS('direction', 'rtl');
  await expect(page.locator('#resume')).toHaveCSS('direction', 'rtl');
});

for (const style of ['editorial', 'modern']) {
  test(`RTL ${style} layout mirrors lists, quotes, and tables on screen and in print`, async ({ page }, testInfo) => {
    await page.goto('/');
    await page.getByLabel('Resume Markdown', { exact: true }).fill(rtlSource);
    await page.getByLabel('Style', { exact: true }).selectOption(style);
    await page.getByLabel('Spacing', { exact: true }).selectOption('compact');
    for (const media of ['screen', 'print']) {
      await page.emulateMedia({ media });
      await expect(page.locator('#resume')).toHaveCSS('direction', 'rtl');
      for (const selector of ['ul', 'ol']) {
        const list = page.locator(`#resume ${selector}`).first();
        await expect(list).toHaveCSS('padding-left', '0px');
        expect(await list.evaluate((element) => parseFloat(getComputedStyle(element).paddingRight))).toBeGreaterThan(10);
      }
      const quote = page.locator('#resume blockquote');
      await expect(quote).toHaveCSS('border-left-width', '0px');
      expect(await quote.evaluate((element) => parseFloat(getComputedStyle(element).borderRightWidth))).toBeGreaterThan(0);
      await expect(page.locator('#resume th').first()).toHaveCSS('text-align', 'start');
      const cells = await page.locator('#resume th').evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().x));
      expect(cells[0]).toBeGreaterThan(cells[1]);
      await expect(page.locator('#resume a').last()).toHaveCSS('direction', 'ltr');
      await expect(page.locator('#resume code')).toHaveCSS('direction', 'ltr');
    }
    const pdfPath = testInfo.outputPath(`rtl-${style}.pdf`);
    const pdf = await page.pdf({ path: pdfPath, preferCSSPageSize: true, printBackground: true });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect((pdf.toString('latin1').match(/\/Type \/Page\b/g) || []).length).toBe(1);
    await testInfo.attach(`rtl-${style}.pdf`, { path: pdfPath, contentType: 'application/pdf' });
  });
}

test('CLI renderer uses the same automatic RTL layout', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async (source) => {
    const { renderCV } = await import('/src/pdf-entry.js');
    renderCV(source, { style: 'modern', spacing: 'compact' });
  }, rtlSource);
  await expect(page.locator('#resume')).toHaveCSS('direction', 'rtl');
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('#resume')).toHaveCSS('direction', 'rtl');
  await expect(page.locator('#resume ul').first()).toHaveCSS('padding-left', '0px');
});

test('RTL toolbar and document fit a narrow mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto('/');
  await page.getByLabel('Resume Markdown', { exact: true }).fill(rtlSource);
  await expect(page.locator('#resume')).toHaveCSS('direction', 'rtl');
  await expect(page.getByLabel('Direction', { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('export invokes printing and print layout contains only the CV', async ({ page }) => {
  await page.goto('/');
  await loadExample(page);
  await page.evaluate(() => { window.print = () => { window.printRequested = true; }; });
  await page.getByRole('button', { name: 'Export PDF' }).click();
  expect(await page.evaluate(() => window.printRequested)).toBe(true);
  await expect(page.getByRole('status')).toContainText('Save as PDF');
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.app-header')).not.toBeVisible();
  await expect(page.locator('.editor-panel')).not.toBeVisible();
  await expect(page.locator('.preview-toolbar')).not.toBeVisible();
  await expect(page.locator('#resume h1')).toBeVisible();
  expect(await page.locator('#resume').evaluate((element) => getComputedStyle(element).zoom)).toBe('1');
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  expect(pdf.length).toBeGreaterThan(5000);
  expect((pdf.toString('latin1').match(/\/Type \/Page\b/g) || []).length).toBe(1);
});

test('does not replace unsaved work without confirmation', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Resume Markdown', { exact: true }).fill('# Keep My Work');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.locator('#file-input').setInputFiles({ name: 'other.md', mimeType: 'text/markdown', buffer: Buffer.from('# Replacement') });
  await expect(page.locator('#resume h1')).toHaveText('Keep My Work');
  await page.getByLabel('Resume Markdown', { exact: true }).fill('# Keep My Work\n');
  await expect(page.locator('#edit-state')).toHaveText('Unsaved edits');
});

test('PDF filename uses the application company/role and current profile without leaking to the next document', async ({ page }) => {
  const fixtures = {
    '': { kind: 'directory', path: '', entries: [{ name: 'acme-junior-engineer', kind: 'directory' }] },
    'acme-junior-engineer': { kind: 'directory', path: 'acme-junior-engineer', entries: [{ name: 'v2', kind: 'directory' }] },
    'acme-junior-engineer/v2': { kind: 'directory', path: 'acme-junior-engineer/v2', entries: [{ name: 'resume.md', kind: 'file' }] },
    'acme-junior-engineer/v2/resume.md': { kind: 'file', name: 'resume.md', text: '# Alex Morgan' },
  };
  await page.route('**/__cv-preview/resumes?*', (route) => route.fulfill({
    json: fixtures[new URL(route.request().url()).searchParams.get('path')],
  }));
  await page.goto('/');
  const appTitle = await page.title();
  await page.evaluate(() => {
    window.print = () => {
      window.dispatchEvent(new Event('beforeprint'));
      window.pdfTitle = document.title;
      window.dispatchEvent(new Event('afterprint'));
    };
  });
  await page.getByRole('button', { name: 'Open Markdown', exact: true }).click();
  for (const name of [/^acme-junior-engineer/, /^v2/, /^resume.md/]) {
    await page.getByRole('button', { name }).click();
  }
  await page.getByRole('button', { name: 'Export PDF' }).click();
  expect(await page.evaluate(() => window.pdfTitle)).toBe('acme-junior-engineer - Alex Morgan');
  await expect(page).toHaveTitle(appTitle);
  await page.getByLabel('Resume Markdown', { exact: true }).fill('# Updated Profile');
  await page.getByRole('button', { name: 'Export PDF' }).click();
  expect(await page.evaluate(() => window.pdfTitle)).toBe('acme-junior-engineer - Updated Profile');
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#file-input').setInputFiles({ name: 'other-company-analyst.md', mimeType: 'text/markdown', buffer: Buffer.from('# Other Profile') });
  await page.getByRole('button', { name: 'Export PDF' }).click();
  expect(await page.evaluate(() => window.pdfTitle)).toBe('other-company-analyst - Other Profile');
  await expect(page).toHaveTitle(appTitle);
});

for (const { filename, markdown, title } of [
  { filename: 'resume.md', markdown: '# דנה לדוגמה', title: 'דנה לדוגמה' },
  { filename: 'cv.markdown', markdown: '# Alex: Example / QA?', title: 'Alex Example QA' },
  { filename: 'acme-analyst.txt', markdown: 'No profile heading', title: 'acme-analyst' },
  { filename: null, markdown: 'Pasted draft without a heading', title: 'Resume' },
]) {
  test(`PDF filename safely falls back for ${filename || 'a pasted draft'}`, async ({ page }) => {
    await page.goto('/');
    if (filename) {
      await page.locator('#file-input').setInputFiles({ name: filename, mimeType: 'text/plain', buffer: Buffer.from(markdown) });
    } else {
      await page.getByLabel('Resume Markdown', { exact: true }).fill(markdown);
    }
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    await expect(page).toHaveTitle(title);
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  });
}

test('mobile layout fits the viewport without horizontal scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Choose a CV', exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.locator('#file-input').setInputFiles({ name: 'mobile.md', mimeType: 'text/markdown', buffer: Buffer.from('# Mobile Example') });
  await expect(page.locator('#resume h1')).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('rejects oversized and binary input without replacing the document', async ({ page }) => {
  await page.goto('/');
  await page.locator('#file-input').setInputFiles({ name: 'kept.md', mimeType: 'text/markdown', buffer: Buffer.from('# Kept Example') });
  await expect(page.locator('#resume h1')).toHaveText('Kept Example');
  await page.locator('#file-input').setInputFiles({ name: 'huge.md', mimeType: 'text/markdown', buffer: Buffer.alloc(1024 * 1024 + 1, 'a') });
  await expect(page.getByRole('status')).toContainText('under 1 MB');
  await expect(page.locator('#resume h1')).toHaveText('Kept Example');
  await page.locator('#file-input').setInputFiles({ name: 'binary.md', mimeType: 'text/markdown', buffer: Buffer.from([0, 1, 2, 3]) });
  await expect(page.getByRole('status')).toContainText('could not be read as text');
  await expect(page.locator('#resume h1')).toHaveText('Kept Example');
});

test('long documents print across multiple pages without clipping', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Resume Markdown', { exact: true }).fill('# Long Example\n\n## Experience\n\n' + '- An example contribution with enough detail to test long document pagination.\n'.repeat(100));
  await expect(page.locator('#page-note')).toContainText('Longer than one A4 page');
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  expect((pdf.toString('latin1').match(/\/Type \/Page\b/g) || []).length).toBeGreaterThan(1);
});

test('native picker uses a stable folder ID and reopens beside the last file', async ({ page }) => {
  await page.addInitScript(() => {
    window.pickerCalls = [];
    const handle = {
      name: 'chosen-resume.md',
      kind: 'file',
      getFile: async () => new File(['# Chosen Example'], 'chosen-resume.md', { type: 'text/markdown' }),
    };
    window.showOpenFilePicker = async (options) => {
      window.pickerCalls.push({ id: options.id, startIn: options.startIn?.name, sameHandle: options.startIn === handle });
      return [handle];
    };
  });
  await page.goto('/');
  await browseOtherFiles(page);
  await expect(page.locator('#resume h1')).toHaveText('Chosen Example');
  await browseOtherFiles(page);
  await expect.poll(() => page.evaluate(() => window.pickerCalls)).toEqual([
    { id: 'cv-studio-resumes', sameHandle: false },
    { id: 'cv-studio-resumes', startIn: 'chosen-resume.md', sameHandle: true },
  ]);
  await page.reload();
  await browseOtherFiles(page);
  await expect.poll(() => page.evaluate(() => window.pickerCalls)).toEqual([
    { id: 'cv-studio-resumes', sameHandle: false },
  ]);
});

test('canceling the native picker preserves unsaved edits', async ({ page }) => {
  await page.addInitScript(() => {
    window.showOpenFilePicker = async () => { throw new DOMException('Canceled', 'AbortError'); };
  });
  await page.goto('/');
  await page.getByLabel('Resume Markdown', { exact: true }).fill('# Keep This Draft');
  await browseOtherFiles(page);
  await expect(page.locator('#resume h1')).toHaveText('Keep This Draft');
  await expect(page.locator('#edit-state')).toHaveText('Unsaved edits');
});

for (const mode of ['unsupported', 'blocked']) {
  test(`standard chooser works when native picker is ${mode}`, async ({ page }) => {
    await page.addInitScript((pickerMode) => {
      window.showOpenFilePicker = pickerMode === 'unsupported' ? undefined : async () => {
        throw new DOMException('Not allowed', 'SecurityError');
      };
    }, mode);
    await page.goto('/');
    const chooserPromise = page.waitForEvent('filechooser');
    await browseOtherFiles(page);
    const chooser = await chooserPromise;
    await chooser.setFiles({ name: 'fallback.md', mimeType: 'text/markdown', buffer: Buffer.from('# Fallback Example') });
    await expect(page.locator('#resume h1')).toHaveText('Fallback Example');
  });
}

test('Open Markdown starts in agent/resumes and opens a nested document', async ({ page }) => {
  const fixtures = {
    '': { kind: 'directory', path: '', entries: [{ name: 'sample-company', kind: 'directory' }] },
    'sample-company': { kind: 'directory', path: 'sample-company', entries: [{ name: 'v1', kind: 'directory' }] },
    'sample-company/v1': { kind: 'directory', path: 'sample-company/v1', entries: [{ name: 'resume.md', kind: 'file' }] },
    'sample-company/v1/resume.md': { kind: 'file', name: 'resume.md', text: '# Project Example\n\n## Education\nExample course' },
  };
  await page.route('**/__cv-preview/resumes?*', (route) => {
    const path = new URL(route.request().url()).searchParams.get('path');
    return route.fulfill({ json: fixtures[path] });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Markdown', exact: true }).click();
  await expect(page.locator('#resume-browser')).toBeVisible();
  await expect(page.locator('#browser-path')).toHaveText('agent/resumes');
  await expect(page.getByRole('button', { name: '↑ Up', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: /^sample-company/ }).click();
  await expect(page.locator('#browser-path')).toHaveText('agent/resumes/sample-company');
  await page.getByRole('button', { name: '↑ Up', exact: true }).click();
  await expect(page.locator('#browser-path')).toHaveText('agent/resumes');
  await page.getByRole('button', { name: /^sample-company/ }).click();
  await page.getByRole('button', { name: /^v1/ }).click();
  await page.getByRole('button', { name: /^resume.md/ }).click();
  await expect(page.locator('#resume h1')).toHaveText('Project Example');
  await expect(page.locator('#resume-browser')).not.toBeVisible();
  await page.getByRole('button', { name: 'Open Markdown', exact: true }).click();
  await expect(page.locator('#browser-path')).toHaveText('agent/resumes');
});

test('empty and unavailable project folders provide a browse-other-files option', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Markdown', exact: true }).click();
  await expect(page.locator('#browser-message')).toContainText('No Markdown documents here yet');
  await page.getByRole('button', { name: 'Close file browser' }).click();
  await page.route('**/__cv-preview/resumes?*', (route) => route.fulfill({ contentType: 'text/html', body: '<html>Static deployment</html>' }));
  await page.getByRole('button', { name: 'Open Markdown', exact: true }).click();
  await expect(page.locator('#browser-message')).toContainText('npm run dev or npm run preview');
  await expect(page.getByRole('button', { name: 'Browse other files', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#resume-browser')).not.toBeVisible();
});

test('editor visually styles Markdown without changing its source', async ({ page }) => {
  const source = '# Styled Candidate\n\n## Experience\n\n### Example Role\n\nRegular text with **strong words**, *italic words*, ~~old words~~, `inline code`, and [a link](https://example.com).\n';
  await page.goto('/');
  await page.locator('#file-input').setInputFiles({ name: 'styled.md', mimeType: 'text/markdown', buffer: Buffer.from(source) });
  const editor = page.locator('#markdown-input');
  const heading = editor.locator('.md-heading-1').filter({ hasText: 'Styled Candidate' }).first();
  await expect(heading).toBeVisible();
  await expect(editor.locator('.md-heading-2').filter({ hasText: 'Experience' })).toBeVisible();
  await expect(editor.locator('.md-heading-3').filter({ hasText: 'Example Role' })).toBeVisible();
  expect(await heading.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThan(
    await editor.locator('.cm-content').evaluate((element) => parseFloat(getComputedStyle(element).fontSize)),
  );
  await expect(editor.locator('.md-strong').filter({ hasText: 'strong words' })).toHaveCSS('font-weight', '700');
  await expect(editor.locator('.md-emphasis').filter({ hasText: 'italic words' })).toHaveCSS('font-style', 'italic');
  await expect(editor.locator('.md-strikethrough').filter({ hasText: 'old words' })).toHaveCSS('text-decoration-line', 'line-through');
  await expect(editor.locator('.md-code').filter({ hasText: 'inline code' })).toBeVisible();
  await expect(editor.locator('.md-link').filter({ hasText: 'a link' })).toHaveCSS('text-decoration-line', 'underline');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download .md' }).click();
  const stream = await (await downloadPromise).createReadStream();
  let downloaded = '';
  for await (const chunk of stream) downloaded += chunk.toString();
  expect(downloaded).toBe(source);
});

test('editor supports undo and redo without restoring a previously opened file', async ({ page }) => {
  await page.goto('/');
  await page.locator('#file-input').setInputFiles({ name: 'first.md', mimeType: 'text/markdown', buffer: Buffer.from('# First File') });
  await page.locator('#file-input').setInputFiles({ name: 'second.md', mimeType: 'text/markdown', buffer: Buffer.from('# Undo Example') });
  const editor = page.getByLabel('Resume Markdown', { exact: true });
  await editor.press('ControlOrMeta+End');
  await editor.pressSequentially(' updated');
  await expect(page.locator('#resume h1')).toHaveText('Undo Example updated');
  await editor.press('ControlOrMeta+z');
  await expect(page.locator('#resume h1')).toHaveText('Undo Example');
  await expect(page.locator('#edit-state')).toHaveText('Loaded locally');
  await editor.press('ControlOrMeta+Shift+z');
  await expect(page.locator('#resume h1')).toHaveText('Undo Example updated');
  await editor.press('ControlOrMeta+z');
  await editor.press('ControlOrMeta+z');
  await expect(page.locator('#resume h1')).toHaveText('Undo Example');
});

test('opening and saving preserves Windows line endings', async ({ page }) => {
  const source = '# Windows Example\r\n\r\n## Skills\r\n\r\n- **Documentation**\r\n';
  await page.goto('/');
  await page.locator('#file-input').setInputFiles({ name: 'windows.md', mimeType: 'text/markdown', buffer: Buffer.from(source) });
  await expect(page.locator('#edit-state')).toHaveText('Loaded locally');
  await expect(page.locator('#resume li strong')).toHaveText('Documentation');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download .md' }).click();
  const stream = await (await downloadPromise).createReadStream();
  let downloaded = '';
  for await (const chunk of stream) downloaded += chunk.toString();
  expect(downloaded).toBe(source);
});

test('refresh clears an imported CV and Choose a CV opens the project folder', async ({ page }) => {
  await page.goto('/');
  await page.locator('#file-input').setInputFiles({ name: 'previous.md', mimeType: 'text/markdown', buffer: Buffer.from('# Previous CV') });
  await expect(page.locator('#resume h1')).toHaveText('Previous CV');
  await page.reload();
  await expect(page.locator('#resume h1')).toHaveCount(0);
  await expect(page.locator('#markdown-input .cm-placeholder')).toBeVisible();
  await expect(page.locator('#file-name')).toHaveText('No CV selected');
  await expect(page.getByRole('button', { name: 'Choose a CV', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Choose a CV', exact: true }).click();
  await expect(page.locator('#resume-browser')).toBeVisible();
  await expect(page.locator('#browser-path')).toHaveText('agent/resumes');
  await page.keyboard.press('Escape');
  await expect(page.locator('#empty-editor')).toBeVisible();
});

test('fictional example loads only on request and is cleared by refresh', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#resume h1')).toHaveCount(0);
  await loadExample(page);
  await expect(page.locator('#edit-state')).toHaveText('Example · fictional content');
  await page.reload();
  await expect(page.locator('#resume h1')).toHaveCount(0);
  await expect(page.locator('#empty-editor')).toBeVisible();
});

test('Save and Ctrl+S write back to a native imported document', async ({ page }) => {
  await mockWritableFile(page);
  await page.goto('/');
  await browseOtherFiles(page);
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
  const editor = page.getByLabel('Resume Markdown', { exact: true });
  await editor.fill('# Saved Native Example');
  await editor.press('ControlOrMeta+s');
  await expect(page.locator('#edit-state')).toHaveText('Saved to file');
  expect(await page.evaluate(() => window.nativeDisk)).toBe('# Saved Native Example');
  expect(await page.evaluate(() => window.permissionRequests)).toEqual([{ mode: 'readwrite' }]);

  await editor.fill('# Second Save');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download .md' }).click();
  await downloadPromise;
  await expect(page.locator('#edit-state')).toHaveText('Unsaved edits');
  expect(await page.evaluate(() => window.nativeDisk)).toBe('# Saved Native Example');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#edit-state')).toHaveText('Saved to file');
  expect(await page.evaluate(() => window.nativeDisk)).toBe('# Second Save');

  await page.locator('#file-input').setInputFiles({ name: 'different.md', mimeType: 'text/markdown', buffer: Buffer.from('# Different File') });
  await expect(page.getByRole('button', { name: 'Save as…', exact: true })).toBeVisible();
  await expect(page.locator('#file-name')).toHaveText('different.md');
});

for (const mode of ['denied', 'failed', 'conflict']) {
  test(`a ${mode} native save preserves edits without marking them saved`, async ({ page }) => {
    await mockWritableFile(page, mode);
    await page.goto('/');
    await browseOtherFiles(page);
    await expect(page.locator('#resume h1')).toHaveText('Native Example');
    await page.getByLabel('Resume Markdown', { exact: true }).fill('# Keep My Edits');
    if (mode === 'conflict') await page.evaluate(() => { window.nativeDisk = '# Changed Elsewhere'; });
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('#status')).toContainText(mode === 'denied' ? 'permission was denied' : mode === 'failed' ? 'Disk is full' : 'changed outside this editor');
    await expect(page.locator('#edit-state')).toHaveText('Unsaved edits');
    await expect(page.locator('#resume h1')).toHaveText('Keep My Edits');
    expect(await page.evaluate(() => window.nativeDisk)).toBe(mode === 'conflict' ? '# Changed Elsewhere' : '# Native Example');
    if (mode === 'failed') expect(await page.evaluate(() => window.saveAborted)).toBe(true);
  });
}

test('fallback imports can choose the original file with Save as, and cancel safely', async ({ page }) => {
  await page.addInitScript(() => {
    window.cancelSave = true;
    window.savedCopy = '';
    window.showSaveFilePicker = async (options) => {
      window.saveSuggestedName = options.suggestedName;
      if (window.cancelSave) throw new DOMException('Canceled', 'AbortError');
      return {
        name: 'fallback.md',
        requestPermission: async () => 'granted',
        createWritable: async () => ({
          write: async (text) => { window.savedCopy = text; },
          close: async () => {},
          abort: async () => {},
        }),
      };
    };
  });
  await page.goto('/');
  await page.locator('#file-input').setInputFiles({ name: 'fallback.md', mimeType: 'text/markdown', buffer: Buffer.from('# Fallback Original') });
  await page.getByLabel('Resume Markdown', { exact: true }).fill('# Fallback Edit');
  await page.getByRole('button', { name: 'Save as…', exact: true }).click();
  await expect(page.locator('#status')).toContainText('Save canceled');
  await expect(page.locator('#edit-state')).toHaveText('Unsaved edits');
  await page.evaluate(() => { window.cancelSave = false; });
  await page.getByRole('button', { name: 'Save as…', exact: true }).click();
  await expect(page.locator('#edit-state')).toHaveText('Saved to file');
  expect(await page.evaluate(() => window.savedCopy)).toBe('# Fallback Edit');
  expect(await page.evaluate(() => window.saveSuggestedName)).toBe('fallback.md');
});

test('unsupported native saving explains the download fallback without clearing edits', async ({ page }) => {
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await page.goto('/');
  await page.getByLabel('Resume Markdown', { exact: true }).fill('# Keep This');
  await page.getByRole('button', { name: 'Save as…', exact: true }).click();
  await expect(page.locator('#status')).toContainText('cannot overwrite imported files');
  await expect(page.locator('#edit-state')).toHaveText('Unsaved edits');
});

for (const conflict of [false, true]) {
  test(`project save ${conflict ? 'refuses external changes' : 'writes the selected path and preserves edits typed during saving'}`, async ({ page }) => {
    let release;
    const pending = new Promise((resolve) => { release = resolve; });
    const putRequests = [];
    await page.route('**/__cv-preview/resumes?*', async (route) => {
      const request = route.request();
      if (request.method() === 'PUT') {
        putRequests.push({ path: new URL(request.url()).searchParams.get('path'), text: request.postData(), revision: request.headers()['if-match'] });
        if (!conflict && putRequests.length === 1) await pending;
        await route.fulfill({ status: conflict ? 409 : 200, json: conflict ? { error: 'The original file changed outside this editor.' } : { kind: 'saved', revision: 'b'.repeat(64) } });
      } else if (new URL(request.url()).searchParams.get('path')) {
        await route.fulfill({ json: { kind: 'file', name: 'resume.md', text: '# Project Original', revision: 'a'.repeat(64) } });
      } else {
        await route.fulfill({ json: { kind: 'directory', path: '', entries: [{ name: 'resume.md', kind: 'file' }] } });
      }
    });
    await page.goto('/');
    await page.getByRole('button', { name: 'Open Markdown', exact: true }).click();
    await page.getByRole('button', { name: /^resume.md/ }).click();
    await expect(page.locator('#resume h1')).toHaveText('Project Original');
    const editor = page.getByLabel('Resume Markdown', { exact: true });
    await editor.fill('# Project Edit');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    if (!conflict) {
      await expect(page.getByRole('button', { name: 'Saving…', exact: true })).toBeDisabled();
      await editor.fill('# Newer Edit');
      release();
      await expect(page.locator('#status')).toContainText('Newer edits are still unsaved');
      await expect(page.locator('#edit-state')).toHaveText('Unsaved edits');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page.locator('#edit-state')).toHaveText('Saved to file');
      expect(putRequests[1].revision).toBe(`"${'b'.repeat(64)}"`);
      expect(putRequests[1].text).toBe('# Newer Edit');
    } else {
      await expect(page.locator('#status')).toContainText('changed outside this editor');
      await expect(page.locator('#edit-state')).toHaveText('Unsaved edits');
    }
    expect(putRequests[0]).toEqual({ path: 'resume.md', text: '# Project Edit', revision: `"${'a'.repeat(64)}"` });
  });
}

test('the picker and My resumes list applications and open a chosen version', async ({ page }) => {
  const identity = 'c'.repeat(64);
  await page.route('**/__cv-preview/jobs/**', (route) => {
    const path = new URL(route.request().url()).pathname.split('/jobs')[1];
    expect(path).toBe('/applications');
    return route.fulfill({ json: {
      items: [{ identity, status: 'applied', status_date: '2026-01-05' }],
      jobs: [{ identity, title: 'Fictional Engineer', company: 'Sample Co', job_url: 'resume://agent/resumes/sample-co' }],
    } });
  });
  await page.route('**/__cv-preview/resumes?*', (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has('index')) {
      return route.fulfill({ json: { kind: 'index', resumes: [{ slug: 'sample-co', versions: ['v2', 'v1'].map((name) => ({ name, path: `sample-co/${name}/resume.md` })) }] } });
    }
    if (!params.get('path')) return route.fulfill({ json: { kind: 'directory', path: '', entries: [] } });
    return route.fulfill({ json: { kind: 'file', name: 'resume.md', text: `# From ${params.get('path').split('/')[1]}`, revision: 'a'.repeat(64) } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Markdown', exact: true }).click();
  await expect(page.locator('.browser-application')).toContainText('Sample Co — Fictional Engineer');
  await expect(page.locator('.browser-application')).toContainText('applied');
  await page.getByRole('button', { name: 'Browse folders', exact: true }).click();
  await expect(page.locator('#browser-path')).toHaveText('agent/resumes');
  await page.locator('#browser-view').click();
  await page.getByRole('button', { name: 'Open v1 for Sample Co', exact: true }).click();
  await expect(page.locator('#resume h1')).toHaveText('From v1');
  await page.getByRole('tab', { name: 'My resumes', exact: true }).click();
  await page.locator('#rt-body').getByRole('button', { name: 'Open v2 for Sample Co' }).click();
  await expect(page.locator('#editor-workspace')).toBeVisible();
  await expect(page.locator('#resume h1')).toHaveText('From v2');
});
