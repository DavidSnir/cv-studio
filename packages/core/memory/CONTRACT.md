# `@cv-studio/core/memory` API contract

This is the interface the CLI, the MCP server and CV Preview build against. Change it only through
the lead. Design background: `docs/improvement-plan.md` §3.1 and `docs/adr/001-memory-in-sqlite.md`.

## Opening

```js
import { openMemory, resolveMemoryPath } from '@cv-studio/core/memory';

resolveMemoryPath(env = process.env) // → <CV_STUDIO_DATA or <repo>/data>/memory.sqlite3
const memory = openMemory({ path })  // ':memory:' allowed; creates/migrates; WAL for files
memory.close()
```

`openMemory({ path, readOnly: true })` opens an existing file for reading only: it never creates,
migrates or writes the file. A missing or empty file throws `not_found`, an older schema
`schema_outdated`, and `propose`/`commit`/`discard` throw `read_only`. Use it for every read
path (UI GET routes, `cvs memory snapshot`).

`openMemory` runs pending migrations inside a transaction. Before migrating an existing non-empty
file whose `user_version` is behind, it copies the file to `<name>.bak-v<old>-<timestamp>`.
The database driver is `node:sqlite` (`DatabaseSync`). No other module opens the file.

## Data shapes

IDs of entries, skills and preferences match `^[a-z0-9]+(-[a-z0-9]+)*$` and are unique across
entries and skills. Fact IDs are `<entry_id>.f<N>`; source IDs are `<owner_id>.s<N>`, where the
owner is the entry or fact the source belongs to. A missing ID in a proposal is assigned when the
proposal is created and shown in its diff.

```ts
Entry = {
  id, category,          // profile|education|experience|project|certification|language|volunteering|award|<other kebab>
  title,                 // required except for 'profile'
  organization?, start_date?, end_date?,   // dates: ^\d{4}(-\d\d){0,2}$ | 'present' | null
  visibility: 'public'|'private' = 'public',
  last_confirmed?,       // date string
  extra: object = {}     // category fields with no column: kind, location, tools[], qualification,
                         // status, links[], proficiency, issuer, contact fields of 'profile', …
}
Fact = {
  id, entry_id,
  kind,                  // contribution|outcome|responsibility|problem|context|role|method|coursework|activity|description|other
  text,
  personal?: boolean|null,   // own work (true) vs team result (false); null = not yet marked
  metric?: { value, unit?, scope?, baseline?, estimate: boolean, details?: object } | null,
  visibility: 'public'|'private' = 'public',
  position: integer      // order within the entry
}
Link = { from_id, to_id, type }   // type: done_during|part_of|demonstrates|follow_up_of|related
                                  // endpoints: entry, fact or skill IDs
Source = { id, entry_id?, fact_id?, kind, supports, reference?, shareable: boolean = false }
Skill = { id, name, category?, explicit: boolean, proficiency?, description?, visibility = 'public' }
Preference = { id, rule, scope, active: boolean = true }   // scope: style|never_claim|ordering|wording
```

The single profile entry has `id: 'profile'` and `category: 'profile'`; its contact fields sit in
`extra`. A private entry makes all its facts and sources private regardless of their own field.

## Changes (proposal input)

A proposal is an ordered array of operations, applied in order inside one transaction:

```ts
{ op: 'upsert_entry', entry }        { op: 'delete_entry', id }      // delete cascades facts, sources, links
{ op: 'upsert_fact', fact }          { op: 'delete_fact', id }
{ op: 'add_link', link }             { op: 'remove_link', link }
{ op: 'upsert_source', source }      { op: 'delete_source', id }
{ op: 'upsert_skill', skill }        { op: 'delete_skill', id }
{ op: 'upsert_preference', preference }   { op: 'delete_preference', id }
```

Upserts replace the whole record (missing optional fields become their defaults).

## Methods

```ts
snapshot({ includePrivate = true } = {}) → string
```
The whole memory as compact Markdown: profile, entries by category with their IDs, facts with IDs
and kind (and `personal`), metrics, links, sources (reference shown only when shareable), skills
with their evidence IDs, and active preferences. Private items are marked `[private]`; with
`includePrivate: false` they are omitted. The output is deterministic for the same data.

