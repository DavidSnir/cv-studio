# CV Studio Telegram

A local Telegram bot for one user. It runs scheduled Comeet searches through [Job Hub](../job-hub/README.md), delivers every new job once, browses saved jobs interactively, asks OpenCode to draft or revise a resume, exports a PDF, and submits a direct Comeet application only after the user explicitly approves the PDF.

The bot has no public web server and no heuristic "auto-apply" mode. Approval of a specific PDF authorizes both that file and that one submission. If any form field cannot be filled confidently, the bot stops and returns the posting link for a manual application.

## Prerequisites

- Windows with a logged-in desktop session. The Comeet form opens in a visible Edge or Chrome browser, so scheduled work cannot run while the user is logged out. PDF export uses the same installed browsers headlessly.
- Node.js 22.14 or newer.
- [CV Preview](../cv-preview/README.md) dependencies installed, including `cv-preview/node_modules`. The bot reuses its PDF exporter and application modules.
- [Job Hub](../job-hub/README.md) installed at `job-hub/.venv`, with `SERPER_API_KEY` set in `job-hub/.env` for live searches. Saved jobs and `/jobs` work without a key.
- OpenCode installed and available to `@opencode/client`. The bot creates restricted local sessions for drafting.
- A Telegram bot created with **@BotFather**, and your numeric Telegram user ID. The bot accepts only that ID, only in a private chat.

## Setup

From the project root:

```powershell
cd telegram
npm install
Copy-Item .env.example .env
# Edit .env: set TELEGRAM_BOT_TOKEN and TELEGRAM_USER_ID; review the search and schedule settings.
```

`npm install` installs grammY, croner, and the pinned `@opencode/client` package. Do not commit `.env`; it is ignored by Git.

Start the bot in the foreground:

```powershell
npm start
```

Keep the process running while you want scheduled searches and interactive work. Startup checks report Job Hub, OpenCode, the application profile, and the PDF exporter. A failed backend check does not prevent the bot from starting; `/status` and `/digest` report the problem, and failures are not retried automatically.

## Commands

| Command | Purpose |
| --- | --- |
| `/start` | Welcome, digest schedule, and basic state. |
| `/setup` | Create or update the local application profile. |
| `/profile` | Show the saved profile fields. |
| `/digest` | Confirm and run a manual Comeet search. May spend Serper credits. |
| `/jobs` | Browse saved jobs from SQLite without spending credits. |
| `/status` | Digest schedule, last search, unfinished applications, and backend health. |
| `/stop` | Interrupt the active OpenCode turn. Partial files are kept. |
| `/cancel` | Close the application browser and abandon the current draft/approval/setup. It refuses while a submission is in flight. |
| `/pause`, `/resume` | Disable or re-enable scheduled searches. `/digest` still works while paused. |
| `/help` | List commands in Telegram. |

Job cards and saved-job listings include **Details** buttons. A job detail has **Draft a Resume**. The approval PDF has **Approve & apply**, **Request changes**, **View gaps**, and **Open posting**.

## Digests and delivery

`DIGEST_TIMES` defaults to `08:00,20:00` in `TELEGRAM_TIMEZONE`. The scheduler uses croner and handles daylight-saving changes. `DIGEST_ENABLED=false` disables scheduled runs, but `/digest` remains available.

Delivery identities are stored in `telegram/.local/telegram.sqlite3`. New results are delivered in as many bounded Telegram messages as needed; there is no fixed digest cap that silently drops jobs. Failed deliveries are durably queued by identity, including across restarts, and read back from Job Hub before the next search. If queued delivery still fails, that run does not spend search credits. After successful queue recovery, the scheduled or confirmed new search proceeds normally; the old search is never repeated just to recover delivery. Deleted saved jobs are removed from the pending queue. Search notes, including credit counts, are sent even when there are no new results: **coverage is never exhaustive**.

Delivery is marked complete only after Telegram accepts the message. A crash or lost response between acceptance and the local database update can cause a duplicate card on recovery; exactly-once delivery across Telegram and SQLite cannot be guaranteed.

`DIGEST_GRACE_MINUTES` controls startup catch-up. If a scheduled time was missed and is still within the grace window, one catch-up run is attempted. Older missed runs wait for the next schedule.

Manual-search confirmations are single-use SQLite records. Repeated updates, old buttons, and cancelled confirmations cannot start another paid search; use `/digest` to explicitly confirm a new attempt.

### Run at Windows logon

Install a per-user Task Scheduler task that starts the bot in the current interactive session:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-autostart.ps1
```

Start it immediately as well:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-autostart.ps1 -StartNow
```

The task is named **CV Studio Telegram**. It runs `scripts/start-bot.ps1` hidden, writes output to `telegram/.local/telegram.log`, and starts at logon for the current Windows user. It does not run as a Windows service: a service cannot show the Comeet browser or use the interactive desktop that OpenCode and PDF export need.

