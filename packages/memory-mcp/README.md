# @cv-studio/memory-mcp

MCP stdio server that gives OpenCode (or any MCP client) access to CV Studio memory through
`@cv-studio/core/memory`. It never touches the database directly.

## Run

```
node packages/memory-mcp/bin.js          # or: npx cv-studio-memory-mcp (after npm install)
```

- Database: `resolveMemoryPath()` → `<CV_STUDIO_DATA or <repo>/data>/memory.sqlite3`. It is opened
  once per process and closed on SIGINT, SIGTERM, SIGHUP and when stdin ends.
- Actor recorded in history: `opencode`, or the `CV_STUDIO_ACTOR` environment variable.
- stdout is the MCP channel; the server logs nothing else to it.

## Tools

| Tool | Purpose |
| --- | --- |
| `memory_snapshot({public?})` | Whole memory as Markdown. Call first. `public: true` hides private items. |
| `memory_get({id})` | One entry/fact/skill/preference with facts, sources, links. |
| `memory_search({text, limit?})` | Case-insensitive substring search. |
| `memory_evidence({skill})` | Evidence paths for a skill. |
| `memory_propose({changes, note?})` | Validate and store a proposal. Changes no memory; stores the proposal for review. Returns `proposal_id`, `diff`, `warnings`, or errors. |
| `memory_commit({proposal_id, diff})` | Apply an approved proposal. `diff` must be the exact text `memory_propose` returned in this process (so the approval prompt shows it); otherwise `proposal_diff_mismatch`. Also fails if closed or stale. |
| `memory_discard({proposal_id})` | Close a proposal without applying it. Changes no memory. |
| `memory_history({id?, limit?})` | Committed changes, newest first. |
| `cv_fit({markdown, style?, spacing?})` | Page-fit check: does the draft fit one A4 page, how many lines to cut, per-section sizes. Read-only, no memory access; needs Edge/Chrome/Chromium. Wraps `cv-preview/cli/measure-fit.js`. |

Failures come back as tool errors (`isError`) with JSON `{ "error": { "code", "message", "details?" } }`.
Unexpected failures are reduced to `internal_error` with no stack trace or internal message.

`memory_get`, `memory_evidence` and `memory_history` return private content as stored (see
`packages/core/memory/CONTRACT.md`); only `memory_snapshot` has a `public` switch. Use this server
for the owner's interactive session, not for anything employer-facing.

## OpenCode config

Put this in `opencode.json` (project) or the global config. `cv_studio` is the server name; OpenCode
exposes its tools as `cv_studio_memory_snapshot`, `cv_studio_memory_commit`, and so on.

OpenCode V1 config (`opencode.ai/v1/docs`; `mcp.<name>`, `permission` map):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "cv_studio": {
      "type": "local",
      "command": ["node", "packages/memory-mcp/bin.js"],
      "enabled": true,
      "environment": { "CV_STUDIO_ACTOR": "opencode" }
    }
  },
  "permission": {
    "cv_studio_memory_commit": "ask"
  }
}
```

OpenCode V2 config (current `opencode.ai/docs`; `mcp.servers.<name>`, ordered `permissions` rules,
`disabled` instead of `enabled`, and tools run through Code Mode unless `codemode: false`):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "cv_studio": {
        "type": "local",
        "command": ["node", "packages/memory-mcp/bin.js"],
        "codemode": false,
        "environment": { "CV_STUDIO_ACTOR": "opencode" }
      }
    }
  },
  // Keep this rule LAST: the last matching rule wins, so a later broad rule would override it.
  "permissions": [
    { "action": "cv_studio_memory_commit", "resource": "*", "effect": "ask" }
  ]
}
```

Use only one of the two, matching the installed OpenCode version. Run `opencode mcp list` to check
that the server connects. Relative paths in `command` resolve from the workspace directory (the V2 default `cwd`), so use an
absolute path if OpenCode may start elsewhere.

`ask` is bypassed by `opencode --auto`; do not run memory sessions with it, or `memory_commit` runs
without the user seeing the diff. The approval prompt shows the tool arguments, which is why
`memory_commit` takes the diff.

## Tests

`npm test` (from the repo root or this folder) uses the SDK's in-memory transport and temp
databases only.
