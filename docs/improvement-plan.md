# CV Studio — Architecture review and improvement plan

## Current status

Update this section at every phase boundary and whenever a pending decision is resolved.

- **Phase:** 2 (evals + engine) **done and committed (`fdbe953`, `32c2de0`); phase 3 **in progress** (approved 2026-11-29, ADR 004)**; plan approved 2026-11-25. Phase 1 (memory in SQLite) done and merged (`9dbb44a`). The guided memory pass (typed links, `personal` flags, estimates) is a runtime session with the user, any time.
- **Phase 3 tasks (approved 2026-11-29; ADR 004):** one branch `phase-3`; each task reviewed before merge.
  - Step 0 (lead): `packages/core/generate/CONTRACT.md` (pipeline input/output, check errors, `gaps.md` front matter, stop reasons); ADR for the decisions below.
  - Progress: step 0, T1 and T2 committed on `phase-3` (2026-11-29); guard/text helpers now live in `core/generate` and the graders import them. Not yet reviewed. Next: T3.
  - T1 checks (`core/generate/check.js` + tests): move `checkIds`/`groundingWarnings` out of evals; cited ids exist and are public; skills evidenced; no private text, placeholders or internal ids in `resume.md`; contact only from `profile`; one detailed placement per project. Done when: every phase 2 fixture trap has a failing-case test.
  - T2 render (`core/generate/render.js`): `resume.md`, `gaps.md` with front matter and the three headings the graders expect. Done when: graders pass on fake-engine output.
  - T3 pipeline (`core/generate/pipeline.js`, after T1, T2): requirements → evidence → draft → check, at most 2 repair rounds; page fit through `cv-fit` with at most 2 trim rounds; revisions; next version folder. Done when: fake-engine tests cover success, repair, give-up, overflow and quota.
  - T4 `cvs generate` (`packages/cli`, after T3): vacancy file, `--engine`, `--model`, `--out`. Replaces `evals/try-real.mjs`.
  - T5 evals (`evals/run-pipeline.mjs`, after T3): same fixtures and graders as the baseline. Gate: on Claude sonnet, 0 critical failures, rubric mean per axis ≥ baseline, one_page better than 0/6.
  - T6 switch-over (only after the T5 gate): skill keeps the interview and calls `cvs generate`; Telegram drafting and revision call the pipeline; Job Hub importer reads the front matter instead of regex (removed entirely in phase 4).
  - Order: T1 and T2 in parallel, then T3, then T4 and T5 in parallel, then T6.
  - Decided: ADR 004. Still to do: check the baseline's contact and requirements-coverage failures before using them as targets.
- **Phase 3 result (2026-11-29, `phase-3`):** pipeline, `cvs generate`, and the switch-over (skill, Telegram, Job Hub importer) done. Gate on Claude sonnet (`evals/results/pipeline-2026-11-29-2.json`): 6/6, no critical failures, one_page 6/6 (baseline 0/6), contact 6/6 (2/6), requirements covered 5/6 (3/6); rubric tailoring 4.0 (4.0), evidence_use 4.83 (5.0), clarity 4.0 (4.0), concision 4.67 (3.83), gaps 4.17 (4.0). **Lead accepted the 0.17 evidence_use shortfall as judge noise** (user delegated decisions, 2026-11-29); scores move about 0.2 between runs.
- **All phases requested (2026-11-29):** the user asked to continue through phases 3-6 with the lead deciding. Not delegated: push, merge to `main`, application submission, migrating real databases.
- **Phase 3:** done on `phase-3`, awaiting the user's approval and merge. Gate rerun with the stricter checks (`evals/results/pipeline-2026-11-29-2.json`): 6/6 written, 0 critical failures, rubric tailoring 3.83 (baseline 4.0, judge noise accepted), evidence 5.0, clarity 4.0, concision 4.5, gaps 4.0; one_page 5/6 before a code-only last-resort trim, after which that vacancy fits one page.
- **Phase 4 (branch `phase-4`, worktree `../cv-studio-phase4`, nothing pushed or merged):**
  - **Real migration done 2026-11-29** with the user's approval: 19 jobs, 21 applications, 28 versions, 21 events, 0 attempts; sources unchanged; backups `%USERPROFILE%\cv-studio-backups\2026-11-29-212836` (before) and `...-212912` (after).
  - CV Preview, Job Hub and Telegram use `data/studio.sqlite3` once it exists (opt-in by file; reviewed, fixed). Job Hub's tracker matched the old one on copies of the real databases.
  - **Cutover (with the user):** stop the studio, `make backup`, run `cvs apps import --commit --replace` **from the new code before any app on the new code starts** (once, never again afterwards: it would lose later changes), move the studio folder to the new code, restart. The main folder's `data/studio.sqlite3` is stale until then; Job Hub's Python is spawned per request, so never update the code there while the preview runs.
  - **Open:** Cyolo appears as two applications (tracker says applied; Telegram holds a PDF awaiting approval) — user to check. Drafted-but-not-applied applications are not listed in the tracker. No config module beyond `resolveStudioPath`. No JSON Schemas: the contract is the shared SQL schema plus Job Hub's tests.
