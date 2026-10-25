# CV Studio

A file-based resume workflow powered by OpenCode. Rich, linked YAML career facts and a job description supplied in chat become a tailored English entry-level resume for Israel, plus a gap report.

The resume agent remains a file-based workflow with no additional model API integration. An optional, separate [CV Preview app](cv-preview/README.md) provides a local Markdown editor, live HTML preview, and browser or command-line PDF export.

## Two workspaces

- **Develop here:** Root `AGENTS.md` and `.opencode/skills/cv-studio-dev/` guide changes to the project. See [CV Preview setup and checks](cv-preview/README.md) for application development.
- **Run in `agent/`:** Its own `AGENTS.md` and `.opencode/skills/cv-studio-run/` guide inventory collection and resume generation. See the [agent instructions](agent/README.md).

Start a new OpenCode session from the appropriate directory. Parent instructions remain applicable; the instructions explicitly distinguish development from runtime tasks.

## Local setup

Prerequisites: Node.js 22.12+ for CV Preview and Python 3.12+ for Job Hub. PDF export and browser
checks use an installed Edge or Chrome. Run each command block below from the project root.

Install CV Preview's dependencies:

```powershell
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

## Start using the agent

From this directory, in PowerShell:

```powershell
Set-Location .\agent
opencode
```

Then ask:

> Help me build my career inventory. Interview me and propose YAML updates for approval.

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

Open the printed local URL and click **Open Markdown** to browse `agent/resumes/` by default (or **Browse other files** for a file elsewhere). Edit a selected `resume.md` alongside a styled A4 preview. **Save** (Ctrl+S / Cmd+S) writes back to that document; **Download .md** saves a separate copy. Saving explicitly edits the selected version in place; it does not create a new version or update the inventory or other artifacts. **Export PDF** opens the browser's print dialog; choose **Save as PDF**. See [setup, privacy, and printing notes](cv-preview/README.md).

Switch to the **Inventory graph** tab to explore your inventory as category-colored dots connected by `related_ids` and `evidence_ids`. The Obsidian-style graph moves dynamically: drag dots and their neighbors react. Search, zoom, pan, and click entries to inspect their facts. This local view is read-only; switching back to **CV editor** preserves your unsaved edits. See [graph controls and privacy](cv-preview/README.md#inventory-graph).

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

## Research

[Original report](deep-research-report.md) is preserved. The agent follows a [distilled writing guide](agent/docs/writing-guide.md), not the entire report on every run. This guide does not certify ATS compatibility or predict hiring outcomes.

The initial inventory is empty. Review personal and military information before putting it into any AI tool, source repository, or generated document.
