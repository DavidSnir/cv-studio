import './styles.css';
import example from './example.md?raw';
import { renderResume } from './render.js';
import { createMarkdownEditor } from './editor.js';
import { saveDocument } from './save-document.js';
import { initInventoryGraph } from './inventory-graph.js';
import { initMemoryEditor } from './memory-editor.js';
import { initWorkspaceTabs } from './workspace-tabs.js';
import { initJobSearch } from './job-search.js';
import { initJobApplication } from './job-application.js';
import { initResumeTracker } from './resume-tracker.js';
import { loadApplications, versionButtons } from './resume-index.js';

initInventoryGraph();
initMemoryEditor();
initJobSearch();
initJobApplication();
initResumeTracker();
initWorkspaceTabs();

const editor = createMarkdownEditor({
  parent: document.querySelector('#markdown-input'),
  text: '',
  onChange: () => render(),
});
const resume = document.querySelector('#resume');
const viewport = document.querySelector('#preview-viewport');
const fileInput = document.querySelector('#file-input');
const status = document.querySelector('#status');
let filename = null;
let savedText = '';
let isExample = false;
let printTitle = document.title;
let lastFileHandle = null;
let documentSource = null;
let saving = false;
let savedToOriginal = false;
const browser = document.querySelector('#resume-browser');
const browserEntries = document.querySelector('#browser-entries');
const browserMessage = document.querySelector('#browser-message');
let currentFolder = '';
let browseRequest = 0;
const browserView = document.querySelector('#browser-view');
const browserUp = document.querySelector('#browser-up');
let hasApplications = false;

function isDirty() {
  return editor.value !== savedText;
}

function updateMeasurements() {
  if (document.querySelector('#editor-workspace').hidden) return;
  // Zoom the entire A4 sheet, preserving its print typography on small screens.
  const scale = Math.min(1, Math.max(0.1, (viewport.clientWidth - 40) / (210 * 96 / 25.4)));
  resume.style.zoom = String(scale);
  const overflows = resume.offsetHeight > Math.ceil(297 * 96 / 25.4) + 2;
  const note = document.querySelector('#page-note');
  note.textContent = !editor.value.trim() ? 'Choose a CV to begin' : overflows ? 'Longer than one A4 page · check print preview' : 'Text-based, selectable PDF';
  note.classList.toggle('overflow-note', overflows);
}

function render() {
  const hasText = Boolean(editor.value.trim());
  const emptyStart = !filename && !hasText;
  renderResume(resume, editor.value, { direction: document.querySelector('#cv-direction').value });
  resume.classList.toggle('is-empty', !hasText);
  document.querySelector('#empty-editor').hidden = !emptyStart;
  document.querySelector('#file-name').textContent = filename || (hasText ? 'untitled-cv.md' : 'No CV selected');
  const plainText = resume.textContent.trim();
  const words = plainText ? plainText.split(/\s+/u).length : 0;
  document.querySelector('#word-count').textContent = `${words} ${words === 1 ? 'word' : 'words'}`;
  document.querySelector('#edit-state').textContent = isDirty() ? 'Unsaved edits' : savedToOriginal ? 'Saved to file' : isExample ? 'Example · fictional content' : filename ? 'Loaded locally' : hasText ? 'Draft · downloaded copy' : 'Choose a CV';
  const saveButton = document.querySelector('#save-document');
  saveButton.textContent = saving ? 'Saving…' : documentSource ? 'Save' : 'Save as…';
  saveButton.disabled = saving || emptyStart;
  document.querySelector('#save-markdown').disabled = emptyStart;
  document.querySelector('#open-file').disabled = saving;
  document.querySelector('#choose-cv').disabled = saving;
  document.querySelector('#load-example').disabled = saving;
  document.querySelector('#export-pdf').disabled = !hasText;
  requestAnimationFrame(updateMeasurements);
}

function canReplace() {
  if (saving) return false;
  return !isDirty() || window.confirm('Replace your unsaved edits? Save the Markdown first if you want to keep them.');
}

function loadDocument(text, name, fictional = false, source = null) {
  filename = name;
  isExample = fictional;
  documentSource = source;
  savedToOriginal = false;
  editor.setDocument(text);
  savedText = editor.value;
  document.querySelector('#file-name').textContent = name;
  render();
  viewport.scrollTop = 0;
}

async function openDocument(file, source = null) {
  if (!/\.(md|markdown|txt)$/i.test(file.name) || file.size > 1024 * 1024) {
    status.textContent = 'Choose a Markdown or text file (.md, .markdown, .txt) under 1 MB.';
    return false;
  }
  try {
    const text = await file.text();
    if (text.includes('\0')) throw new Error('Not a text file');
    if (!canReplace()) return false;
    loadDocument(text, file.name, false, source?.kind === 'native' ? { ...source, diskText: text } : source);
    status.textContent = source ? 'Opened locally. Save writes edits to this original file; Download .md saves a separate copy.' : 'Opened locally. Save as… lets you choose the original file; Download .md saves a separate copy.';
    return true;
  } catch {
    status.textContent = 'This file could not be read as text. Try a UTF-8 Markdown file.';
    return false;
  }
}