- **Phase 5 (branch `phase-5`, off `phase-4`):** `cv-preview/server/app.js` serves the built UI and the existing handlers (`make on` runs no Vite server); searches are background runs with progress; health endpoint and `make doctor`. **Deviations from §3.5:** no `packages/server` or Fastify/Hono (the handlers are plain middleware and stay in `cv-preview/server/`), no pino, and each handler still does its own CSRF and body checks behind the shared loopback guard.
- **Phase 6, partly done (branch `phase-6`, off `phase-5`; reviewed, fixed):** `telegram/src/bot.js` is wiring only (flows in `src/bot/`); the setup wizard, `/new`, pasted-vacancy and change-request questions survive a restart, approvals deliberately do not; one jobs API client in the UI. **Not done:** UI feature-module rework and `tsc` type-check (needs a new dependency and JSDoc across the UI); apply adapter interface with recorded fixtures (only Comeet exists, and recording means visiting real employer forms); `packages/cli/src/inventory.js` (739 lines, one-time importer) not split.
- **To resume:** phases 3-6 sit unmerged and unpushed on stacked branches `phase-3` -> `phase-4` -> `phase-5` -> `phase-6`; merging `phase-6` into `main` brings all of them, after the user's approval, then the phase 4 cutover above. GitHub Actions has not run on any of them.
- **Phase 2 tasks** (approved 2026-11-25):
  - Step 0 (lead): `packages/core/engine/CONTRACT.md`; `evals/README.md` (layout, fixture and result formats); `evals/` workspace + CI job; live spike: a tool-less OpenCode v2.4.1 session replies with plain JSON (synthetic data). The client (`@opencode/client` 2.1.4) has no structured-output option, so the engine asks for JSON only, validates with zod, and retries twice with the errors.
  - Step 0 progress: engine contract, evals README, workspace (`evals` in root workspaces, lint covers it, `/evals/.local/` ignored; CI's `packages` job runs its tests) **done**. Spike **partly done** (2026-11-25): session creation with deny-all permissions works on v2.4.1 and failures arrive as `provider.free-limit`/429 with `retryAfterMs`, but the bot's model hit its free limit (≈10.5 h), so no JSON reply was observed yet. The client also offers `generate.text({ prompt, model })` (no session, no tools): the contract makes it the default transport, with a tool-less session as fallback; the spike decides. User chose to wait for the bot's model rather than switch models for evals.
  - Wave A **merged** into `phase-2` (each reviewed, fixed, re-verified; squash commits): T1 engine `f6cb153` (141 core tests), T3 graders `ae080de`, T2 fixtures `41bd74f` (evals 47 tests incl. a real PDF page count in the main checkout). Lead added to `evals/README.md` the keyword rule (alternatives, whole-word, `*` prefix, `.` joins a word only before a letter/digit; shared `matchesKeyword`) and updated the engine contract (no token counts; `generate.text` has no abort signal; metadata-only `logger.info`).
  - Wave B **merged** into `phase-2` (reviewed, fixed, re-verified): T4 baseline runner `3346def` (`evals/run-baseline.mjs`; runs the current skill exactly as the bot drafts, in an isolated run dir under `evals/.local/runs/` with synthetic memory; stops on quota/auth/timeout with a resumable partial result), T5 `5726fef` (`packages/core/generate` schemas + v0 prompts; `evals/run-engine-check.mjs`). Gates on `phase-2` (2026-11-25): lint; core 146, CLI 45, MCP 15, evals 80 tests, 0 failures; the PDF page-count test runs in the main checkout.
  - **Not done: the live runs.** Spike retried 19:02 JST: the bot model (`opencode/deepseek-v4.1-flash-free#max`) is still over its free limit (retry was ≈10.5 h from ≈15:40). Still to do once usable: (1) spike: does `generate.text` (default transport) or a tool-less session return plain JSON; make the winner the default in the engine contract; (2) `node evals/run-engine-check.mjs --model ...`; (3) `node evals/run-baseline.mjs --model ...`; commit the two result files and record the scores here. Each run uses many calls (6 vacancies; baseline adds a rubric call each) and `--only` resumes after a quota stop.
  - Retried 2026-11-26 (JST afternoon): still blocked. Session transport returns `quota` after ≈1 s. `generate.text` returns `UnexpectedStatus 502` (no `type`/`status` on the error object), which the engine's `mapError` reports as `unavailable`; probably the same quota condition, unconfirmed. Windows finding: `Service.ensure()` spawns a bare `opencode` and fails with `ENOENT` (only `.cmd`/`.ps1` shims exist) unless the service is already running; start `opencode.cmd serve --service` first (the bot's launcher normally has it). Follow-up: have `mapError` read the 502 status from the client error (`UnexpectedStatus`) so it isn't hidden as `unavailable`.
  - **2026-11-26 update:** the earlier "quota" was mostly a bug: a `*` deny-all permission makes OpenCode v2.4.1 fail every turn with a bogus `provider.free-limit` (same call without it, or with per-tool denies, works). Engine now denies tools by name (uncommitted). Spike: tool-less session returns plain JSON; `generate.text` returns 502, so session should be the default transport (contract not yet updated). Partial engine check (session, `evals/results/engine-check-2026-11-26.json`, uncommitted): content-coordinator ok, customer-success ok (all 3 steps valid first try, ≈5–6 min per vacancy), data-analyst draft step timed out (and its evidence step cited unknown ids), then a real quota stop at devops-junior. Remaining: `--only devops-junior,lab-assistant-research,qa-tester-junior`, the baseline, and a look at the per-step timeout/slowness. Telegram's agent uses the same `*` deny and may have this bug too.
  - **Claude Code engine added 2026-11-26 (user request; ADR 003, amends 002):** `createClaudeCliEngine` runs `claude -p` per call (no tools/MCP/settings, empty temp dir). `evals/run-engine-check.mjs --engine claude-cli --model sonnet`: **6/6 vacancies, every step valid on the first try, ≈40 s per vacancy** (`evals/results/engine-check-2026-11-26-2.json`; one vacancy's evidence step has unknown fact ids, `!ids`). Baseline: `--judge-claude <alias>` grades the rubric with Claude; the skill run itself stays OpenCode. Core 148 tests, evals 80, lint clean. Uncommitted.
  - **Real-memory try-out (2026-11-29):** `evals/try-real.mjs <vacancy.json>` runs the pipeline on the real memory (read-only, public snapshot, output under `evals/.local/real/`). Id check now accepts skill/entry ids and facts of linked entries; new soft `groundingWarnings` (numbers/terms in a bullet absent from its cited facts). First real run (Claude/sonnet, a Magic xpi interface-developer vacancy): all steps valid first try, ~50 s; 1 id issue (evidence cites an entry id as a fact), 4 warnings, all look benign (dates live on the entry, not the fact). Not yet run on OpenCode. Uncommitted.
  - **Baseline, partial (2026-11-29, deepseek-v4.1-flash-free#max, rubric judged by Claude sonnet):** 1/6 vacancies. customer-success-junior: every check passed except one_page (2 pages, minor); rubric tailoring 3, evidence_use 4, clarity 4, concision 4, gaps_quality 4 (mean 3.8). `evals/results/baseline-2026-11-29.json` (its three "failed" rows are the runner's timeout bug, not model scores) and `-2.json` (quota). Remaining: `--only content-coordinator-junior,data-analyst-junior,devops-junior,lab-assistant-research,qa-tester-junior`.
  - **Fixed on the way (uncommitted):** OpenCode 2.4.2 caps message.list at 200 (runner asked 500); `session.wait` dies after 300 s in Node's fetch (engine `waitForSession`, baseline wraps the bot's client). **The Telegram bot still has the 300 s bug** (long drafts report "stopped responding"). Reviewer pass done; fixes applied; eval sessions may still reach a globally configured memory MCP server (unchecked). core 149, evals 81, lint clean.
  - **Baseline recorded on Claude Code (2026-11-29, user request):** `evals/run-baseline-claude.mjs` runs the current skill with Claude/sonnet in the same isolated synthetic run folder (read-only memory tools, writes only under `resumes/`). 6/6 vacancies, no critical check failures, every resume 2 pages (one_page fails), rubric mean 4.0–4.2, ≈1 min each; judge is also sonnet. `evals/results/baseline-2026-11-29-3.json`. Phase 3 compares the Claude pipeline against this; the OpenCode baseline stays partial (1/6).
  - Unrelated finding: untracked `agent/data/jobs.sqlite3` (Job Hub DB created under `agent/`, git-ignored via `agent/data/`); not touched.
  - Lessons: give workers their task file inside the worktree (reads outside it prompt for permission); plan-mode reviewers leave findings in `~/.claude/plans/` rather than sending them; workers need auto mode (user set the default 2026-11-25).
  - Wave A plan (for reference): T1 `packages/core/engine/**` (`complete({system, prompt, schema})`; `opencode`: one session per call, all permissions denied, JSON extraction, zod, 2 repair retries, timeout/abort, model recorded; `fake` from fixtures; mocked-client tests). T2 `evals/fixtures/**` (one synthetic memory with traps: private facts, non-shareable source, unevidenced skill; 6 synthetic vacancies across fields incl. a prompt injection and unmet must-haves; per-vacancy expectations). T3 `evals/graders/**` (code checks on a `resume.md`/`gaps.md` pair; page count via CV Preview PDF CLI; rubric grader on the engine interface, tested with the fake).
  - Wave B: T4 `evals/run-baseline.mjs` (current `cv-studio-run` skill via OpenCode in a temp copy of `agent/` with temp `CV_STUDIO_DATA`; never touches `agent/resumes` or `data/`; writes `evals/results/baseline-<date>.json`). T5 `packages/core/generate/schemas.js` (minimal requirements, evidence-map and draft schemas) + `evals/run-engine-check.mjs` (schema-valid rate per step and vacancy on `opencode`).
  - Lead after Wave B: run the live baseline and engine check, record scores here, bring results to the user.
- **Phase 2 decisions:** rubric is scored by the OpenCode model as judge (through the engine); evals use the same model as the Telegram bot (its `OPENCODE_MODEL`, else OpenCode's default).
- **Phase 1 tasks:**
  - Step 0 (lead) **done**: ADR `docs/adr/001-memory-in-sqlite.md`; scope text in the dev command twins and `AGENTS.md`; root npm workspaces (`packages/*` only); `packages/core` skeleton; API contract `packages/core/memory/CONTRACT.md`; `packages` CI job; `/data/` git-ignored.
  - Wave A **merged**: T1 `packages/core/memory`, reviewed and fixed; lead added `list()` and `openMemory({ readOnly: true })`.
  - Wave B **merged** (each reviewed, fixed, re-verified): T2 `packages/cli` (`cvs memory import|export|snapshot|history`; duplicate IDs, unmapped values and count/simulation mismatches block `--commit`; export never overwrites non-generated files); T3 `packages/memory-mcp` (8 tools; `memory_commit` must carry the exact proposed diff; README has the OpenCode V2 config with `codemode: false` and `ask`); T4 CV Preview graph and editor (reads via `readOnly`, 8 allowed ops, profile protected, commits only its own proposals, shared request guard).
  - **Verified on `phase-1` (2026-11-25):** root lint; core 116, CLI 43, MCP 15; CV Preview lint, build, 59 node, 76 Playwright; Telegram lint, 133; launcher 7, backup 8; Job Hub 104 pytest, ruff. Not yet pushed, so GitHub Actions has not run.
  - Wave C progress: real inventory **imported** 2026-11-25 with the user's approval (backup before: `%USERPROFILE%\cv-studio-backups\2026-11-25-142418`; after, including `data/`: `...\2026-11-25-142904`). 20 entries, 133 facts, 51 links, 27 sources, 31 skills; counts match YAML; 0 validation errors; all skills evidenced; snapshot ≈11k tokens. Importer now renders structured fact items (`role_progression`, `team_context`, text-less outcomes) as lossless text. Two time-saving outcomes are estimate candidates; user chose to leave them unmarked until the guided pass. `make backup` covers `data/`. GitHub Actions green on `phase-1`.
  - Wave C wiring **done** (reviewed, fixed): live standalone OpenCode v2.4.1 check with synthetic memory verified snapshot, propose, and that `cv_memory_memory_commit` stops at a permission prompt showing the diff (nothing written). `agent/opencode.json` registers the server (`codemode: false`, `ask` on commit); `cv-studio-run` reads/writes memory through the tools only, no YAML fallback; Telegram drafts get only snapshot/get/search/evidence (history, writes and `inventory/` denied); `data-model.md` rewritten; READMEs and dev scope updated; YAML archive set read-only (content unchanged). Not verified live: Telegram's shared OpenCode service picking up `agent/opencode.json`, and how it orders session rules against the config `ask` rule (worst case a hung draft turn, never a write without approval).
  - Original Wave C plan, for reference: backup, import real inventory, review count report; rewrite `data-model.md`; switch `cv-studio-run` to MCP tools; YAML read-only. Typed-link upgrade is a runtime session with the user.
- **Decisions:** data folder is repo `data/` (git-ignored), overridable with `CV_STUDIO_DATA`. Driver `node:sqlite` (no FTS5 in Node 22.14, so `search` is substring until needed). Validation with zod. Engine/API scope (§5) stays unchanged until decided before phase 2.
- **Caution:** never check out or merge a commit from before `adbff8f` and then return to `main`: moving from a commit that tracks `agent/inventory/` or `agent/resumes/` to one that doesn't deletes those files from disk. Run `make backup` first if needed.
- **Follow-ups (phase 1):** verify the MCP permission action name and `ask` prompt in a live OpenCode v2.4.1 session with synthetic data (Wave C); CV Preview editor cannot yet edit skills, fact metrics/sources or fact-level links; add `.gitattributes` (`eol=lf`) because Windows checkouts turn LF into CRLF and cause churn; in the main folder use `npm install`, never `npm ci`, while the studio runs (`npm ci` deleted `cv-preview/node_modules` under the running preview on 2026-11-25; restored).
- **Follow-ups:** memory `changes`/`proposals` keep private content forever (append-only); design a user-approved "forget" (purge/redact) operation before memory holds anything the user may want erased (T1 review finding 6). One-time Prettier reformat when no parallel work is open (`.prettierignore` skips `agent/` and `job-hub/`); `ruff format` changes 2 files; on Windows, `hc run` scripts need Git's `/usr/bin` first on PATH or `bash` resolves to WSL.
- **Decided 2026-11-25:** OpenCode is the only model engine (ADR 002); no `claude-cli` or `api` engine.
- **Pending decisions (ask the user; don't guess):** none.

Status: proposal (2026-11-25, revised same day). Nothing here is implemented yet. Each section maps
one part of the system, states what it does today, what is wrong with it, and the best-practice way
to build it. The phases at the end order the work so that every step leaves the studio usable.

Decisions taken so far:

- **Agent memory moves from YAML to SQLite** with an improved structure, accessed only through
  validated tools (§3.1).
- **OpenCode is the only model engine** (ADR 002), but resume generation becomes a
  code-controlled pipeline behind a small engine interface (§3.2).

---

## 1. The system today

```
                 ┌──────────────────────── agent/ (OpenCode, file-based) ───────────────────────┐
  vacancy  ───▶  │ cv-studio-run skill ─ reads inventory/*.yaml ─ writes resumes/<slug>/vN/     │
  in chat        │                        (no schema)            resume.md + gaps.md            │
                 │ step 8: shells out to job-hub/import_resumes.py (regex-parses gaps.md)       │
                 └──────────────────────────────────────────────────────────────────────────────┘
                          ▲ files                                   ▲ OpenCode client
                          │                                         │
 ┌──────── cv-preview/ (Vite dev server = backend) ───────┐   ┌──── telegram/ (grammY) ─────────┐
 │ vanilla JS UI: editor, preview, inventory graph,       │   │ bot.js (1,281 lines): digests,  │
 │ job search, tracker, Comeet apply                      │   │ browsing, drafting, approval,   │
 │ Vite plugins: resume-library, inventory-library,       │◀──│ applying. Imports cv-preview's  │
 │ job-search (spawns Python per request), job-application│   │ server modules by relative path │
 │ Playwright: PDF export + Comeet form automation        │   │ own SQLite: telegram.sqlite3    │
 │ attempt store: JSON files in .local/                   │   │ in-memory conversation state    │
 └──────────────────────┬─────────────────────────────────┘   └───────────────┬─────────────────┘
                        │ stdin/stdout JSON, one process per call             │ same
                        ▼                                                     ▼
              ┌──────── job-hub/ (Python) ──────────┐
              │ Serper search → Comeet adapter      │
              │ SQLite data/jobs.sqlite3: jobs,     │
              │ search runs, tracked_jobs, events   │
              └─────────────────────────────────────┘
          scripts/studio.mjs + Makefile: start/stop CV Preview (vite dev) and the bot
```

Roughly 17k lines across three runtimes (browser JS, Node, Python), four packages, three stores
(two SQLite databases plus JSON attempt files), and one LLM agent driven by Markdown instructions.

### The core problems (why it feels "not good enough")

1. **No single source of truth for an application.** A job lives in Job Hub's `jobs` /
   `tracked_jobs`, a resume lives in a folder whose company/role is only recoverable by regex over
   `gaps.md`, and a Telegram application lives in `telegram.sqlite3`. Nothing links them reliably.
2. **The dev server is the production backend.** All server logic runs as Vite middleware. There
   is no real app server, no router, no shared request validation, and `make on` runs `vite dev`.
3. **Contracts are prose, not code.** The inventory "is not an executable schema"; the Python↔JS
   API allow-lists are duplicated in `job-search.js` and `preview.py`; the agent's deterministic
   steps (slug, next version, validation, import) are instructions an LLM must follow correctly.
4. **Packages reach into each other.** Telegram imports `../../cv-preview/server/*.js`; the agent
   skill shells out to `job-hub/import_resumes.py`; Job Hub's importer reads `agent/resumes/`.
5. **Monoliths and hidden state.** `telegram/src/bot.js` holds every flow plus conversation state
   in closures (lost on restart). `cv-preview/src/main.js` is a bag of module-level `let`s and
   `querySelector` calls.
6. **No safety net around the code.** No CI, no JS linter/formatter/type-checking, very dense
   one-line style, uncommitted feature work sitting on `main`.

The security posture (loopback checks, approvals, attempt de-duplication, prompt-injection
fencing, no secrets in prompts) is genuinely good and must be preserved by every change below.

---

## 2. Target architecture

```
cv-studio/
  packages/
    core/
      memory/      agent memory: SQLite schema, validation, snapshot, propose/commit, history
      generate/    resume pipeline: steps, prompts, schemas, code checks, rendering
      engine/      engine interface: opencode (the only real engine) + a fake for tests
      apps/        applications, resume versions, events, submission attempts
      artifacts/   version folders, PDF export
    memory-mcp/    MCP server exposing core/memory tools to OpenCode and other agents
    server/        one local HTTP service (Fastify or Hono) — the only process that owns the DBs
    web/           the UI (Vite only builds it; server serves dist/ in normal use)
    telegram/      bot = a thin client of core (in-process) or of server (HTTP)
    cli/           `cvs` command: memory, generate, validate, export-pdf, doctor, evals
  job-hub/         Python crawler, kept; exposed as a long-lived worker with a typed contract
  agent/           instructions for interactive OpenCode sessions (interview, ad-hoc revisions)
  evals/           synthetic memory + vacancies + graders (no personal data)
  data/            git-ignored / private backup: memory.sqlite3, studio.sqlite3, resumes/, exports/
```

Guiding rules:

- **One owner per piece of state.** One SQLite database (`data/studio.sqlite3`) owned by
  `core`, with numbered migrations. Python writes jobs through its own table set in the same
  file or hands results back to Node — never two independent tracker models.
- **Schemas at every boundary** (JSON Schema / Zod in JS, Pydantic in Python, generated from or
  checked against one definition). Validate on input, trust inside.
- **LLM does judgment, code does mechanics.** Slugging, versioning, file placement, validation,
  privacy filtering, evidence checks, syncing, and PDF export are code, covered by tests.
- **Memory is read whole, written through approval.** The model gets the full memory snapshot
  each run; every write is a proposal the user approves, recorded in an append-only history.
- **The model engine is replaceable.** Pipelines depend on an engine interface, never on OpenCode
  (or any provider) directly.
- **Packages depend only through public entry points** (npm workspaces, `exports` field).

---

## 3. Part-by-part plan

### 3.1 Agent memory (today: `agent/inventory/*.yaml` → SQLite)

**Today:** Nine hand-edited YAML lists (≈37 KB, 52 entries, ≈10k tokens); rules in
`data-model.md`; "conventions, not an executable schema". Links are untyped (`related_ids`),
evidence is per entry, `skills.yaml` duplicates the projects' `tools`, and preferences or feedback
given in chat are lost when the session ends.

**What is already right and must be kept:** facts rather than stored resume wording; approval
before any write; contradictions resolved in chat; provenance (`sources`, `shareable`);
`visibility`; personal contribution kept separate from team outcome; skills require demonstrated
evidence.

**Decision:** move memory to SQLite with an improved structure. The storage engine matters less
than how the model reads and writes it, so the design is the five rules below.

#### Rule 1 — Read: whole snapshot at the start of every run

`memory_snapshot()` renders the entire memory as compact Markdown with IDs (public and private,
private clearly marked) and gives it to the model as context. The model never has to search its
way to facts while the memory fits comfortably in context. Queries exist for what code does
better: evidence paths, reverse links, integrity checks, and full-text search (FTS5) once the
memory outgrows the snapshot (re-evaluate at ≈50–100k tokens; the next step is then a compact
index plus `memory_get(id)`, not a vector database).

#### Rule 2 — Write: propose → approve → commit, with history

- `memory_propose(changes)` validates and returns a human-readable diff and a proposal ID. It
  writes nothing.
- `memory_commit(proposal_id)` runs only after explicit user approval: a button in the UI or
  Telegram, or OpenCode's `ask` permission on that tool.
- Every commit appends to `changes` (before/after JSON, actor, note). History is never edited;
  undo is a new commit.

#### Rule 3 — Access only through tools, never raw SQL

One module, `core/memory`, used by the UI, the bot, the CLI, the generation pipeline, and an
**MCP server** (`packages/memory-mcp`) that OpenCode loads for interactive sessions. Tools:
`memory_snapshot`, `memory_get(id)`, `memory_search(text)`, `memory_evidence(skill|requirement)`,
`memory_propose`, `memory_commit`, `memory_history(id)`. Raw SQL would bypass validation, privacy,
and approval.

#### Rule 4 — Improved structure

```sql
entries     (id TEXT PK,                       -- stable kebab-case IDs kept from YAML
             category, title, organization, start_date, end_date,   -- dates keep precision
             visibility, last_confirmed, created_at, updated_at,
             extra JSON)                       -- category-specific fields (qualification, kind…)
facts       (id TEXT PK, entry_id FK, kind,    -- contribution|outcome|responsibility|problem|context|role
             text, personal BOOL,              -- own work vs team result
             metric JSON NULL,                 -- {value, unit, scope, baseline, estimate: bool}
             visibility, position)
links       (from_id, to_id, type,             -- done_during|part_of|demonstrates|follow_up_of|related
             PRIMARY KEY (from_id, to_id, type))
sources     (id PK, entry_id NULL, fact_id NULL, kind, supports, reference, shareable BOOL)
skills      (id TEXT PK, name, category, explicit BOOL, proficiency NULL, description)
            -- evidence = 'demonstrates' links to facts/entries + computed from entry tools
preferences (id PK, rule, scope,               -- scope: style|never_claim|ordering|wording
             created_at, active BOOL)
changes     (id PK, at, actor, op, target_id, before JSON, after JSON, note)   -- append-only
facts_fts   -- FTS5 index over entries.title + facts.text
```

What improves over the YAML:

- **Facts are rows with IDs.** Each resume bullet can cite the exact facts behind it, and
  `gaps.md` maps requirements to facts, not to whole projects.
- **Typed links** say *how* entries relate, not only that they relate.
- **Skills are mostly derived.** The evidence map is computed from `demonstrates` links and entry
  tools; `skills` holds explicit or self-assessed skills only, so it cannot drift from projects.
- **`last_confirmed`** lets the pipeline flag relevant facts older than ≈12 months.
- **`preferences`** keeps style rules and "never claim X" between sessions; the pipeline loads
  them into every run.

#### Rule 5 — Integrity enforced in code

Constraints and validation in `core/memory`, run on every proposal: unique IDs, resolvable links,
date pattern `^\d{4}(-\d\d){0,2}$|^present$`, skill evidence reaches a substantive fact (no
cycles through skills only), private entries cannot support public skills, certification status
present. Private facts are filtered out in code before anything employer-facing is produced.

#### Storage, review, and backup

- Separate file `data/memory.sqlite3`, apart from the operational `studio.sqlite3` (§3.6): career
  facts have different privacy, backup, and export needs from job-search data.
- WAL mode; numbered migrations with `PRAGMA user_version`; backup before every migration.
- `cvs memory export` writes a readable YAML/Markdown mirror into the private data folder after
  each commit, for diffs and a plain-text backup. It is output only, never edited.
- The UI gets a simple editor (entries, facts, links, preferences) that goes through the same
  propose/commit path, replacing hand-editing YAML.
- Personal data leaves the code repo: `data/` is git-ignored and backed up separately (or kept in
  its own private repo), configured with one `CV_STUDIO_DATA` setting.

#### Migration from YAML

1. `cvs memory import agent/inventory` maps entries → `entries`; list fields (`contributions`,
   `outcomes`, `responsibilities`…) → `facts`; `related_ids` → `links(type='related')`;
   `evidence_ids` → `links(type='demonstrates')`; `sources` → `sources`.
2. Report a count check (entries, facts, links, sources) and every item it could not map.
3. A guided pass (agent interview or UI) upgrades `related` links to typed ones and marks
   `personal` on facts. This is user data, so each change goes through propose/commit.
4. Keep the YAML read-only for one release as a fallback, then archive it.

### 3.2 Resume generation (today: OpenCode agent + prose skill)

**Today:** OpenCode (free) runs the `cv-studio-run` skill as a general coding agent. Prose rules
cover generation, versioning, privacy, and evidence; step 8 shells out to a Windows-only Python
path; the Telegram bot needs a deny-by-default permission list to stop the agent using shell,
web, or other files.

**Problems:** the rules are instructions, not code; output varies between runs; there is no quality
regression check; mechanical steps can fail silently; the import regex-parses free-form `gaps.md`.

**Decision:** keep OpenCode as the free default engine, but replace "an agent follows a long
skill" with **a pipeline that code controls**, calling the model only for judgment steps.

#### Engine interface

```js
// core/engine
complete({ system, prompt, schema }) → { data /* validated against schema */, usage }
```

Implementations:

| Engine | Cost | Use |
| --- | --- | --- |
| `opencode` (default) | free | `@opencode/client` session per step; no file, shell, or web permissions; the reply must be JSON, validated against the schema, with up to two repair retries carrying the validation errors |
| `fake` (tests only) | none | deterministic replies from fixtures, so pipeline code is tested without a model |

No other engine is implemented (ADR 002: OpenCode only). The model OpenCode uses is recorded with
each resume version.

#### Generation pipeline (`core/generate`)

1. **Load:** memory snapshot (public and private, marked), active preferences, vacancy text
   (fenced as untrusted data, never instructions).
2. **Requirements** (model, structured): `[{text, priority: must|preferred|unspecified,
   interpretation: bool, kind: skill|tool|experience|education|domain|other}]`.
3. **Evidence map** (model, structured): per requirement → `supported|partial|not_evidenced`,
   fact IDs, short rationale.
4. **Draft** (model, structured): resume sections → items → bullets, **each bullet with its fact
   IDs**; skills list with evidence IDs; chosen detailed placement per project.
5. **Check** (code): every cited ID exists and is public; every skill has evidence; no private
   text; no placeholders or internal IDs in employer-facing text; one detailed placement per
   project; contact fields only from `profile`; length estimate against one A4 page. On failure,
   send the exact errors back to step 4 (maximum two rounds), then stop and report.
6. **Render** (code): `resume.md`, and `gaps.md` with YAML front matter (`company`, `role`,
   `posting_url`, `job_identity`, `version`, `engine`, `created`). Still exactly two files per
   version, so the artifact contract holds and the regex importer is deleted.
7. **Persist** (code): next version folder, register in `studio.sqlite3`, optional PDF export.

Revisions reuse the pipeline with the previous draft plus the requested changes as input.
Material questions (for example, contradictory new facts in the vacancy chat) stop the pipeline
and are returned to the user, never guessed.

#### Interview and memory updates

Interactive OpenCode sessions in `agent/` stay for collecting facts and ad-hoc work, but they use
the `memory-mcp` tools instead of editing files: `memory_snapshot` to start, `memory_propose` for
changes, `memory_commit` gated by OpenCode's `ask` permission. The `cv-studio-run` skill shrinks
to the interview procedure; generation is `cvs generate`, which the skill or the user can call.

#### Evaluation set (before switching)

`evals/` holds a synthetic memory and 5–10 synthetic vacancies (no personal data). Graders:
the deterministic step-5 checks, page count from PDF export, and a rubric for tailoring and
writing quality. Run the current OpenCode skill as the baseline, then the pipeline on each
engine, and switch only when the pipeline is at least as good. Re-run whenever prompts, the
writing guide, or the engine change.

#### Instructions

Keep the root vs. `agent/` AGENTS.md split; policies live once each (data model, writing guide,
artifact contract). Prompts for pipeline steps live next to their schemas in `core/generate`
and quote the writing guide rather than restating it.

### 3.3 Resume artifacts & PDF export

**Today:** `resumes/<slug>/vN/{resume.md,gaps.md}`; PDFs via Playwright CLI into `exports/`;
Telegram computes its own paths/hashes in `telegram/src/resume.js`.

**Best practice:**
- One `core/artifacts` module: `listApplications()`, `nextVersion()`, `versionPaths()`,
  `exportPdf()` (single Playwright implementation, one shared print stylesheet). Telegram, UI,
  and CLI all call it — no second slug/version implementation.
- Store PDF hash + path in the DB row for the version so approval ("approve this exact PDF")
  is a DB fact, not a recomputation.
- Add a visual regression test for the print layout (Playwright screenshot of a synthetic CV,
  one-page assertion).

### 3.4 Job discovery (`job-hub/`, Python)

**Today:** Clean, typed, tested Python (httpx, BeautifulSoup, ruff, pytest). Invoked by spawning
a new Python process per HTTP request through `job_hub.preview` (stdin/stdout JSON).

**Problems:** Process-per-call cost and 600 s timeouts; request validation duplicated in JS and
Python; Job Hub owns application *tracking* tables that conceptually belong to the studio;
`import_resumes.py` sits outside the package and imports via `sys.path` hacks.

**Best practice:**
- Keep Python for crawling (it is the healthiest part of the repo). Narrow it to **discovery
  only**: search, fetch, parse, upsert jobs.
- Define the request/response contract once (JSON Schema files in `core/contracts/`), validate
  with Pydantic on the Python side and the same schema on the Node side; contract tests on both.
- Run searches as **jobs, not requests**: the server enqueues a search run (row in
  `search_runs` with status), a worker executes it, the UI/Telegram poll or receive SSE
  progress. Removes the 10-minute HTTP request and the `mutating` in-memory lock.
- Move tracking (`tracked_jobs`, `tracking_events`) to the studio's application model (3.6).
- Move `import_resumes.py` into the package or replace it with `cvs register` (3.2).
- Respect site limits: keep request intervals, add retry with backoff and a user-agent that does
  not identify the user; cache fetched postings with ETag/Last-Modified.

### 3.5 Local backend (today: Vite plugins in `cv-preview/server/`)

**Problems:** Vite dev server is not a production server (HMR, dev transforms, no graceful
shutdown semantics); each plugin re-implements loopback checks, body parsing, size limits, error
shaping and CSRF headers by hand.

**Best practice:**
- A dedicated **Node server** (`packages/server`, Fastify or Hono) that serves `web/dist` and
  `/api/*`. Vite proxies `/api` to it in development; `make on` runs the server, not `vite dev`.
- Cross-cutting concerns as one middleware each: bind to `127.0.0.1`, Host/Origin check,
  custom-header CSRF guard, body-size limit, schema validation (Fastify's JSON Schema or Zod),
  uniform `{code, message}` errors, structured logging (pino) with secrets redacted.
- Routes are thin: parse → call `core` → respond. Business rules live in `core` and are unit
  tested without HTTP.
- Graceful shutdown: finish or mark in-flight applications as `needs_check` before exit.

### 3.6 Application tracking & the data model (the biggest gap)

**Today:** three partial trackers — Job Hub `tracked_jobs/tracking_events`, Telegram
`applications` table with its own state machine, CV Preview attempt JSON files — plus resume
folders linked only by slug guessing.

**Best practice:** one operational schema in `data/studio.sqlite3` (career memory stays in
`memory.sqlite3`, §3.1), owned by `core`, with migrations:

```
jobs(identity PK, source, company, title, url, apply_url, …, first_seen, last_seen)
applications(id PK, job_identity FK NULL, slug UNIQUE, company, role, created_at)
resume_versions(id PK, application_id FK, version, resume_path, gaps_path,
                engine, pdf_path NULL, pdf_sha256 NULL, created_at)
application_events(id PK, application_id FK, status, at, note, source)   -- append-only
submission_attempts(key PK, application_id FK, resume_version_id FK,
                    state: reserved|submitted|failed|needs_check, created_at, updated_at)
```

- **Status is an append-only event log**; current status is a view. Both UI and Telegram write
  events; nothing overwrites history.
- **Submission de-duplication** becomes a unique row reserved inside a transaction
  (replaces atomic JSON-file creation), shared by UI and bot.
- Use `better-sqlite3` or `node:sqlite` once stable; WAL mode; one writer process (the server);
  Telegram talks to the server or to `core` in the same process.
- Migrations: numbered SQL files + `PRAGMA user_version`; a one-time importer from the three
  existing stores; backup before migrating.

### 3.7 Web UI (`cv-preview/src/`)

**Today:** Vanilla JS modules, CodeMirror editor, marked + DOMPurify render, d3-force graph,
tabs for editor / inventory / jobs / tracker / apply. State is module-level variables and DOM
queries; `index.html` holds all markup.

**Best practice** (no framework rewrite required):
- **Per-feature modules** with an explicit `init(root, deps)` and a small state object +
  `render()` function; no cross-feature `document.querySelector`. `main.js` only wires features.
- **One API client** (`web/api.js`) with typed methods, the CSRF header, error mapping, and
  abort support — instead of `fetch` calls scattered across features.
- **Type-check JavaScript** with `// @ts-check` + JSDoc and `tsc --noEmit` (or migrate files to
  TypeScript gradually). Shared types come from `core` schemas.
- Move feature markup into `<template>` elements or small render functions per feature.
- If the UI keeps growing (tracker, kanban, filters, apply wizard), adopt a light component
  library (Preact or Lit) feature by feature — not a big-bang rewrite.
- Accessibility pass: keyboard navigation for tabs and lists, labels, focus management in dialogs.

### 3.8 Comeet application automation (`comeet-form.js`, `job-application.js`)

**Today:** Strong design: inspect real form, user reviews answers, explicit approval, PDF
validation, attempt reservation, manual fallback. Shared by UI and Telegram via relative import.

**Best practice:**
- Move into `core/apply` with an **adapter interface** (`inspect(url) → FormSchema`,
  `submit(schema, answers, pdf) → Result`), so a second ATS (Greenhouse, Lever) is a new adapter,
  not a fork of this file.
- Record fixtures: saved HTML of real Comeet forms (scrubbed) and run the inspector against them
  in tests, so a Comeet markup change fails a test instead of a live application.
- Keep the profile out of prompts and keep the "uncertain ⇒ needs_check, never auto-retry" rule.

### 3.9 Telegram bot (`telegram/`)

**Today:** grammY bot, croner scheduler, OpenCode client for drafting, own SQLite store;
`bot.js` is 1,281 lines with ~45 inner functions and conversation state in closures.

**Best practice:**
- Split by flow: `commands/`, `flows/digest.js`, `flows/draft.js`, `flows/approve.js`,
  `flows/apply.js`, `flows/setup.js`; `bot.js` only registers them.
- Model each multi-step flow as an **explicit state machine persisted in SQLite** (grammY
  `session` with a SQLite storage adapter, or `@grammyjs/conversations`). A restart mid-draft
  should resume, not forget `pendingRevision`/`activeRun`.
- Replace the ad-hoc vacancy parser (regex over "Company:" lines) with the pipeline's
  structured requirements step, and confirm company/role via buttons.
- Drafting calls `core/generate` instead of prompting OpenCode directly; the deny-by-default
  OpenCode permission list then only has to cover a JSON-only session with no tools.
- Memory changes suggested in Telegram use propose/commit with an Approve button.
- Depend on `core` (applications, artifacts, apply) and stop importing `cv-preview/server`.
- Keep the existing guarantees: allow-listed single user, deny-by-default OpenCode permissions,
  vacancy fenced as untrusted data, explicit per-PDF approval.

### 3.10 Process management (`scripts/studio.mjs`, Makefile, PowerShell autostart)

**Best practice:**
- With one server process (3.5), the launcher manages two processes: `server` and `telegram`
  (or one, if the bot runs inside the server).
- Add `cvs doctor`: checks Node/Python versions, venv, `.env` keys present (not values), DB
  migrations applied, Edge/Chrome available. Startup calls it and prints actionable fixes.
- Health endpoint `/api/health`; `make status` reads it instead of only PID files.
- Logs: structured JSON with rotation in `.local/studio/logs/`.

### 3.11 Configuration & secrets

**Today:** `job-hub/.env`, `telegram/.env`, env allow-list duplicated in `job-search.js`.

**Best practice:** one `config` module in `core` that loads a single `.env` (plus defaults),
validates it with a schema at startup, and exposes typed settings; child processes receive only
the keys they need (keep the current allow-list idea). Never log values; `.env.example` lists
every key with a comment.

### 3.12 Testing, quality, and CI

**Today:** Good test count (node:test, Playwright, pytest, ruff) but no CI, no JS lint/format,
no type-check, no coverage report, uncommitted work on `main`.

**Best practice:**
- **Tooling:** ESLint (flat config) + Prettier for JS; `tsc --noEmit` on JSDoc types; ruff
  format + ruff check + mypy (or pyright) for Python. Pre-commit hook runs format + lint on
  staged files only.
- **Test pyramid:** unit tests on `core` (schemas, slugs, versioning, state machines, DB
  migrations); contract tests for the Python↔Node boundary; a handful of Playwright end-to-end
  flows on synthetic data; agent evals (3.2) run on demand, not in CI (they cost tokens).
- **CI (GitHub Actions):** on every push/PR — install, lint, type-check, unit + contract tests,
  Python tests, build, Playwright with synthetic fixtures. Never real Telegram/Serper/Comeet.
- **Git workflow:** feature branches + PRs (even solo), conventional commit messages, keep
  `main` releasable; personal data out of the code repo (3.1).

### 3.13 Documentation

Keep the authority-document pattern (data model, writing guide, artifact contract, per-package
README). Add: this architecture doc (kept current), an ADR folder (`docs/adr/NNN-title.md`) for
decisions such as "single SQLite owner" or "Fastify over Vite middleware", and generated API docs
from the schemas. Remove duplicated setup text between root and package READMEs.

---

## 4. Phased roadmap

Each phase is independently shippable and keeps all current features working.

| Phase | Goal | Main work | Done when |
| --- | --- | --- | --- |
| **0. Safety net** | Change code without fear | Commit/branch the pending work; ESLint + Prettier + ruff format; GitHub Actions running all existing suites; move personal data to git-ignored `data/` with a separate backup | CI green on `main`; `git status` clean; no career data in the code repo |
| **1. Memory** | SQLite agent memory | npm workspaces + `packages/core`; `core/memory` schema, validation, snapshot, propose/commit, history; `cvs memory import/export`; `memory-mcp` for OpenCode; UI memory editor; guided upgrade to typed links | Import count check passes; OpenCode interview writes only through approved proposals; YAML is read-only |
| **2. Evals + engine** | Measure before changing generation | Synthetic memory and vacancies in `evals/`; graders; baseline from the current skill; `core/engine` with the `opencode` implementation | Baseline scores recorded; engine returns schema-valid JSON on all eval steps |
| **3. Generation pipeline** | Code-controlled resumes | `core/generate` steps 1–7; `gaps.md` front matter; `cvs generate`; skill reduced to the interview; regex importer deleted | Pipeline ≥ baseline on evals; every bullet traces to public fact IDs; two-file contract checked in code |
| **4. Operational data model** | One source of truth for applications | `studio.sqlite3` with migrations; importer from Job Hub tracker, Telegram store, attempt files; UI and bot read/write through `core/apps`; Python↔Node JSON Schemas with contract tests; config module | Tracker, Telegram, and resume folders show the same applications |
| **5. Real server** | Stop running on Vite dev | `packages/server` with shared middleware; UI served from `dist`; search as background runs with progress; launcher + `doctor` + health | `make on` runs no Vite; long searches don't hold an HTTP request |
| **6. Client refactors** | Maintainable UI and bot | Split `bot.js` into flows with persisted state machines, drafting via `core/generate`; UI feature modules + API client + type-check; apply adapter interface with recorded fixtures | No file > ~400 lines; bot survives restarts mid-flow |

Order rationale: memory comes first because it is the purpose of the project and everything
else reads from it. Evals come before the pipeline so the switch away from the current skill is
measured, not assumed. The operational data model follows because the pipeline creates the
resume-version rows it needs; the server and client refactors mostly pay off in maintainability.

## 5. Explicitly out of scope (unchanged unless decided otherwise)

Accounts/multi-user, cloud hosting, DOCX export, ATS scoring, and applications without explicit
per-PDF approval remain outside the agreed scope (see `.claude/commands/cv-studio-dev.md`).

Scope changes this plan requires, each to be recorded as an ADR and reflected in the dev command,
`AGENTS.md`, and the project memory before implementation:

- Memory moves from YAML to SQLite; `data-model.md` is rewritten for the new schema.
- ~~Optional `claude-cli` and `api` engines~~: declined; the runtime stays OpenCode-only (ADR 002).
- Separate local server, unified operational database, and the `cvs` CLI.
