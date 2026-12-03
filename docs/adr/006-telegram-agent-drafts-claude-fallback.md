# ADR 006: Telegram drafts run as plain agent turns, with a Claude (herdr) fallback

- Status: accepted (2026-12-02, user decision); amends ADR 003 and ADR 004

## Context

Phase 6 moved Telegram drafts onto the three-step JSON pipeline (ADR 004). In use, the JSON prompts were
heavier than the task needs, a model call hung until its timeout, and the usage limit of the free OpenCode
model blocked drafts. ADR 004 ruled out any automatic fallback.

## Decision

- Telegram drafts and revisions are plain OpenCode agent turns in the application's own session. The prompt is
  the company, role, description and requirements. The pipeline stays for the CLI and evals only.
- When that turn fails on a usage limit, the bot starts a regular Claude Code agent in a herdr terminal
  in a visible tab (`herdr-app do tab.new`, working directory `agent/`) with the **same prompt** as its first
  message, so both agents behave alike. Claude uses the same `cv_studio` MCP tools
  (`agent/.mcp.json`, including `cv_fit`) and the same `cv-studio-run` skill (`agent/.claude/skills/`, a copy
  of the OpenCode one that a test keeps identical). The bot waits for the two files and ends the terminal.
  Memory write tools stay off by instruction; `memory_commit` also asks in `agent/.claude/settings.json`.
- This is the one automatic fallback. It applies to Telegram drafts and revisions only, never to chat turns.

## Consequences

- Needs `herdr-app` and `hc` on the bot's PATH (or `HERDR_APP_BIN`, `HC_BIN`) and the herdr window open and a Claude Code login in the same Windows session.
- The Claude worker runs with `--permission-mode acceptEdits`; it can write files under `agent/` and is told
  not to read user data folders. This is an instruction, not a sandbox.
- No verification yet that a first-run folder-trust prompt cannot stall the worker; that ends as a timeout.
