# CV Studio

A local resume workflow. Rich, linked career facts in a local memory database and a job description supplied in chat become a tailored English entry-level resume for Israel, plus a gap report.

The resume agent runs in OpenCode. An optional, separate [CV Preview app](cv-preview/README.md) provides a local Markdown editor, live HTML preview, and browser or command-line PDF export. An optional [Telegram bot](telegram/README.md) adds scheduled job digests, interactive browsing, resume drafting through OpenCode, and reviewed Comeet applications.

## Screenshots

Every screenshot uses synthetic data only: a fictional candidate and invented companies. Regenerate them with `node scripts/capture-screenshots.mjs` from a fresh clone (it refuses to run next to real resumes).

| CV editor | Inventory graph |
| --- | --- |
| ![CV editor with live preview](docs/screenshots/cv-editor.png) | ![Career memory as a connected graph](docs/screenshots/inventory-graph.png) |

| Job board funnel | Saved jobs |
| --- | --- |
| ![Job board funnel](docs/screenshots/job-search-funnel.png) | ![Saved jobs list](docs/screenshots/job-search-saved.png) |

![My resumes tracker](docs/screenshots/my-resumes.png)

## Two workspaces

- **Develop here:** Root `AGENTS.md` routes development tasks. Use OpenCode (`.opencode/skills/cv-studio-dev/`) or Claude Code (`.claude/commands/cv-studio-dev.md`, invoke with `/cv-studio-dev`). See [CV Preview setup and checks](cv-preview/README.md) for application development.
- **Run in `agent/`:** Its own `AGENTS.md` and `.opencode/skills/cv-studio-run/` guide inventory collection and resume generation (OpenCode only). See the [agent instructions](agent/README.md).

Open the appropriate directory in your AI coding tool. Parent instructions remain applicable; the instructions explicitly distinguish development from runtime tasks.

## Local setup

Prerequisites: Node.js 22.14+ (career memory, CV Preview, and the Telegram bot), Python 3.12+ for Job Hub, and an installed Edge or Chrome for PDF export and browser checks. Run each command block below from the project root.

Install the root packages (career memory, the `cvs` CLI, and the memory server OpenCode starts from `agent/`), then CV Preview's dependencies:

```powershell
npm install
cd cv-preview
npm install
```

Install the Job Hub backend into `job-hub/.venv`. CV Preview runs that environment's Python directly, so the virtual environment must live at `job-hub/.venv`; there is no separate Python server to start.

With `uv` installed:

```powershell
cd job-hub
uv sync --extra dev
```

Without `uv`, create the same environment with Python's built-in tooling:

```powershell
cd job-hub
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e ".[dev]"
```

Configure live job search (optional):

```powershell
cd job-hub
Copy-Item .env.example .env
# Edit .env locally and set SERPER_API_KEY. Never commit this file or paste the key into chat.
```

Without a key, CV Preview still lists saved jobs and public-page CLI checks work, but **Search Comeet** is disabled. The CLI does not read `.env` automatically; export the settings in your shell before running it. CV Preview reads `job-hub/.env` for the Job search tab.

Start CV Preview:

```powershell
cd cv-preview
npm run dev
```

Open the printed local URL (normally `http://127.0.0.1:5173/`).

### Turn the whole studio on or off

