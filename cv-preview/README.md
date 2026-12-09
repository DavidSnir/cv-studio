# CV Preview

A local, two-pane Markdown editor and live HTML CV preview, an inventory graph with a memory editor, plus a headless Markdown-to-PDF CLI. Both PDF paths use the same renderer and A4 print styles. The editor includes Editorial and Modern styles, compact spacing, saving to the imported document, Markdown download, and browser PDF export. On narrow screens the panes stack.

The **Job search** tab connects to the [Serper + Comeet Job Hub](../job-hub/README.md) for explicitly requested searches and saved results. A separate [Comeet application flow](#comeet-applications) supports reviewed form answers and an existing PDF. The standalone search CLI remains read-only toward employers. The optional [Telegram bot](../telegram/README.md) reuses the Job Hub bridge, the application controller below, and the same duplicate-attempt records.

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

1. Every fresh load or refresh starts empty, with a **Choose a CV** prompt; no document is opened or restored automatically. Click **Choose a CV** or **Open Markdown** to list your applications with the same company, role and status as **My resumes**, and choose a version. **Browse folders** shows this project's `agent/resumes/` folder (a fresh clone has none; it then lists as empty), which also opens directly when there are no applications. Opening **My resumes** or the picker adds a row for each new resume folder. Select a `resume.md`, choose **Browse other files** for a file elsewhere, or paste Markdown into the editor. The fictional example is available only through **Load fictional example** in the structure guide.
2. Use `#` for your name, `##` for sections, `###` for entries, and hyphen bullets. The editor shows larger headings, **bold**, *italic*, strikethrough, links, and code styling as you type. Markdown markers remain visible and editable; this is styled source, not a rich-text conversion. It supports line wrapping and standard undo/redo shortcuts. A paragraph of italic text after an entry heading is styled as date/location metadata in the CV preview. Styling never rewrites your text.
3. Choose a style, spacing, and direction (defaults: Modern style, Compact spacing; the PDF CLI and `cv-fit` use the same defaults). **Auto** (default) uses the first strong directional character in the rendered CV to detect LTR or RTL, including Hebrew and Arabic. Choose **LTR** or **RTL** to override it (for example, a Hebrew CV beginning with an English name). Direction applies to the editor, preview, and browser PDF, including list indentation, quotes, and tables; app controls stay in English. These display settings do not change or get saved into your Markdown. The CLI automatically detects document direction. Longer documents flow onto more pages when printed; the on-screen sheet is continuous, not an exact page-break preview. An overflow notice flags content longer than one A4 sheet.
4. Click **Export PDF**, choose **Save as PDF**, A4 paper, 100% scale, and disable browser headers and footers. The suggested filename combines the application folder (company/role) and profile name, e.g. `acme-junior-engineer - Alex Morgan.pdf`. Files opened through **Browse other files** use their filename instead of the application folder; generic names such as `resume.md` and pasted drafts fall back to the profile name. Invalid filename characters are removed. Your browser controls the final filename. Review the browser's print preview before saving. PDF export is a print dialog, not a silent download. CLI exports still use the explicit `--output` path.
5. Click **Save** (or **Ctrl+S / Cmd+S**) to write edits to the imported document. **Download .md** downloads a separate copy. Opening and editing alone never changes a source file.

### Inventory graph

Switch between the **CV editor** and **Inventory graph** tabs in the app header (or use Left/Right while a tab is focused). The graph fills the whole page below the header, not a pop-up; the legend runs along its bottom edge, and details and editing sit in a side panel that **Side panel** hides or shows (choosing a dot reopens it; on narrow screens it stacks under the graph). It loads your career memory (see [Career memory and the memory editor](#career-memory-sqlite-and-the-memory-editor) below) through the local Vite server (`npm run dev` or `npm run preview`) on your first visit. Only when no memory database exists does it fall back to the pre-import YAML archive in `agent/inventory/*.yaml`, as described in the rest of this list; a missing folder then shows an empty graph. It is unavailable in a standalone static deployment. `profile.yaml` is excluded: contact fields are not graph nodes.

- Each stable entry `id` becomes a category-colored dot in an Obsidian-style, force-directed layout: connected dots attract, unrelated dots repel, and the graph settles naturally. More connected dots are larger. Click a dot, or Tab to it and press Enter, to inspect its recorded facts and navigate outgoing or incoming connections. Hover highlights its neighborhood.
- Dashed arrows represent `related_ids` associations; solid arrows represent `evidence_ids` references. Arrows point from the referring entry to the referenced ID. Neither line type verifies a claim or establishes skill proficiency; the [inventory data model](../agent/docs/data-model.md) still governs evidence.
- Search by name, ID, or category to show matching entries and their immediate neighbors. Drag a dot to move it and watch its neighbors react; release to let the graph settle. Drag the background to pan, scroll or use **+ / −** to zoom, and **Fit graph** to reset the view. Reduced-motion preferences disable automatic settling animations.
- Private entries and their connections are hidden initially; **Show private entries** reveals them with a private label. This is a display filter, not access control: opening the graph reads all category entries into the local browser, and integrity messages can mention private IDs. Supporting-source locations are not rendered or opened; no source documents or URLs are fetched.
- **Reload inventory** re-reads the source (memory, or the YAML in fallback mode). Malformed files, invalid entries, missing references, and duplicate IDs are reported rather than silently treated as an empty inventory. Ambiguous duplicate entries and their connections are omitted. Category symlinks are rejected. Limits: 1 MB per file, 5 MB total, and 1,000 entries.
- The view is read-only for the YAML source. It never edits inventory or resumes and is excluded from CV printing. Switching tabs preserves your graph filters and selection and your CV's unsaved edits. The simulation pauses while the editor tab is active. Data and positions stay only in page memory until refresh; they are not saved to disk or browser storage.

#### Career memory (SQLite) and the memory editor

When the memory database exists (`memory.sqlite3` in `CV_STUDIO_DATA`, default `data/`; see [ADR 001](../docs/adr/001-memory-in-sqlite.md)), the graph reads it through `@cv-studio/core/memory` instead of the YAML files. Nodes are entries and skills; `profile` (your contact details) is never a node. Edges are typed links, each type with its own colour **and** dash pattern, listed in a legend along the bottom of the graph: done during, part of, demonstrates, follow-up of, related. Selecting a node shows its facts and links. If the database file does not exist, the graph falls back to the YAML reader above and the editor says "Memory is not imported yet". Reading never creates a database.

The **Memory editor** in the side panel lets you add, edit and delete entries, facts, links (with their type) and preferences. Nothing is written when you press **Review change**: the server only *proposes* the change, and a dialog shows the exact diff and any warnings. **Approve** commits it (recorded as actor `cv-preview`); **Discard**, Escape, or closing the dialog leaves memory untouched. A proposal the core rejects shows its errors next to the form and opens no dialog. If memory changed elsewhere (for example from the CLI) after you opened the review, Approve is refused as stale; discard it and make the change again. Private entries still appear only under **Show private entries**, and the diff always shows private content to you as stored, so do not share screenshots of it.

The endpoints are served by the local servers only (`make on`, or Vite in development): `GET /__cv-preview/inventory` (graph), `GET /__cv-preview/memory/entry?id=…` (details with facts; source references are never returned), and `POST /__cv-preview/memory/{propose,commit,discard}`. The inventory endpoint applies the same guard as the memory routes whenever it serves the memory graph (the YAML reader keeps its older same-origin check). Reads open the database read-only, so they never create, migrate or write it. `/propose` accepts only the editor's operations (entries, facts, links, preferences), never the profile or sources, and `/commit` and `/discard` act only on proposals this server process issued. All memory routes accept loopback hosts and same-origin requests carrying the `X-CV-Studio: memory` header, JSON bodies up to 256 KB and at most 50 changes, and answer failures with a uniform `{ code, error }` body. The editor has no access to SQL or to the database file; the graph is limited to 1,000 nodes.

### Job search

Open the **Job search** tab. Opening it reads local saved jobs only—it does **not** start a paid
search. Set up `job-hub/` as described in its [setup section](../job-hub/README.md#setup) and
configure `SERPER_API_KEY` locally in `job-hub/.env`.
The existing SQLite jobs are shared with the CLI. No Docker or separate Python HTTP server is needed.
Use **Reload saved jobs** to reconnect after updating settings.

1. Enter job keywords, e.g. **Junior DevOps**, and click **Search Comeet**. The country target defaults
   to `il`. Each input word gets its own `intitle:` operator, e.g. **DevOps Junior** becomes
   `site:comeet.com/jobs/ intitle:DevOps intitle:Junior Israel`. This works for any role, with
   no quoted phrase, role-specific additions, or broader fallback queries.
   Pages/query defaults to 1, and the maximum Serper request attempts to 6 (including retries). Limits
   are editable up to 3 pages/query and 18 attempts. Clicking Search explicitly approves those public
   requests and their possible API-credit cost. Searches may take several minutes and keep running if you reload or close the page (the tab shows the progress when you return); duplicate searches
   are blocked and failed requests are never automatically resubmitted by the UI.
2. Read the list of **extracted jobs**, not raw Google matches or company boards. Select a card to
   read its original description, separate requirements when available, verification status, dates,
   and posting link. Missing fields and application URLs are not guessed. Unknown seniority remains
   included unless you explicitly filter it out. Country targeting is not a hard job-location filter.
3. Review the report for Google result and extracted-job counts, new/updated jobs, actual request
   attempts, provider-reported credits, uncertain/missing credit counts, query stop reasons, limits,
   and extraction failures. A partial or empty search is not proof that no jobs exist. Coverage is
   never exhaustive; public page presence does not independently establish active status.
4. Switch between **Latest search** and **Saved jobs · no credits**. Saved keyword, company, location,
   seniority, and date filters plus pagination query SQLite only. Both modes and unsaved CV edits
   remain in page memory across tab switches. The latest report is not restored after a page reload;
   persisted jobs remain available in Saved jobs.
5. Select a job and click **Remove opportunity**, then confirm, to delete its saved local record
   and discovery links. Both Saved jobs and Latest search remove the card; the original search report
   remains a historical count. This uses no credits and does not affect the employer's posting.
   Raw search history is retained, and a future search may discover and save the opportunity again.
   Removal is disabled during a search or another removal.
6. Jobs are listed newest first by **Date found** (default) or **Last seen**, and every card and detail
   shows both dates. Select a job and use **Tracker** to log a dated status (interested, applied,
   interview, offer, rejected, withdrawn) with an optional note. The **Tracker** view lists tracked
   jobs by latest status date, with status filters and a per-job timeline; entries can be removed.
   Tracking is local SQLite only (`tracked_jobs`, `tracking_events`), uses no credits, sends nothing
   to employers, and survives removing the saved opportunity. It records what you tell it; it does
   not detect applications or employer replies.

**Search boards** is a separate search of Indeed (Israel) and LinkedIn: keywords, a location, 1–25
results per site, and either or both sites. It needs no Serper key or login and runs only when pressed.
Your keywords and location go to those sites, whose terms prohibit automated access; they may
rate-limit or block this computer ([ADR 005](../docs/adr/005-jobspy-boards.md)). The report counts
results per site and says when one failed. Results are saved with the other jobs; filter them by
**Source**. Applying through CV Studio stays Comeet-only.

The search server invokes only a fixed Python module with bounded JSON over stdin. `.env` is read on the
server and only documented backend settings are loaded; exported process settings take precedence.
The API key is never sent to browser code or included in status responses, progress, localStorage,
or raw error logs. The routes are loopback-only, same-origin, no-store, and expose only status,
saved listings, details, confirmed local removal, and explicitly approved searches—not commands, request-selected file paths,
uploads, account login, or application submission. Applications use the separate flow below, not these search routes. Job text is sanitized before display; scripts,
images, embedded content, and unsafe links are removed. Following a posting link is a separate user
action. CV editing and inventory files are not read or sent by this integration.

The UI uses HTTP extraction, not the CLI's optional browser renderer. Searches have a ten-minute
server timeout. Disconnecting terminates the owned Python request; already committed jobs survive,
but the final usage report may be incomplete. Reload saved jobs before retrying after a timeout or
disconnect. The integration works with local `npm run dev` / `npm run preview`, not static hosting.

### Comeet applications

1. In **Job search**, select **Apply through CV Studio** on a saved Comeet job, or paste a direct
   Comeet posting URL into **Apply through Comeet**. This works without a Serper key or a saved job.
2. Click **Load application form**. A separate visible, fresh browser opens the real posting and
   embedded application form. Edge, Chrome, then bundled Playwright Chromium are tried locally;
   no browser is downloaded. If needed, install Chromium explicitly with `npx playwright install chromium`.
3. Enter answers in CV Studio and select an existing PDF up to **5 MB** with a simple `.pdf` filename.
   Use international phone numbers, including `+` and the country code. Read the original form text
   and privacy links. Contact details are not imported from inventory; consent starts unchecked.
4. Click **Review application**, inspect all answers, consent choices, employer/position, and filename,
   then check the explicit approval box and click **Submit application**. Editing an answer or
   replacing the PDF invalidates review. Selecting a file or reviewing alone does not upload it.
5. Complete any CAPTCHA manually in the separate browser, then click **Check application status**.
   Use that browser for verification only: do not edit answers or click Submit again. CV Studio reports
   confirmed submission only after the page displays its dedicated success panel and the application
   request received a successful HTTP response. HTTP 200 alone is not confirmation.
6. **Close application** discards the local form/session and closes its browser; it cannot recall a sent
   application. Only one application session is active per local server. Sessions expire after about
   fifteen minutes, and the owned browser is also closed when the local server shuts down.

**Privacy and transmission:** Form loading contacts Comeet and allowed static dependencies, but sends
no candidate details or PDF. Answers and the chosen PDF reach the local server only after final approval;
the controller then fills the real form and lets its own multipart request send them to Comeet. Resume
and inventory folders are never read. PDF validation checks filename, size, and signature/end marker,
not malware, document content, or ATS compatibility. File bytes, answers, cookies, and iframe tokens are
not saved by CV Studio; browser contexts are temporary. The employer/Comeet receives and may retain
submitted data under its own policies. The local app does not embed or execute employer HTML.

**No automatic resubmission:** The controller blocks repeat application POSTs, including Comeet's
page-level retries. Before the single outbound request, it atomically writes a minimal attempt record
(posting URL, hashed job identity, attempt ID, status, time) under Git-ignored `cv-preview/.local/`.
An uncertain or confirmed attempt blocks another submission for that job, including after a restart or
from a second server. A lost response, disconnect, or timeout may mean the employer received it:
check status or verify with the employer instead of retrying. Closing a browser cannot undo transmission.
Keep the attempt records; deleting them removes duplicate protection. Records contain no answers,
contact fields, filenames, or PDF bytes. A normal browser/manual application is outside this protection.
The [Telegram bot](../telegram/README.md) imports this same controller and writes to the same
`cv-preview/.local/` attempt store, so either surface blocks a duplicate automated submission of the
same job. Changes to application behavior or attempt-record format affect both surfaces.

**Compatibility:** Supports standard text/email/phone/URL/number/date fields, textareas, single selects,
radio questions, checkboxes, and one resume PDF. Unsupported widgets, hidden required questions,
required extra attachments, or changes to the reviewed field schema block submission. Login, LinkedIn
application, additional post-submission questionnaires, external redirects, non-Comeet careers pages,
and CAPTCHA automation are unsupported. Restricted layouts may need manual completion. Navigation
and upload destinations are allowlisted, third-party trackers and WebSockets are blocked, and local
routes enforce loopback, same-origin, bounded requests, and no caching. This is not a hardened browser
sandbox against a compromised allowed site or DNS rebinding. Review applicable site terms yourself.

A read-only live check on **2026-10-24** loaded the supplied Rapyd NOC student posting through this
controller and identified nine supported fields, including both referral questions and optional retention
consent. No candidate data, attachment, verification interaction, or application was sent. Live upload,
CAPTCHA completion, and employer-side acceptance remain unverified; automated submission checks use
synthetic local forms with mocked network responses only.

### Save to the original document

- **Opened from `agent/resumes/`:** Save updates that selected file through the local server. It does not create a new application version or update `gaps.md`. Saving explicitly edits the chosen version in place; download a copy instead if you want to preserve it unchanged. The agent's generation/versioning rules remain unchanged.
- **Opened through Chrome/Edge's system picker:** Save requests write permission and writes back through the imported file handle.
- **Opened through a standard file input, or starting from the example:** **Save as…** lets you choose the original file (or another destination) once in supporting browsers. Subsequent saves target that chosen file. Browsers without this capability can still use **Download .md**; the app will explain that it cannot overwrite the imported file.
- Saves are manual, not automatic. Canceling, denied permissions, and write failures keep edits in the editor. Project saves check the opened file's revision and native saves compare the last-read contents before writing; detected external changes are not overwritten. Download your edits before reopening a conflicting file. Project saves write a temporary file before replacing the original and serialize competing saves from app tabs.
- The saved indicator applies only to text actually written. Edits typed during a save remain unsaved. Downloading a copy does not mark edits to a writable original as saved.

**Default folder:** The in-app file browser always starts at this project's `agent/resumes/`, regardless of where you last opened a file. It works through the local Vite server (`npm run dev` or `npm run preview`); a standalone static deployment can only use **Browse other files**. That secondary OS picker remembers its last folder in supporting Chrome/Edge profiles. Canceling leaves the document unchanged.

The preview uses a single reading flow, selectable text, local system fonts, and clickable safe links. Print CSS removes the application UI and screen scaling, sets 16 mm page margins, and discourages breaks immediately after headings. Pagination and fonts can vary by browser and operating system. No ATS-compatibility guarantee is made.

## Privacy and boundaries

### CV editor, graph, and PDF export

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

`npm test` runs CLI/server checks against temporary synthetic folders, then browser tests with mocked project documents, inventory graphs, job-search responses, and native file handles. It never writes fixtures into real inventory, resume, or export folders or spends Serper credits. Checks cover PDF output, file validation, overwrite/conflict protection, path escapes, cross-origin requests, inventory integrity, editing/saving, safe rendering, print/mobile layout, graph interactions, and preservation of unsaved edits. Job search adds lazy loading, explicit paid-search approval, request limits, saved filters/pagination, details, honest partial reports, credential isolation, concurrency/disconnect handling, and safe content tests. Application checks cover local review/approval, form/PDF validation, real-browser iframe handling against synthetic responses, destination restrictions, page retry blocking, attempt persistence, duplicate protection, and lost-response reconciliation; no live applications are sent. Python bridge/SQLite integration tests live in `../job-hub/tests/` and use synthetic databases and mock HTTP only.

Browser tests use installed Microsoft Edge by default. Set `$env:PLAYWRIGHT_CHANNEL = "chrome"` to use installed Chrome instead. For bundled Chromium, run `npx playwright install chromium` and set `$env:PLAYWRIGHT_CHANNEL = "chromium"`. Native picker folder memory and write permissions are tested with mocked APIs, not by automating operating system dialogs.

## Page-fit check

`cv-fit` renders Markdown with the same renderer and A4 print styles as the PDF export and reports whether it fits one page. It writes nothing.

```powershell
node cv-preview/bin/cv-fit.js "path/to/resume.md"
Get-Content draft.md | node cv-preview/bin/cv-fit.js --stdin --json
```

Exit code **0** means one page, **2** means it renders but is longer, **1** means invalid arguments or failure. `--json` prints `fits`, `pages`, `overflowMm` (negative when there is free space), `overflowPercent`, `overflowLines` (body lines to cut), `freeLines`, `words` and per-section `sections` sizes. Accepts `--style`, `--spacing` and `--browser` like the PDF export. Results depend on the installed browser and fonts.

## Job board funnel

The Job search tab opens with a flow diagram of every saved Indeed and LinkedIn posting and the filters that trim it: senior or graded titles, postings that ask for more than 2 years or state no level, and titles that are not software, DevOps or AI work. The last block is the matches the Telegram watch sends. Pick Past 24 hours, Past 7 days or All saved; the diagram refreshes every 10 seconds while the tab is open and right after a search. Click a block to list its postings, or open Table view for the numbers.

The counts come from `GET /__cv-preview/jobs/funnel?hours=` (read-only, no network access): Job Hub classifies each saved posting with the same rule the watch uses (`job-hub/src/job_hub/boards.py`), so old postings are counted by the current rule without changing the database.