Remove the task with:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\uninstall-autostart.ps1
```

The uninstall script stops the task and unregisters it. Stopping the task ends the bot; it does not delete local state, the application profile, resumes, or PDFs.

## Drafting and PDF approval

A draft creates `agent/resumes/<slug>/v<N>/resume.md` and `gaps.md` through the `cv-studio-run` workflow. The agent names and creates the folder itself (English, lowercase, hyphenated, translating Hebrew names); the bot never creates or names it, and reads the folder it wrote from disk after the turn. The bot exports `agent/exports/<slug>-v<N>.pdf` with the shared CV Preview CLI and records its SHA-256 hash. The file you receive in Telegram (and the one submitted to Comeet) is named `<your name> - <company> - <role>.pdf`, without the version, using the name from the application profile (`/setup`).

If a completed agent turn asks for clarification without completing both files, the bot waits for your natural reply in the same session and version. After `/stop`, a timeout, or a failed turn, your next draft or chat retry uses a new version and preserves partial files. The agent deadline includes the initial prompt request, completion wait, and final-message reads; requests are cancelled and the session is interrupted on timeout.

Set `OPENCODE_MODEL` in `telegram/.env` to select a model, for example `OPENCODE_MODEL="openai/gpt-6.1-sol#high"` for GPT-6.1 Sol with high reasoning. Quote values containing `#` so the variant is not parsed as a comment. Restart the bot after changing its environment settings. The configured model is applied before every turn, including in reused sessions. Provider failures (such as exhausted free usage) are reported as failed turns, not successful drafts with missing files; raw provider responses are not forwarded to Telegram. No failed draft is retried automatically.

Bot sessions deny tools by default. They may read the runtime instructions, `docs/`, `resumes/`, and the `cv-studio-run` skill, read career memory through the `cv_studio` tools `memory_snapshot`, `memory_get`, `memory_search` and `memory_evidence`, and edit `resumes/`. Memory changes (`memory_propose`, `memory_commit`, `memory_discard`), `memory_history` (it holds deleted private records), and the `inventory/` YAML archive are denied. Not yet verified live: how OpenCode orders these session rules against `agent/opencode.json`'s `ask` rule for `memory_commit`. If the config rule were evaluated last, a draft that tried to commit would wait at a permission prompt the bot never answers (the turn times out) instead of being denied; it still cannot write without a person approving. Environment-file reads, sibling-package reads, shell, web access, subagents, Code Mode, and question widgets are denied. `glob` and `grep` are also denied because their OpenCode permission resources are search expressions rather than directory boundaries; the agent uses `read` to list allowed directories instead. These rules are checked with synthetic adapters; live OpenCode tool enforcement still needs a controlled acceptance check.