After local setup **and** [Telegram configuration](telegram/README.md#setup), run from the project root
with GNU Make installed:

```powershell
make on       # Start CV Preview and Telegram in the background
make status   # Show each process and its log location
make off      # Stop both; preserve all saved data
make restart  # Reload code and environment settings
```

`make on` builds the UI and serves it with its API from one small local server
(`cv-preview/server/app.js`); no Vite server runs. `make doctor` checks what this computer is missing,
and `http://127.0.0.1:5173/__cv-preview/health` answers while the studio is up. After changing UI code,
`make restart` rebuilds it.

Aliases: `make up` / `make start` and `make down` / `make stop`. Without Make, use
`node scripts/studio.mjs on` (or `off`, `restart`, `status`). Startup checks both packages, the
Job Hub virtual environment, and Telegram settings before launching. Preview uses
**http://127.0.0.1:5173/** and refuses to silently switch ports. Repeated `make on` does not start
duplicate managed processes. If startup fails, newly started services are stopped again.
Logs and private process-control files live in Git-ignored `.local/studio/`.

Job Hub needs no separate server; the UI and bot invoke it on demand. PDF export and application
browsers are also started only when needed. Starting Telegram enables its configured digest schedule and the Indeed and LinkedIn watch
(every 10 minutes, no Serper credits; `WATCH_ENABLED=false` turns it off; see
[telegram/README.md](telegram/README.md#job-board-watch)), and may run a missed digest within its catch-up window; this can spend Serper credits.
Startup waits for that catch-up to finish, which can take several minutes; logs show its progress.
`make off` stops the managed UI and bot, not a shared OpenCode service or your OpenCode editor session.
It never deletes inventory, resumes, PDFs, profiles, databases, or application-attempt records.
Save unsaved browser edits and finish any in-flight application before stopping; shutdown cannot recall
a submission, and uncertain applications must not be resubmitted automatically.

Use one launcher at a time: stop any foreground `npm run dev` / `npm start` processes first.
If you installed Telegram's optional **CV Studio Telegram** logon task, remove it using
`telegram/scripts/uninstall-autostart.ps1` before switching to these commands. The Make launcher
does not adopt other processes, install autostart, or change scheduled tasks. It requires your
logged-in desktop session for visible application browsers. For UI-only use, the existing
`cd cv-preview; npm run dev` workflow remains available.

Launcher checks use temporary synthetic services only: `make test-launcher`.

### Verify the setup

From the project root:

```powershell
cd cv-preview
npm run build
npm test
```

```powershell
cd job-hub
.\.venv\Scripts\python.exe -m pytest -q
.\.venv\Scripts\python.exe -m ruff check src tests examples main.py
.\.venv\Scripts\python.exe examples\fixture_demo.py
```

```powershell
cd telegram
npm test
```

## Start using the agent

From this directory, in PowerShell:

```powershell
Set-Location .\agent
opencode
```

Then ask:

> Help me build my career inventory. Interview me and propose memory updates for approval.

Once facts are recorded:

> Create a resume for this job using my inventory: [paste the full job description]

The text in brackets above is a chat instruction example, not candidate data.

Outputs go to `agent/resumes/<company-role>/v<N>/resume.md` and `gaps.md`. Earlier versions remain unchanged.

## Preview and export a CV

After [local setup](#local-setup), start CV Preview:

```powershell
cd cv-preview
npm run dev
```

Open the printed local URL and click **Open Markdown** to pick a resume version from your applications, or browse `agent/resumes/` (or **Browse other files** for a file elsewhere). Edit a selected `resume.md` alongside a styled A4 preview. **Save** (Ctrl+S / Cmd+S) writes back to that document; **Download .md** saves a separate copy. Saving explicitly edits the selected version in place; it does not create a new version or update the inventory or other artifacts. **Export PDF** opens the browser's print dialog; choose **Save as PDF**. See [setup, privacy, and printing notes](cv-preview/README.md).

Switch to the **Inventory graph** tab to explore your career memory (`data/memory.sqlite3`) as category-colored dots connected by typed links; without a memory database it falls back to the `agent/inventory/` YAML. The Obsidian-style graph moves dynamically: drag dots and their neighbors react. Search, zoom, pan, and click entries to inspect their facts. Edits go through a review dialog and are saved only when you click **Approve**; switching back to **CV editor** preserves your unsaved edits. See [graph controls and privacy](cv-preview/README.md#inventory-graph).

### Export from the CLI or an agent

After installing `cv-preview` dependencies, run from the project root:

```powershell
node cv-preview/bin/cv-to-pdf.js "path/to/resume.md" --output "agent/exports/resume.pdf" --json
```

This uses the same CV renderer and print styles, without a running editor or print dialog. It preserves the Markdown input and refuses to overwrite an existing PDF unless `--overwrite` is supplied. See [CLI setup and options](cv-preview/README.md#command-line-pdf-export).

## Job discovery

Job discovery uses a fresh [Serper + Comeet backend and CLI](job-hub/README.md), with a
[Job search tab in CV Preview](cv-preview/README.md#job-search). Searches run only when explicitly
requested; saved results use SQLite. It does not read career inventory or resumes or submit applications.
Complete [local setup](#local-setup) and set `SERPER_API_KEY` in `job-hub/.env` before using **Search
Comeet**; saved jobs and direct public-page checks work without a key. See [Job Hub setup](job-hub/README.md#setup)
for CLI details.

For applications, CV Preview provides a separate [Comeet form flow](cv-preview/README.md#comeet-applications):
load a posting, enter answers, select an existing PDF, review, and explicitly approve upload/submission.
Verification is manual and uncertain submissions are never automatically retried. The search backend
and CLI remain read-only toward employers.

## Telegram assistant

The optional [Telegram bot](telegram/README.md) puts the same workflow into a private chat: scheduled
or confirmed manual Comeet searches, saved-job browsing, OpenCode resume drafts and revisions, PDF
delivery, and Comeet submission after explicit approval of a specific PDF. It uses Job Hub for search
and saved jobs, and reuses CV Preview's application code and duplicate-attempt records. Job Hub itself
remains read-only toward employers.

Setup and operation are documented in [telegram/README.md](telegram/README.md). In short:

```powershell
cd telegram
npm install
Copy-Item .env.example .env
# Edit .env: TELEGRAM_BOT_TOKEN, TELEGRAM_USER_ID, search, schedule, and OpenCode settings.
npm start
```

The bot accepts only the configured numeric user ID in a private chat. Contact details live only in
`telegram/.local/application-profile.json` and are never sent to the drafting model. Required custom
questions, consent, demographic fields, unsupported widgets, a missing profile, or a changed form
fall back to a manual application; CAPTCHAs are never automated. Failed searches, drafts, and
uncertain submissions are not retried automatically. Scheduled digests require a logged-in Windows
session because the Comeet form opens in a visible browser; install the optional Task Scheduler task
to start the bot at logon.

## Personal data

Your career data stays on your machine and is git-ignored, so a fresh clone contains none of it:

- `agent/inventory/`, `agent/resumes/`, `agent/exports/`
- `cv-preview/.local/`, `telegram/.local/` (profiles, state, attempt records), `job-hub/data/` (SQLite), `data/` (career memory, `memory.sqlite3`)
- `.env` files

Back it up with `make backup`. It copies the folders above (those that exist) into `<destination>/<YYYY-MM-DD-HHMMSS>/` with the same relative paths, and prints the files copied per folder. The destination is `make backup DEST=<folder>`, else `CV_STUDIO_BACKUP_DIR`, else `~/cv-studio-backups` (`%USERPROFILE%\cv-studio-backups` on Windows). It refuses a destination inside the repository and never overwrites an existing backup. SQLite files are copied with `VACUUM INTO`, which gives one consistent file (no `-wal`/`-shm` leftovers) even while the bot is running. This needs `node:sqlite`, which Node below 22.13 only has behind `--experimental-sqlite` (`make backup` passes it). If a database is locked the backup reports an error and exits non-zero instead of copying a partial file; without `node:sqlite` it copies the database with its `-wal`/`-shm` files and warns, so run `make off` first. `.env` files hold secrets and are not copied; keep them in a password manager.

To restore, stop the studio (`make off`) and copy the folders from the backup back to the same paths in the repository.

## Research

[Original report](deep-research-report.md) is preserved. The agent follows a [distilled writing guide](agent/docs/writing-guide.md), not the entire report on every run. This guide does not certify ATS compatibility or predict hiring outcomes.

Review personal and military information before putting it into any AI tool, source repository, or generated document.
