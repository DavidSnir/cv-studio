# ADR 001: Career memory moves from YAML to SQLite

- Status: accepted (2026-11-25)
- Plan: `docs/improvement-plan.md` §3.1 and phase 1

## Context

The career inventory is nine hand-edited YAML lists under `agent/inventory/`. Their rules are prose
(`agent/docs/data-model.md`), links are untyped, facts have no IDs, skills duplicate project tools,
and preferences given in chat are lost when a session ends. Every consumer (OpenCode agent, CV
Preview inventory graph) parses the files on its own.

## Decision

- Memory lives in one SQLite file, `memory.sqlite3`, in the private data folder. The folder is
  `data/` at the repository root (git-ignored) unless the `CV_STUDIO_DATA` environment variable
  names another folder.
- One module, `@cv-studio/core/memory` (`packages/core/memory/`), owns the schema, numbered
  migrations (`PRAGMA user_version`), and validation. Everything else (CLI, MCP server, CV Preview,
  later the bot and the generation pipeline) uses its API; nothing else runs SQL on the file.
- Reads: the model gets the whole memory as a Markdown snapshot. Writes: `propose` validates and
  stores a proposal without changing memory; `commit` applies it only after explicit user
  approval. Every applied change appends to a history table that is never edited.
- The database driver is Node's built-in `node:sqlite` (already used by the Telegram bot), so no
  native dependency is added. Node 22.14's build has no FTS5, so full-text search waits until it
  is needed (plan §3.1, rule 1); `search` uses plain substring matching until then.
- Validation uses zod.
- Interactive OpenCode sessions reach memory through an MCP server (`packages/memory-mcp`) whose
  commit tool requires OpenCode's `ask` permission.
- The YAML files become read-only after a verified import and are archived one release later.
  `cvs memory export` writes a readable mirror for diffs and plain-text backup; it is never edited.

## Consequences

- Scope changes: the runtime is no longer purely file-based for career facts. The dev command,
  `AGENTS.md`, and `agent/docs/data-model.md` are updated to match.
- Root `package.json` gains npm workspaces for `packages/*`. CV Preview and Telegram keep their own
  lockfiles until a later phase.
- Personal data stays out of git: `/data/` is ignored like `agent/inventory/`.
- Not decided here: model engines (phase 2), the operational `studio.sqlite3` (phase 4).
