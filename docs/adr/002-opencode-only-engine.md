# ADR 002: OpenCode is the only model engine

- Status: accepted (2026-11-25, user decision)
- Plan: `docs/improvement-plan.md` §3.2 and §5

## Context

The plan proposed a swappable engine for the generation pipeline: OpenCode (free) by default, plus
optional `claude-cli` (the user's Claude subscription) and `api` (pay per token) engines. The dev
command's scope lists extra model API integration as out of scope, so the optional engines needed
the user's decision before phase 2.

## Decision

- OpenCode is the only engine. No `claude-cli` engine, no `api` engine, no Claude Agent SDK.
- `core/engine` keeps a small interface (`complete({ system, prompt, schema })`) with one real
  implementation, `opencode`, and a deterministic fake used only in tests and evals plumbing.
- The runtime stays "OpenCode-only"; the scope text's exclusion of extra model API integration is
  unchanged.

## Consequences

- Phase 2 builds the `opencode` engine and the eval baseline only; phase 3 drops the optional
  `claude-cli` engine.
- Output quality is bounded by the free models OpenCode offers; the eval set (phase 2) is what
  measures it.
- Adding another engine later needs a new ADR.
