# @cv-studio/cli (`cvs`)

Command line for CV Studio's career memory. It is built on `@cv-studio/core/memory` only: it
never opens the database file or touches its tables. Design background: `docs/adr/001-memory-in-sqlite.md`
and `docs/improvement-plan.md` §3.1.

```text
cvs memory import <dir> [--commit] [--replace [--force]] [--allow-unmapped] [--db <path>]
cvs memory export [--out <dir>] [--db <path>]
cvs memory snapshot [--public] [--db <path>]
cvs memory history [--id <id>] [--limit <n>] [--db <path>]
```

Run it from the repository root with `node packages/cli/bin/cvs.js …` (or `npx cvs …` after
`npm install`). The database is `memory.sqlite3` in `CV_STUDIO_DATA` (default `<repo>/data/`),
or the file given with `--db`. Exit codes: `0` ok, `1` errors, `2` usage.

## `memory import`

Reads a YAML inventory in the pre-import format (the `agent/inventory/` archive; the format is the mapping table below, and the old `agent/docs/data-model.md` in git history before 2026-11-25) and maps it into memory. The
YAML is only read.

**The default is a dry run.** The mapping is proposed against the database, a report is printed,
and the proposal is discarded. A dry run against a database file that does not exist yet uses a
temporary in-memory database and creates nothing. Against an existing database the proposal is
stored and then discarded, which leaves one discarded proposal row (no change to memory). The
report has:

- the counts expected from the YAML next to the counts mapped (entries per category, facts,
  links, sources, skills, preferences). `<-- differs` marks a mismatch;
- every item that could not be mapped (file, entry ID, field, reason);
- all validation errors and warnings from `core/memory`.

**`--commit`** commits the proposal as actor `cvs-import`, but only when the counts match, there
are no errors and nothing is listed under "Not mapped". Otherwise nothing is written and the
exit code is 1 (a dry run exits 1 in the same cases). Unmapped items would be silently missing
from memory. **`--allow-unmapped`** imports anyway; the report still lists them as "not stored
in memory".

**`--replace`** is required to import into a database that already has entries, skills or
preferences. Without it the command refuses (exit 1), because importing a second time would
overwrite memory edited since the first import. With it, the existing records are deleted in the
same proposal (a dry run lists the IDs). Fact and source numbers continue where they were, since
IDs are never reused, and edits made since the last import survive only in history. It also
refuses when the history has changes by actors other than `cvs-import`, unless `--force`.

Checks, in order: duplicate IDs (entries, skills and the profile share one namespace; also
preferences and explicit fact and source IDs) are errors. Everything the mapper reports as not
mapped or as an error is left out of the *expected* counts, so a difference between expected and
mapped counts always means a bug, and `--allow-unmapped` is the only switch for known losses.
Before any commit the mapped operations are also imported into a scratch database and the stored
counts must equal the mapped counts, so a silent merge in memory is caught before the commit.
Only lower-case `.yaml` / `.yml` files directly in the folder are read; other files and
subfolders are listed as ignored. YAML errors show file, position and code only, never content.

### Mapping

| YAML | Memory |
| --- | --- |
| `profile.yaml` | entry `profile`, category `profile`; contact fields (`name`, `city`, `links` …) in `extra` |
| `<name>.yaml` list | entries; category is the singular of the file name (`projects` → `project`; `education`, `experience`, `volunteering` stay) |
| `skills.yaml` | skills, `explicit: true` (`name`, `category`, `description`, `proficiency`, `visibility`) |
| `preferences.yaml` (optional) | preferences (`id`, `rule`, `scope`, `active`) |
| `title` / `name` / `institution` | entry `title` (first present; the others stay in `extra`) |
| `organization` / `issuer` | `organization` |
| `start_date`, `end_date`; `issued_date` or `date` | `start_date`, `end_date`; `visibility`, `last_confirmed` as is |
| `contributions`, `outcomes`, `responsibilities`, `problem`, `context` and `team_context` (a `context` fact with `personal: false`), `personal_role`, `methods`, `coursework`, `activities`, `description` | facts of kind `contribution`, `outcome`, `responsibility`, `problem`, `context`, `role`, `method`, `coursework`, `activity`, `description`, in file order |
| outcome written as a mapping | one `outcome` fact with readable text and `metric` `{value, unit, scope, baseline, estimate, details}` (`details` is the original mapping) |
| `tools`, `kind`, `location`, `qualification`, `field`, `status`, `links`, `usage_context`, `credential_url`, `expiry_date`, any other simple field | `extra` |
| `related_ids` | links of type `related` |
| `evidence_ids` (skills and languages) | links of type `demonstrates` |
| `sources` | sources of the entry |

Structured outcomes: the text is the mapping's `text` (or `statement`, `summary`, `description`,
…); without one, it is composed from value, unit, scope and baseline. `estimate` is true only when
the mapping says `estimate: true` (or `estimated` / `approximate`); wording is never
interpreted. Outcomes whose text reads like an estimate (approximately, about, roughly, `~`)
are listed as "candidates to mark as estimates". An outcome mapping without a usable `value` is stored as plain text and reported.

Not mapped, and reported: a fact field holding a mapping other than an outcome, `evidence_ids`
on entries that are not skills or languages, extra fields on skills (they have no `extra`),
sources on skills, values nested more than two levels, unknown source or preference fields.

Two extensions exist so that the exporter can write what plain fields cannot: `typed_links:
[{type, to}]` for link types other than `related` and `demonstrates`, and `facts: [{id, kind,
text, personal, visibility, metric, sources, typed_links}]`, which keeps fact IDs and carries a
fact's own sources and links (sources may carry an `id` too). An entry may also carry `category:` to override the file name (honoured only in files that
start with the generated-file comment; in hand-written files it is stored in `extra`) and
`extra:` to hold fields whose names the importer reads itself. Values that are present but not
taken are kept in `extra` (aliases and non-text titles) or reported as not mapped.

## `memory export`

Writes a read-only mirror to `<data folder>/export/` (or `--out`): one YAML file per category in
the shape the importer reads, plus `memory.md`, the full snapshot. Every file starts with
`Generated by cvs memory export; do not edit. Re-import only to restore.` Earlier generated
files that are no longer part of the export are removed. The command refuses (exit 1, nothing
written) when the folder holds any YAML file or `memory.md` that does not start with that line.

The mirror contains private entries. Keep it inside the git-ignored data folder.

Round trip: importing an export into an empty database gives the same snapshot, including
fact-level sources and links and the IDs of facts and sources after deletions (entries with such
facts are written in the `facts:` form).

## `memory snapshot` and `memory history`

`snapshot` prints the whole memory as Markdown (private items included; `--public` leaves them
out). `history` prints one line per change (number, time, actor, operation, target, note). It
never prints record contents, because history keeps private content.

## Development

```text
npm test -w @cv-studio/cli
```

Tests use the invented inventory in `test/fixtures/inventory/` and temporary folders, with
`CV_STUDIO_DATA` set per test. They never read `agent/inventory/` or `data/`.
