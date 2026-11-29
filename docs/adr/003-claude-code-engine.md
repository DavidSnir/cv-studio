# ADR 003: Claude Code as a second model engine

- Status: accepted (2026-11-26, user decision); amends ADR 002
- Plan: `docs/improvement-plan.md` §3.2 and §5

## Context

ADR 002 made OpenCode the only engine. In phase 2 the free OpenCode model hit its usage limit
repeatedly, blocking the live eval runs. The user asked for Claude Code as an alternative.

## Decision

- `core/engine` gains `createClaudeCliEngine`, running the user's installed `claude -p` once per
  model call (their Claude subscription; no API key, no Agent SDK, no `api` engine).
- Each call runs in an empty temp directory with no tools, no MCP servers, no settings sources, no
  slash commands and no session persistence, so it only completes text. Replies use the same
  JSON/zod/repair loop as the OpenCode engine.
- OpenCode stays the default and the runtime agent (skill runs, Telegram) stays OpenCode-only.
  Claude Code is selected per run (`--engine claude-cli` in evals).

## Consequences

- Eval and pipeline steps can run on Claude when OpenCode's limit is reached; results record
  `meta.engine` and `meta.model`, so scores stay comparable only within one engine/model.
- No token counts (the CLI JSON has them, but the contract still reports attempts and time only).
- A third engine still needs a new ADR.