```ts
get(id) → { type: 'entry'|'fact'|'skill'|'preference', record, facts?, sources?, links: { out, in } } | null
list({ includePrivate = true } = {}) → { entries, facts, links, sources, skills, preferences }   // every record, ordered by ID
search(text, { limit = 20, includePrivate = true } = {}) → [{ type, id, entry_id?, snippet }]   // case-insensitive substring
evidence(skillIdOrName) → { skill, supported: boolean, paths: [{ via: 'link'|'tools', ids: [..] }], warnings: [] }
validate() → { errors: Issue[], warnings: Issue[] }      // integrity of the stored memory
propose(changes, { actor, note? }) → { ok: true, id, diff, warnings } | { ok: false, errors, warnings }
commit(proposalId, { actor }) → { changeIds: number[] }
discard(proposalId) → void
history({ targetId?, limit = 50 } = {}) → Change[]      // newest first
```

`Issue = { code, message, target_id?, op_index? }`; `Change = { id, at, actor, op, target_id,
before, after, note, proposal_id }`.

- `propose` validates the operations, applies them to a copy inside a rolled-back transaction, and
  runs the integrity rules on the result. Only a valid proposal is stored (`proposals` table, status
  `open`, with the ID of the latest change as its base). It never changes memory. `diff` is
  Markdown showing before/after per operation, readable by the user approving it.
- `commit` applies an open proposal in one transaction and appends one `changes` row per
  operation. It fails with a coded error if the proposal is unknown, not open, or stale (memory
  changed since its base): the caller must propose again. Commit is the only write path.
- Errors thrown by the module are `MemoryError` with `code` and `message`; they never include
  SQL text.

### Privacy of what the methods return

- `list` without private items drops private entries, facts (including those under a private entry), skills and sources, and every link with a private end. Preferences are always returned.
- `snapshot` and `search` can leave private items out (`includePrivate: false`). `search` with
  `includePrivate: false` also hides public facts under a private entry and private skills.
  `limit` must be a positive integer, otherwise the default applies (as for `history`).
- `get`, `evidence`, `history`, and the `diff` and `warnings` of `propose` always return private
  content, as stored. They are for the owner. A caller that produces anything employer-facing (the
  MCP server, the CLI, the UI, the generation pipeline) must filter private items itself and must
  not pass these results on unfiltered.
- `history` and the `proposals` table keep private content forever: `changes.before`/`after`
  hold full records (a deleted private entry is kept in `before` with its cascade), and proposals
  keep their `ops` and `diff`, committed or not. The module has no purge or redact path, and
  backup files copy it too. A "forget" operation is a planned follow-up, not part of this API.
- Link changes are recorded in `changes` under the link's `from_id`; the whole link is in
  `before`/`after`. `history({ targetId })` with a link's `to_id` does not find them.
- Fact and source IDs assigned by the module are never reused after a delete (the next number is
  taken from live rows and from history).
- Short fields (metric `value`/`unit`/`scope`/`baseline`, source `kind`, skill `category` and
  `proficiency`) must not contain line breaks or control characters. The snapshot also flattens
  every free-text field to one line.
- `start_date` may not be `present`; only `end_date` may. `note` of `propose` must be a string if
  given. `discard(proposalId, { actor? })` only closes an open proposal.

## Integrity rules (run on every proposal; `validate()` runs them on stored memory)

Errors (block the proposal):
- Schema/shape violations of the records above; unknown op.
- Duplicate ID; link, fact or source pointing at a missing ID; link to itself.
- Date not matching `^\d{4}(-\d\d){0,2}$`, `present` or null; end before start when both are dates.
- A certification without `extra.status` in `planned|in_progress|earned|expired`.
- A `demonstrates` link whose `from_id` is not a skill or a language entry.

Warnings (shown in the diff, do not block):
- A skill whose evidence does not reach a substantive fact or entry. Evidence follows
  `demonstrates` links (through other skills allowed, cycles ignored) and entries whose
  `extra.tools` names the skill (case-insensitive). Only public entries and facts count for a
  public skill.
- An entry other than profile with no facts.
- A relevant fact whose entry's `last_confirmed` is older than 12 months (snapshot also flags it).

## Tables (implementation detail; only this module touches them)

`entries`, `facts`, `links`, `sources`, `skills`, `preferences`, `changes` (append-only),
`proposals`. No FTS table yet: Node 22.14's `node:sqlite` is built without FTS5.