If the OpenCode model reports a usage limit, the draft or revision is handed to a regular Claude Code agent opened in a visible herdr tab with `herdr-app do tab.new` (set `HERDR_APP_BIN` and `HC_BIN` if those are not on the bot's PATH). Its first message is the same prompt, and it uses the same `cv_studio` MCP tools and `cv-studio-run` skill (`agent/.claude/skills/cv-studio-run` is a copy of the OpenCode skill; a test keeps them identical); see `docs/adr/006-telegram-agent-drafts-claude-fallback.md`. Chat turns are never handed over.

Each new draft or revision increments the version. A new version, a changed PDF, a restart, or a stale button invalidates an earlier approval. PDF delivery can be retried from Telegram with **Retry PDF**; the export is not regenerated.

**Approve & apply** authorizes the reviewed PDF and one submission. Before sending, the bot rechecks the version, stored hash, and current file bytes. A changed file must be approved again. Only one application can be submitting at a time.

## Application profile and privacy

Run `/setup` once before approving an application. The profile contains first name, last name, email, international phone, city, country, and optional LinkedIn URL. It is stored only at `telegram/.local/application-profile.json` with restricted permissions where supported.

- The profile is never read from `agent/inventory/`, never included in OpenCode prompts, and never sent to the drafting model.
- The profile is used only by the local application form filler after approval.
- Telegram messages are processed only from the configured numeric user ID in a private chat.
- Resume PDFs, job details, chat, and profile answers entered through `/setup` or shown through `/profile` pass through Telegram's cloud. Local storage does not make those Telegram messages private from Telegram.
- The job description, requirements, and user change requests do reach OpenCode and the configured model.
- Do not paste secrets into chat. Bot tokens and API keys belong only in local environment files.

If the profile is missing when an approval arrives, the application waits in `awaiting_profile`; completing `/setup` continues it. The stored application profile is not a substitute for reviewing the employer's form and privacy notice.

## Comeet application boundaries

The bot reuses `cv-preview/server/job-application.js` and `cv-preview/server/comeet-form.js`. It requires a direct HTTPS Comeet posting URL. Company boards, external careers pages, and non-Comeet URLs fall back to manual.

The form filler maps only fields it can classify confidently:

- first name, last name, full name, email, phone, city, country, LinkedIn
- optional checkboxes are left unchecked

Only exact supported contact labels are mapped; an email or phone input type alone is not sufficient. Referrer, manager, emergency-contact, and other custom questions are never answered using the applicant's details. Values that exceed a form's length limit are not truncated: optional fields stay blank and required fields cause manual fallback.

The bot stops and returns the posting link instead of guessing when it encounters:

- a required custom question or any required field it cannot map
- required consent, privacy, terms, or marketing choices
- demographic questions such as gender, age, race, veteran status, disability, religion, or citizenship
- all required radios/selects (even an apparently matching country/city choice), unsupported widgets, or extra attachments
- a missing or invalid profile, or a changed/unsupported form schema

CAPTCHAs and verification steps are never automated. If the browser shows one, complete it manually and use **Check status**. If the outcome is uncertain, the bot says **do not resubmit** and offers the posting link. It never retries a submission automatically.

Attempt records are shared with CV Preview under `cv-preview/.local/`. A job attempted from either surface is blocked from another automated submission, including after a restart. Do not delete those records while resolving an uncertain application.

**Check status** is tied to the browser session recorded for that application. It never copies another open application's result. After restart or browser expiry, if that session is unavailable, verify with the employer rather than resubmitting.

## Local files

| Path | Contents |
| --- | --- |
| `telegram/.local/telegram.sqlite3` | Delivery deduplication, digest runs, application state, callback tokens, agent turns, settings. |
| `telegram/.local/application-profile.json` | Contact details used for approved form filling. Never sent to the model. |
| `telegram/.local/telegram.log` | Output from the Task Scheduler launcher. |
| `agent/resumes/<slug>/v<N>/` | Generated `resume.md` and `gaps.md`, preserving earlier versions. |
| `agent/exports/<slug>-v<N>.pdf` | Exported PDFs; existing files are never overwritten. |
| `cv-preview/.local/application-attempt-*.json` | Shared duplicate-submission protection. |
| `job-hub/data/jobs.sqlite3` | Saved jobs and search history shared with Job Hub and CV Preview. |

All paths under `telegram/.local/`, `agent/exports/`, and `cv-preview/.local/` are local and Git-ignored. Back up the SQLite database and profile only if you understand that they contain private application data.

## Checks

From `telegram/`:

```powershell
npm test
```

The suite uses temporary SQLite databases and synthetic jobs, PDFs, profiles, OpenCode clients, and Telegram updates. It does not call Serper or Comeet, open a real browser, send a Telegram message, or submit an application. It covers authorization, profile setup, digest delivery/deduplication, scheduling and catch-up, approval races and PDF hash checks, field classification and manual fallbacks, submission outcomes, PDF retry, status/cancel, and form-security boundaries in the reused CV Preview code.

For a syntax-only check of every source file:

```powershell
Get-ChildItem src -Filter *.js | ForEach-Object { node --check $_.FullName }
```

A passing test suite does not prove live Comeet compatibility, employer acceptance, CAPTCHA behavior, Telegram delivery, or ATS suitability. Keep the visible browser available and verify uncertain submissions with the employer.

## Job board watch

On by default, so `make on` starts it with the bot; set `WATCH_ENABLED=false` in `telegram/.env` to turn it off. It checks Indeed (through JobSpy, see `docs/adr/005-jobspy-boards.md`) every `WATCH_INTERVAL_MINUTES` (default 10, minimum 5) and message only postings not sent before. It makes no Serper requests and uses no login or proxy.

- **LinkedIn:** on by default (`WATCH_LINKEDIN_ENABLED`). It runs one search, `WATCH_LINKEDIN_KEYWORD` (default `Junior`, sent as written), every `WATCH_LINKEDIN_INTERVAL_MINUTES` (default 60, minimum 30), with the same location, window and result limit as Indeed. It has its own first check and failure notice, so a LinkedIn block does not hold back Indeed. LinkedIn often answers `429` (blocked). The same job on both sites is sent once for each.

- **Keywords:** `WATCH_KEYWORDS` is a comma-separated list (default `junior software engineer, junior DevOps, junior AI, מפתח תוכנה, מהנדס תוכנה, דבאופס, בינה מלאכותית`). Indeed Israel returns nothing for queries containing "junior", so each search drops that word. A posting is sent only if Job Hub marks it relevant (Junior and its title on topic; the rule lives in `job-hub/src/job_hub/boards.py`) (software, developer, programmer, DevOps, SRE, backend, frontend, full stack, AI, ML, LLM, data engineer or scientist, or the Hebrew מפתח, תכניתן, דבאופס; QA, SAP and other testing roles are excluded). Junior means the title says junior, entry level, graduate or intern, or the description says entry level, new grad or no experience required, or every experience figure in it is 2 years or less. A posting that names no level and no years is not junior, a title with a senior, lead, manager or similar word never is, and neither is a graded title ending in II, III or IV.
- **Window:** `WATCH_HOURS` (default 24) limits postings by age, `WATCH_RESULTS` (default 25, maximum) per keyword, `WATCH_LOCATION` defaults to Israel.
- **First check:** it records what already exists and sends one summary message, so the first run does not flood the chat.
- **Limits:** at most 24 postings per check; the rest follow on the next check. A message that failed to send is retried. After 3 failed checks in a row one notice is sent, and one more when it recovers.
- **Pause:** `/pause` and `/resume` also pause and resume the watch. Delivered postings share the digest's "already sent" list.
- **Tests:** `test/watch.test.js` uses a fake Job Hub and synthetic postings only.