async function readProject(path) {
  const response = await fetch(`/__cv-preview/resumes?path=${encodeURIComponent(path)}`, { cache: 'no-store' });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('The project folder is available with npm run dev or npm run preview. You can still browse other files.');
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'This folder could not be opened.');
  return result;
}

function openProjectFile(result, path) {
  const file = new File([result.text], result.name, { type: 'text/markdown' });
  return openDocument(file, { kind: 'project', path, revision: result.revision });
}

// The picker's first view: the same applications, names and statuses as My resumes.
async function listApplications() {
  const request = ++browseRequest;
  browserEntries.replaceChildren();
  browserEntries.inert = false;
  browserMessage.textContent = 'Loading project resumes…';
  const applications = await loadApplications().catch(() => []);
  if (request !== browseRequest || !browser.open) return;
  hasApplications = applications.some((application) => application.versions.length);
  // Without the Job Hub backend or any application, the folders are all there is to show.
  if (!hasApplications) return browseProject();
  browserView.hidden = false;
  browserView.textContent = 'Browse folders';
  browserUp.hidden = true;
  document.querySelector('#browser-path').textContent = 'My resumes';
  browserMessage.textContent = 'Choose a resume version.';
  for (const application of applications) {
    const { job, tracked } = application;
    const item = document.createElement('li');
    item.className = 'browser-application';
    const name = document.createElement('span');
    name.dir = 'auto';
    name.textContent = [job.company, job.title].filter(Boolean).join(' — ');
    const state = document.createElement('small');
    state.textContent = tracked?.status || 'not tracked';
    name.append(state);
    const versions = document.createElement('span');
    versions.append(...versionButtons(application, async (path) => {
      try {
        if (await openProjectFile(await readProject(path), path)) browser.close();
        else browserMessage.textContent = 'The document was not opened. Your current editor is unchanged.';
      } catch (error) { browserMessage.textContent = error.message; }
    }));
    item.append(name, versions);
    browserEntries.append(item);
  }
}

async function browseProject(path = '') {
  const request = ++browseRequest;
  browserEntries.inert = true;
  browserMessage.textContent = 'Loading project resumes…';
  try {
    const result = await readProject(path);
    if (request !== browseRequest || !browser.open) return;
    if (result.kind === 'file') {
      if (await openProjectFile(result, path)) browser.close();
      else browserMessage.textContent = 'The document was not opened. Your current editor is unchanged.';
      return;
    }

    currentFolder = result.path;
    browserUp.hidden = false;
    browserView.hidden = !hasApplications;
    browserView.textContent = 'My resumes';
    browserEntries.replaceChildren();
    document.querySelector('#browser-path').textContent = `agent/resumes${currentFolder ? `/${currentFolder}` : ''}`;
    document.querySelector('#browser-up').disabled = !currentFolder;
    browserMessage.textContent = result.entries.length ? 'Choose a folder or Markdown document.' : 'No Markdown documents here yet. Add resumes to agent/resumes, or browse other files.';
    for (const entry of result.entries) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'browser-entry';
      button.textContent = entry.name;
      const kind = document.createElement('span');
      kind.textContent = entry.kind === 'directory' ? 'Folder →' : 'Markdown / text';
      button.append(kind);
      button.addEventListener('click', () => browseProject([currentFolder, entry.name].filter(Boolean).join('/')));
      item.append(button);
      browserEntries.append(item);
    }
  } catch (error) {
    if (request === browseRequest && browser.open) browserMessage.textContent = error.message;
  } finally {
    if (request === browseRequest) browserEntries.inert = false;
  }
}

function openProjectBrowser() {
  if (saving || browser.open) return;
  currentFolder = '';
  browserEntries.replaceChildren();
  document.querySelector('#browser-path').textContent = 'agent/resumes';
  document.querySelector('#browser-up').disabled = true;
  browserView.hidden = true;
  browser.showModal();
  listApplications();
}
document.querySelector('#open-file').addEventListener('click', openProjectBrowser);
document.querySelector('#choose-cv').addEventListener('click', openProjectBrowser);
document.querySelector('#close-browser').addEventListener('click', () => browser.close());
document.querySelector('#browser-up').addEventListener('click', () => browseProject(currentFolder.split('/').slice(0, -1).join('/')));
browserView.addEventListener('click', () => (browserView.textContent === 'My resumes' ? listApplications() : browseProject()));
// A version button on the My resumes page opens that file in the editor.
window.addEventListener('studio:open-resume', async ({ detail: { path } }) => {
  if (saving) return;
  document.querySelector('#editor-tab').click();
  try { await openProjectFile(await readProject(path), path); }
  catch (error) { status.textContent = error.message; }
});
browser.addEventListener('close', () => { browseRequest += 1; });

