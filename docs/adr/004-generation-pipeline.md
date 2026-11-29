# ADR 004: Generation pipeline choices (phase 3)

- Status: accepted (2026-11-29, user decision)
- Plan: `docs/improvement-plan.md` §3.2; contract `packages/core/generate/CONTRACT.md`

## Decision

- **Engine:** OpenCode is the default. Claude Code (ADR 003) is used only when the caller asks for it.
  No automatic fallback, so career data never moves to another provider on its own.
- **Private facts stay out of prompts.** Only the public snapshot is sent. This replaces §3.2 step 1
  ("public and private, marked").
- **Telegram's drafting and revision move to the pipeline in phase 3** (planned for phase 6), because
  the run skill stops drafting. Splitting the bot stays in phase 6.

## Consequences

- When OpenCode's quota is reached, generation stops and says so.
- The model cannot use private facts even as background reasoning.
- The switch-over happens only after the pipeline passes the eval gate against the Claude baseline.
