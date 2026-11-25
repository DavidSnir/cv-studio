# CV Studio: development workspace

Choose the workflow by the user's task, not just the directory being edited.

- **Develop:** When changing CV Studio's reusable instructions, skills, data conventions, templates, or future code, load `cv-studio-dev` (OpenCode) or run `/cv-studio-dev` (Claude Code). If not available in the current session, read `.opencode/skills/cv-studio-dev/SKILL.md` or `.claude/commands/cv-studio-dev.md` directly.
- **Run:** When collecting personal career facts, updating the inventory, or generating/revising a resume, read `agent/AGENTS.md` and use its runtime workflow. These tasks are not application development.
- **Export:** When converting an existing Markdown CV to PDF or troubleshooting a CLI export, read `agent/AGENTS.md` and use its export skill.
- **Telegram:** When changing the Telegram bot, read `telegram/README.md` and `cv-preview/README.md#comeet-applications`. Reuse CV Preview's application modules and attempt store, keep the application profile out of model prompts, and verify with synthetic bots/jobs only.
- Keep career runtime files inside `agent/`; the memory database lives in the git-ignored `data/` folder (or `CV_STUDIO_DATA`), reached only through `packages/core/memory` (see `docs/adr/001-memory-in-sqlite.md`). Telegram's private state and application profile stay inside `telegram/.local/`; neither location is for development fixtures.
- Preserve `deep-research-report.md` as the original research input. Its opaque citations and unavailable download links are not independently verified sources.
- Personal inventory, the `data/` folder, generated resumes, application profiles, and Telegram state are user data. Development examples and checks belong outside those live folders.

## Development workflow

Planned work follows `docs/improvement-plan.md`, one phase at a time. Start from its "Current status" section and keep it up to date.

- **Lead:** the user's main agent splits a phase into tasks, each with the files it owns and a "done when". It reviews and merges every change and is the only one who merges. Nothing is pushed without the user.
- **Workers:** one task per git worktree and branch, run as a background herdr-core terminal (`hc run --bg`, at most 3 at once) that reports back with `hc send`. Parallel tasks must not touch the same files.
- **Gates:** tests, lint and build pass, then a reviewer agent checks the diff, then the lead merges. The user approves each phase's plan and its result.
- Workers never touch user data. Migrations of real data are run by the lead, after a backup and with the user's approval.