document.querySelector('#browse-other-files').addEventListener('click', async () => {
  browser.close();
  if (typeof window.showOpenFilePicker !== 'function') {
    fileInput.click();
    return;
  }

  let handles;
  try {
    handles = await window.showOpenFilePicker({
      // A stable picker ID lets the browser remember this app's folder across visits.
      id: 'cv-studio-resumes',
      ...(lastFileHandle ? { startIn: lastFileHandle } : {}),
      multiple: false,
      types: [{
        description: 'Markdown and text documents',
        accept: { 'text/markdown': ['.md', '.markdown'], 'text/plain': ['.txt'] },
      }],
    });
  } catch (error) {
    if (error.name !== 'AbortError') {
      status.textContent = 'Folder memory is unavailable. Using the standard file chooser instead.';
      fileInput.click();
    }
    return;
  }

  const handle = handles?.[0];
  if (!handle) return;
  try {
    if (await openDocument(await handle.getFile(), { kind: 'native', handle })) lastFileHandle = handle;
  } catch {
    status.textContent = 'This file could not be opened. Check its permissions and try again.';
  }
});

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  fileInput.value = '';
  if (file) await openDocument(file);
});

document.querySelector('#load-example').addEventListener('click', () => {
  if (!canReplace()) return;
  loadDocument(example, 'example.md', true);
  status.textContent = 'Fictional example loaded. Replace it with your own resume before exporting.';
});

async function saveCurrentDocument() {
  if (saving || browser.open || document.querySelector('#editor-workspace').hidden) return;
  if (!filename && !editor.value.trim()) {
    status.textContent = 'Choose a CV first, or paste your Markdown into the editor.';
    return;
  }
  const text = editor.value;
  saving = true;
  render();
  try {
    documentSource = await saveDocument(documentSource, text, filename || 'untitled-cv.md');
    if (documentSource.kind === 'native') {
      lastFileHandle = documentSource.handle;
      filename = documentSource.handle.name;
      document.querySelector('#file-name').textContent = filename;
    }
    // Only the snapshot written to disk is saved; edits typed during a save stay dirty.
    savedText = text;
    savedToOriginal = true;
    isExample = false;
    status.textContent = `Saved to ${filename}.${isDirty() ? ' Newer edits are still unsaved.' : ''}`;
  } catch (error) {
    status.textContent = error.name === 'AbortError' ? 'Save canceled. Your document is unchanged.' : `Save failed: ${error.message}`;
  } finally {
    saving = false;
    render();
  }
}
document.querySelector('#save-document').addEventListener('click', saveCurrentDocument);
window.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
    event.preventDefault();
    saveCurrentDocument();
  }
});

document.querySelector('#save-markdown').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([editor.value], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = (filename || 'untitled-cv.md').replace(/\.(md|markdown|txt)$/i, '') + '.md';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  if (!documentSource) savedText = editor.value;
  render();
  status.textContent = 'Markdown download requested. Keep the downloaded file; this tab does not save automatically.';
});

document.querySelector('#cv-style').addEventListener('change', (event) => {
  resume.dataset.style = event.target.value;
  updateMeasurements();
});
document.querySelector('#cv-density').addEventListener('change', (event) => {
  resume.dataset.density = event.target.value;
  updateMeasurements();
});
document.querySelector('#cv-direction').addEventListener('change', (event) => {
  editor.setDirection(event.target.value);
  render();
});

function pdfTitle() {
  const clean = (text) => (text || '').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, ' ').replace(/\s+/gu, ' ').trim().replace(/[. ]+$/u, '');
  const name = clean(resume.querySelector('h1')?.textContent);
  const basename = (filename || '').replace(/\.(md|markdown|txt)$/i, '');
  // Project paths are relative to agent/resumes/<company-role>/v<N>/resume.md.
  const application = documentSource?.kind === 'project' && documentSource.path.includes('/')
    ? documentSource.path.split('/')[0]
    : /^(resume|cv|untitled-cv|example)$/i.test(basename) ? '' : basename;
  return clean([clean(application), name].filter(Boolean).join(' - ') || 'Resume').slice(0, 180).replace(/[. ]+$/u, '');
}

document.querySelector('#export-pdf').addEventListener('click', () => {
  status.textContent = 'Choose “Save as PDF”, A4 paper, 100% scale, and turn off headers and footers. Review all pages before saving.';
  window.print();
});
window.addEventListener('beforeprint', () => {
  printTitle = document.title;
  document.title = pdfTitle();
});
window.addEventListener('afterprint', () => {
  document.title = printTitle;
  updateMeasurements();
});
window.addEventListener('beforeunload', (event) => {
  if (!isDirty()) return;
  event.preventDefault();
  event.returnValue = '';
});

new ResizeObserver(updateMeasurements).observe(viewport);
window.addEventListener('studio:workspace', () => requestAnimationFrame(updateMeasurements));
render();
