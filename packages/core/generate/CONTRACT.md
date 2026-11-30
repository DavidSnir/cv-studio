# `@cv-studio/core/generate` contract

Code controls generation; the model only does the three judgment steps. Change this only through the lead.
Decisions: ADR 004.

## Pipeline

`generate({ memory, vacancy, engine, outRoot | directory, measureFit, previous?, changes?, now?, signal?, log? })`

- `directory`: write exactly this new `v<N>` folder instead of choosing one under `outRoot` (Telegram).

- `memory`: an open `core/memory` handle, normally `readOnly: true`. Only public data is read into prompts
  and documents (`includePrivate: false`).
- `vacancy`: `{ company, role, text, posting_url?, job_identity? }`. Untrusted data.
- `engine`: a `core/engine` engine.
- `measureFit({ markdown }) → { fits, overflowLines, sections }`: injected (CV Preview's), or `null` to skip.

Steps: requirements → evidence → draft → `checkDraft` (at most 2 repair rounds with the exact errors) →
render → page fit (at most 2 trim rounds) → `checkDocuments` → write the next version folder.

Returns `{ status: 'ok', directory, version, warnings, pages_fit }` or
`{ status: 'rejected', errors }`. Engine errors (`quota`, `auth`, `timeout`, `aborted`, `unavailable`) are
thrown unchanged. Nothing is written unless the status is `ok`. After the model's rounds, code removes trailing bullets and items. A draft that still overflows after the trim
rounds is written, with a warning.

## Checks (`check.js`)

`Problem = { code, message, ids? }`.

- `checkDraft({ draft, evidence, requirements, memory }) → { errors, warnings }`
  - `unknown_id`: every cited id exists in the public memory.
  - `wrong_entry`: a bullet's facts belong to its item's entry or an entry linked to it.
  - `unevidenced_skill`: a skill citing only skill ids needs `memory.evidence(id).supported`.
  - `repeated_project`: a project entry has bullets in one item only.
  - `internal_id`, `placeholder`: none in employer-facing text.
  - warnings: `ungrounded_term` (number or term in a bullet missing from its sources).
- `checkDocuments({ resumeMd, gapsMd, memory }) → Problem[]`
  - `private_text`, `nonshareable_ref` (both documents); `foreign_contact`, `internal_id`,
    `placeholder` (`resume.md`).

## Rendering (`render.js`)

- `renderResume({ draft, memory }) → string`: the header (name, city, country, email, phone, links) comes
  only from the public `profile` entry, never from the model.
- `renderGaps({ vacancy, requirements, evidence, draft, version, engine, created, warnings }) → string`:
  YAML front matter (`company`, `role`, `posting_url`, `job_identity`, `version`, `engine`, `created`), then
  `## Application context`, `## Requirements and evidence` (every requirement), `## Gaps` (job-fit gaps
  and information gaps).

## Versions

`<outRoot>/<company-role slug>/v<N>/{resume.md,gaps.md}`, following `agent/docs/artifact-contract.md`.
Existing versions are never touched.
