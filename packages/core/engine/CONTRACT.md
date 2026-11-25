# `@cv-studio/core/engine` API contract

The model engine behind the generation pipeline (phase 3) and the evals (phase 2). Change it only
through the lead. Background: `docs/improvement-plan.md` §3.2 and `docs/adr/002-opencode-only-engine.md`
(OpenCode is the only real engine; a deterministic fake exists for tests and eval plumbing).

## Interface

```js
import { createOpenCodeEngine, createFakeEngine, EngineError } from '@cv-studio/core/engine';

const engine = createOpenCodeEngine({ client, model, transport, timeoutMs, maxRepairs, logger });
const { data, usage, meta } = await engine.complete({ system, prompt, schema, name, signal });
```

- `system`: string. Fixed instructions for the step (role, rules, the JSON-only requirement).
- `prompt`: string. Step input. Untrusted content (vacancy text, memory values) is already fenced by
  the caller; the engine does not interpret it.
- `schema`: a zod schema. `data` is the parsed reply **after** `schema.parse`, never raw model text.
- `name`: short step label (`requirements`, `evidence`, `draft`, `rubric`, …); set as `details.step` on every
  `EngineError` and included in log records.
- `signal`: optional `AbortSignal`; abort throws `EngineError('aborted')`. The session transport also interrupts
  the session; `generate.text` takes no signal, so that HTTP call keeps running in the background until it ends.
- `usage`: `{ attempts, elapsedMs }`. Token counts are not reported: assistant messages carry none
  (observed on v2.4.1); revisit if a later client exposes them per call.
- `meta`: `{ engine: 'opencode'|'fake', model: '<provider>/<id>[#variant]'|null, transport }`. The
  pipeline records `meta.model` with each resume version.

`engine.describe()` returns `meta` without calling a model.

`logger` (optional) receives `logger.info({ event, step, ok, code, attempts, elapsedMs, engine, model, transport })`
once per `complete()` call: metadata only, never prompts or replies.

## Reply handling (both engines run the same code path after the raw text is obtained)

1. The engine appends to `system` a fixed instruction: reply with exactly one JSON object, no prose,
   no code fences, plus a JSON Schema rendering of `schema` (`z.toJSONSchema`).
2. Extract JSON from the reply: the whole trimmed text; else the single fenced ```json block; else
   the outermost `{…}` span. Anything else is `invalid_output`.
3. `schema.safeParse`. On failure, send a **repair** turn carrying the previous reply and the
   flattened zod issues (path + message, ≤ 2 KB), asking for a corrected object only.
4. At most `maxRepairs` repair turns (default 2), so at most 3 model calls. Then throw
   `EngineError('invalid_output', { issues, attempts })`. The raw reply is never put in the error
   message (it may echo private memory); it is available only as `error.details.lastReply` for
   local debugging and is never logged by the engine.

## `opencode` engine

- `client`: an `@opencode/client` promise client (`OpenCode.make(...)`); the caller connects
  (`Service.ensure()`), so tests inject a mock. The engine never starts or configures OpenCode.
- `model`: `{ providerID, id, variant? }` or `null` (OpenCode's default). Same format as Telegram's
  `OPENCODE_MODEL` (`provider/model#variant`); `parseModelRef(string)` is exported.
- `transport`:
  - `'generate'` (default): `client.generate.text({ prompt, model })`. No session, agent, tools or
    permissions are involved. `system` and `prompt` are joined into one prompt with clear
    `<system>`/`<input>` sections; repairs are new independent calls that include the prior reply.
  - `'session'` (fallback): one new session per `complete()` call in an empty temporary directory,
    permissions `[{ action: '*', resource: '*', effect: 'deny' }]`, repairs as further turns in the
    same session, session removed afterwards (also on error). Reply text = text parts of the latest
    assistant message, as in `telegram/src/agent.js`.
  The phase 2 live spike decides which transport is the default; both stay tested.
- `timeoutMs` (default 5 min) covers one model call; on timeout the session transport interrupts
  the session. Errors are mapped, never retried automatically except schema repairs:

| `EngineError.code` | Cause |
| --- | --- |
| `quota` | `provider.free-limit` or HTTP 429; `details.retryAfterMs` when given |
| `auth` | HTTP 401/403 from the provider |
| `unavailable` | OpenCode not reachable, or the client threw a transport error |
| `timeout` | `timeoutMs` elapsed |
| `aborted` | `signal` aborted |
| `invalid_output` | no JSON object or schema still invalid after repairs |
| `model_error` | any other failed turn |

Error messages are short and fixed per code; provider response bodies are not copied into them. Zod
issues sent back in repairs or kept in `details.issues` carry paths and messages only (an unrecognized-key
issue says "Unrecognized keys." without naming them), never model-supplied values.

## `fake` engine

`createFakeEngine({ replies })`: `replies` is a function `({ name, system, prompt, attempt }) =>
string` or an object `{ [name]: string | string[] }` (an array gives successive attempts). Raw
replies go through the same extraction, validation and repair loop, so invalid fixtures exercise
repairs; it accepts `maxRepairs` like the real engine. A missing reply for a step is a fixture bug and
throws a plain `Error` (not `EngineError`). `meta.engine` is `'fake'`, `meta.model` is `null`. No network,
deterministic.

## Out of scope

Streaming, tool use, multi-turn chat for callers, other providers (needs a new ADR), caching.
