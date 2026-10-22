# CV Preview

A local, two-pane Markdown editor and live HTML CV preview, a read-only inventory graph, plus a headless Markdown-to-PDF CLI. Both PDF paths use the same renderer and A4 print styles. The editor includes Editorial and Modern styles, compact spacing, saving to the imported document, Markdown download, and browser PDF export. On narrow screens the panes stack.

## Run

Requires Node.js 22.12+ and npm. In PowerShell, from the project root:

```powershell
cd cv-preview
npm install
npm run dev
```

Open the local URL printed by Vite (normally `http://127.0.0.1:5173`). To create a static build, run `npm run build`; `npm run preview` serves that build locally.

## Command-line PDF export

After installing dependencies, run this from the project root (replace the input path with an existing CV):

```powershell
node cv-preview/bin/cv-to-pdf.js "path/to/resume.md" --output "agent/exports/resume.pdf"
```

For agent-friendly JSON output and alternate styling:

```powershell
node cv-preview/bin/cv-to-pdf.js "path/to/resume.md" --output "agent/exports/resume.pdf" --style modern --spacing compact --json
```

From an OpenCode session working in `agent/`, the equivalent command is:

```powershell
node ../cv-preview/bin/cv-to-pdf.js "resumes/company-role/v1/resume.md" --output "exports/company-role-v1.pdf" --json
```

The CLI needs no running editor, app server, GUI window, or print dialog. It bundles the shared renderer in memory and prints in a headless browser with network requests blocked. It reads the input without changing it. The output path is required, parent directories are created, and existing PDFs are refused unless you explicitly pass **`--overwrite`**. Other files are not modified. Use `--help` for the complete command interface.

`--browser auto` tries installed Edge, installed Chrome, then Playwright's bundled Chromium. If none is available, install a browser or run `npx playwright install chromium` from `cv-preview/`, then use `--browser chromium`. No browser download happens during an export. `--browser edge` or `--browser chrome` selects an installed browser explicitly.

Exit code **0** means a PDF was written; **1** means invalid arguments or export failure. With `--json`, success is a single JSON object on stdout (`input`, `output`, `bytes`, `style`, `spacing`, `browser`); failures are a JSON error on stderr, with stdout empty. PDF layout can vary across installed browsers/fonts and can span multiple pages. Check the resulting PDF before submission; there is no one-page or ATS guarantee.

