# @cv-studio/cli (`cvs`)

Command line for CV Studio's career memory. It is built on `@cv-studio/core/memory` only: it
never opens the database file or touches its tables. Design background: `docs/adr/001-memory-in-sqlite.md`
and `docs/improvement-plan.md` §3.1.

```text
cvs memory import <dir> [--commit] [--replace] [--db <path>]
cvs memory export [--out <dir>] [--db <path>]
cvs memory snapshot [--public] [--db <path>]
cvs memory history [--id <id>] [--limit <n>] [--db <path>]
```

Run it from the repository root with `node packages/cli/bin/cvs.js …` (or `npx cvs …` after
`npm install`). The database is `memory.sqlite3` in `CV_STUDIO_DATA` (default `<repo>/data/`),
or the file given with `--db`. Exit codes: `0` ok, `1` errors, `2` usage.

## `memory import`

Reads the YAML inventory described in `agent/docs/data-model.md` and maps it into memory. The
YAML is only read.

**The default is a dry run.** The mapping is proposed against the database, a report is printed,
and the proposal is discarded. A dry run against a database file that does not exist yet uses a
temporary in-memory database and creates nothing. The report has:

- the counts expected from the YAML next to the counts mapped (entries per category, facts,
  links, sources, skills, preferences). `<-- differs` marks a mismatch;
- every item that could not be mapped (file, entry ID, field, reason);
- all validation errors and warnings from `core/memory`.

**`--commit`** commits the proposal as actor `cvs-import`, but only when the counts match and
there are no errors. Otherwise nothing is written and the exit code is 1. Items listed under
"Not mapped" that are not counted (for example a field nested too deeply to store) do not block
the commit: read that list before committing.

**`--replace`** is required to import into a database that already has entries, skills or
preferences. Without it the command refuses (exit 1), because importing a second time would
overwrite memory edited since the first import. With it, the existing records are deleted in the
same proposal. History keeps everything.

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
| `contributions`, `outcomes`, `responsibilities`, `problem`, `context` and `team_context`, `personal_role`, `methods`, `coursework`, `activities`, `description` | facts of kind `contribution`, `outcome`, `responsibility`, `problem`, `context`, `role`, `method`, `coursework`, `activity`, `description`, in file order |
| outcome written as a mapping | one `outcome` fact with readable text and `metric` `{value, unit, scope, baseline, estimate, details}` (`details` is the original mapping) |
| `tools`, `kind`, `location`, `qualification`, `field`, `status`, `links`, `usage_context`, `credential_url`, `expiry_date`, any other simple field | `extra` |
| `related_ids` | links of type `related` |
| `evidence_ids` (skills and languages) | links of type `demonstrates` |
| `sources` | sources of the entry |

Structured outcomes: the text is the mapping's `text` (or `statement`, `summary`, `description`,
…); without one, it is composed from value, unit, scope and baseline. `estimate` is true when
the mapping says `estimate: true` or the text says approximately, about, roughly, `~` or
estimate. An outcome mapping without a usable `value` is stored as plain text and reported.

Not mapped, and reported: a fact field holding a mapping other than an outcome, `evidence_ids`
on entries that are not skills or languages, extra fields on skills (they have no `extra`),
sources on skills, values nested more than two levels, unknown source or preference fields.

Two extensions exist so that the exporter can write what plain fields cannot: `typed_links:
[{type, to}]` for link types other than `related` and `demonstrates`, and `facts: [{kind, text,
personal, visibility, metric}]`. An entry may also carry `category:` to override the file name
and `extra:` to hold fields whose names the importer reads itself.

## `memory export`

Writes a read-only mirror to `<data folder>/export/` (or `--out`): one YAML file per category in
the shape the importer reads, plus `memory.md`, the full snapshot. Every file starts with a
comment saying it is generated and must not be edited. Edits are overwritten and are not
imported back. Earlier generated files that are no longer part of the export are removed; other
files in the folder are left alone.

The mirror contains private entries. Keep it inside the git-ignored data folder.

Round trip: importing an export into an empty database gives the same snapshot. Known limits:
links and sources that belong to a fact (not to an entry) are not mirrored (the export prints a
warning; `memory.md` still has them), and fact and source numbers are renumbered when facts were
deleted, because IDs are not reused.

## `memory snapshot` and `memory history`

`snapshot` prints the whole memory as Markdown (private items included; `--public` leaves them
out). `history` prints one line per change (number, time, actor, operation, target, note). It
never prints record contents, because history keeps private content.

## How memory is listed

`core/memory` has no "list all" method, so the CLI finds record IDs from `history()` (every
record was written by a commit) and reads each with `get()`. This is in `src/store.js`; switch
to a list method there if the API gains one.

## Development

```text
npm test -w @cv-studio/cli
```

Tests use the invented inventory in `test/fixtures/inventory/` and temporary folders, with
`CV_STUDIO_DATA` set per test. They never read `agent/inventory/` or `data/`.