For agent-run exports, follow the [optional PDF artifact contract](../agent/docs/artifact-contract.md#optional-pdf-exports). PDF conversion is separate from generating or revising career content.

## Use

1. Every fresh load or refresh starts empty, with a **Choose a CV** prompt; no document is opened or restored automatically. Click **Choose a CV** or **Open Markdown** to browse this project's `agent/resumes/` folder and its application/version subfolders. Select a `resume.md`, choose **Browse other files** for a file elsewhere, or paste Markdown into the editor. The fictional example is available only through **Load fictional example** in the structure guide.
2. Use `#` for your name, `##` for sections, `###` for entries, and hyphen bullets. The editor shows larger headings, **bold**, *italic*, strikethrough, links, and code styling as you type. Markdown markers remain visible and editable; this is styled source, not a rich-text conversion. It supports line wrapping and standard undo/redo shortcuts. A paragraph of italic text after an entry heading is styled as date/location metadata in the CV preview. Styling never rewrites your text.
3. Choose a style and spacing. Longer documents flow onto more pages when printed; the on-screen sheet is continuous, not an exact page-break preview. An overflow notice flags content longer than one A4 sheet.
4. Click **Export PDF**, choose **Save as PDF**, A4 paper, 100% scale, and disable browser headers and footers. Review the browser's print preview before saving. PDF export is a print dialog, not a silent download.
5. Click **Save** (or **Ctrl+S / Cmd+S**) to write edits to the imported document. **Download .md** downloads a separate copy. Opening and editing alone never changes a source file.

### Inventory graph

Switch between the **CV editor** and **Inventory graph** tabs in the app header (or use Left/Right while a tab is focused). The graph fills its own workspace, not a pop-up. It loads category files in `agent/inventory/*.yaml` through the local Vite server (`npm run dev` or `npm run preview`) on your first visit. It is unavailable in a standalone static deployment. `profile.yaml` is excluded: contact fields are not graph nodes.

- Each stable entry `id` becomes a category-colored dot in an Obsidian-style, force-directed layout: connected dots attract, unrelated dots repel, and the graph settles naturally. More connected dots are larger. Click a dot, or Tab to it and press Enter, to inspect its recorded facts and navigate outgoing or incoming connections. Hover highlights its neighborhood.
- Dashed arrows represent `related_ids` associations; solid arrows represent `evidence_ids` references. Arrows point from the referring entry to the referenced ID. Neither line type verifies a claim or establishes skill proficiency; the [inventory data model](../agent/docs/data-model.md) still governs evidence.
- Search by name, ID, or category to show matching entries and their immediate neighbors. Drag a dot to move it and watch its neighbors react; release to let the graph settle. Drag the background to pan, scroll or use **+ / −** to zoom, and **Fit graph** to reset the view. Reduced-motion preferences disable automatic settling animations.
- Private entries and their connections are hidden initially; **Show private entries** reveals them with a private label. This is a display filter, not access control: opening the graph reads all category entries into the local browser, and integrity messages can mention private IDs. Supporting-source locations are not rendered or opened; no source documents or URLs are fetched.
- **Reload inventory** reads external YAML edits. Malformed files, invalid entries, missing references, and duplicate IDs are reported rather than silently treated as an empty inventory. Ambiguous duplicate entries and their connections are omitted. Category symlinks are rejected. Limits: 1 MB per file, 5 MB total, and 1,000 entries.
- The view is read-only. It never edits inventory or resumes and is excluded from CV printing. Switching tabs preserves your graph filters and selection and your CV's unsaved edits. The simulation pauses while the editor tab is active. Data and positions stay only in page memory until refresh; they are not saved to disk or browser storage.

### Save to the original document

- **Opened from `agent/resumes/`:** Save updates that selected file through the local server. It does not create a new application version or update `gaps.md`. Saving explicitly edits the chosen version in place; download a copy instead if you want to preserve it unchanged. The agent's generation/versioning rules remain unchanged.
- **Opened through Chrome/Edge's system picker:** Save requests write permission and writes back through the imported file handle.
- **Opened through a standard file input, or starting from the example:** **Save as…** lets you choose the original file (or another destination) once in supporting browsers. Subsequent saves target that chosen file. Browsers without this capability can still use **Download .md**; the app will explain that it cannot overwrite the imported file.
- Saves are manual, not automatic. Canceling, denied permissions, and write failures keep edits in the editor. Project saves check the opened file's revision and native saves compare the last-read contents before writing; detected external changes are not overwritten. Download your edits before reopening a conflicting file. Project saves write a temporary file before replacing the original and serialize competing saves from app tabs.
- The saved indicator applies only to text actually written. Edits typed during a save remain unsaved. Downloading a copy does not mark edits to a writable original as saved.

**Default folder:** The in-app file browser always starts at this project's `agent/resumes/`, regardless of where you last opened a file. It works through the local Vite server (`npm run dev` or `npm run preview`); a standalone static deployment can only use **Browse other files**. That secondary OS picker remembers its last folder in supporting Chrome/Edge profiles. Canceling leaves the document unchanged.

The preview uses a single reading flow, selectable text, local system fonts, and clickable safe links. Print CSS removes the application UI and screen scaling, sets 16 mm page margins, and discourages breaks immediately after headings. Pagination and fonts can vary by browser and operating system. No ATS-compatibility guarantee is made.

## Privacy and boundaries

- Documents are rendered in the browser. No remote upload, analytics, cloud storage, API key, remote fonts, or model integration. The loopback-only Vite server browses `agent/resumes/` and saves explicitly selected existing text documents there. It sends a file's contents to the local page only when you select it; edited text is sent back only on Save. Paths escaping the resume folder, including symlinks/junctions to outside it, are rejected. The folder API rejects cross-origin browser requests and disables response caching. Files chosen through **Browse other files** are read/written directly in the browser with user permission.
- Document contents are not automatically saved to local storage. The browser may remember the file picker's folder; the current file handle is held only in memory. Save your Markdown before closing or refreshing. A browser warning protects unsaved edits, where supported.
- Markdown files up to 1 MB are supported (`.md`, `.markdown`, `.txt`, UTF-8). Images are omitted (alt text remains), raw HTML is displayed as text, and generated HTML is sanitized. Only HTTP(S), email, and phone links are clickable; following a link leaves the app and may contact its destination.
- The resume file API does not access `agent/inventory/`. A separate read-only inventory endpoint loads the fixed inventory folder only when you open the graph; it rejects cross-origin browser requests and request-selected paths and disables caching. Save updates only the selected resume document, without generating career claims or updating other artifacts automatically. Choose a PDF download location yourself; PDF export is separate from the agent's two-file Markdown contract.
- The CLI reads only its explicit input file, writes only to the explicit output destination (plus a short-lived sibling temporary file), and never opens the inventory or starts the project file API. `agent/exports/` is Git-ignored for personal PDFs.

## Checks

```powershell
npm run build
npm test
```

`npm test` runs CLI/server checks against temporary synthetic folders, then browser tests with mocked project documents, inventory graphs, and native file handles. It never writes test fixtures into the real inventory, resume, or export directories. CLI checks invoke the real command and headless browser for one-page/multi-page PDFs, JSON output, path handling, overwrite protection, input preservation, validation, and blocked embedded requests. Server checks cover opening/saving, stale revisions, competing saves, path traversal, symlink/junction escapes, cross-origin requests, file types, and size limits. Inventory checks cover YAML/list validation, unique and missing IDs, alias safety, relationship types, read-only access, and profile exclusion. Browser tests cover file navigation, editing/styling, save/download behavior, permissions, cancellation, failures, external conflicts, edits during saves, unsafe content, print/PDF generation, mobile width, and graph tabs, search, selection, private filtering, node dragging and neighbor movement, wheel/button zoom, background pan, hidden simulation pausing, reload errors, and preservation of unsaved edits.

Browser tests use installed Microsoft Edge by default. Set `$env:PLAYWRIGHT_CHANNEL = "chrome"` to use installed Chrome instead. For bundled Chromium, run `npx playwright install chromium` and set `$env:PLAYWRIGHT_CHANNEL = "chromium"`. Native picker folder memory and write permissions are tested with mocked APIs, not by automating operating system dialogs.
