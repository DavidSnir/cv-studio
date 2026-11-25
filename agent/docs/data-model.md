# Career memory data model

Career memory is the user's factual record, not stored resume wording or a fixed professional profile. It lives in `memory.sqlite3` in the private data folder (`data/` at the repository root, or the folder named by `CV_STUDIO_DATA`). That folder is personal data: it is git-ignored, absent from a fresh clone, and included in `make backup`.

Memory is reached only through `@cv-studio/core/memory`: the `cv_memory` MCP tools in OpenCode, the CV Preview editor, and the `cvs` CLI. Nothing edits the database file directly. Exact record shapes, operations, and error codes are in `../../packages/core/memory/CONTRACT.md`; this document gives the meaning and the rules for using them. The YAML files under `inventory/` (relative to `agent/`) are a read-only archive of the data imported on 2026-11-25. They are not updated and are not a source of facts.

## Records

| Record | Meaning |
| --- | --- |
| Entry | One education, experience, project, certification, language, volunteering, award, or other item. It has a stable kebab-case `id`, a `category`, a `title`, optional `organization`, `start_date`, `end_date`, `visibility`, `last_confirmed`, and `extra` for category fields with no column. |
| Fact | One statement about an entry, with its own ID (`<entry_id>.f<N>`) and a `kind`: contribution, outcome, responsibility, problem, context, role, method, coursework, activity, description, or other. `personal` says whether it is the user's own work (`true`) or a team result (`false`); `null` means not yet marked. An optional `metric` holds a value with unit, scope, baseline, and an explicit `estimate` flag. |
| Link | A typed relation between entries, facts, and skills: `done_during`, `part_of`, `demonstrates`, `follow_up_of`, or `related`. |
| Source | Support for an entry or a fact: `kind`, `supports`, optional `reference`, and `shareable`. |
| Skill | A named capability. `explicit` marks a skill the user stated; most evidence is derived from links and entry tools. `proficiency` only if the user supplied it. |
| Preference | A rule that applies to every run: `style`, `never_claim`, `ordering`, or `wording`. |

The single `profile` entry holds contact fields (`name`, `city`, `country`, `email`, `phone`, `links`) in `extra`. A country in contact information is location, not a claim of nationality or work authorization. Missing values stay absent or `null`; never fill them in.

Category fields that have no column go in `extra`, for example experience `kind` and `location`, project `tools` and `links`, education `qualification`, `field` and `status`, certification `status`, `credential_url` and `expiry_date`, language `proficiency` and `usage_context`, award `criteria`. Issuers and institutions go in `organization`; issue and award dates in `start_date`. Additional factual fields are allowed. An entry's identity needs a meaningful title before it can support a resume claim. A category with no entries does not imply a resume section; add a new category only when the user actually needs it.

## Dates and IDs

Dates keep their known precision: `"2022"`, `"2022-08"`, or `"2022-08-17"`. `end_date` may be `"present"` for an explicitly ongoing activity; unknown dates stay `null`. Never derive a month, duration, proficiency, or completed qualification from an unknown value.

IDs are stable. Never rename an ID to tailor a resume. Fact and source numbers are never reused after a delete, so a cited fact ID always means the same fact.

## Links and evidence

Links say how records relate. `done_during` and `part_of` give context, for example a project done during military service. `demonstrates` runs from a skill (or a language entry) to the facts or entries that show it in use. `related` is the untyped association carried over from the YAML `related_ids`; it establishes context, not proof of every claim in either record. Links point from the record that needs the context to the context: a project is `done_during` an experience, a fact is `part_of` an entry, a follow-up project is `follow_up_of` the earlier one, and a skill `demonstrates` toward its evidence.

A skill needs demonstrated support: its `demonstrates` links, possibly through other skills, must reach a substantive fact or entry, or an entry's `tools` may name it. A `tools` path is a weaker signal: before a resume claims the skill, the entry's facts must actually describe its use. Education counts only where actual study or practice supports the specific skill; a degree title alone does not. A declared skill, a bare link, an uninspected repository, or a cycle of skill-only references is not proof. `memory_evidence` follows these paths and reports whether a skill is supported. A skill with no record can still appear in a resume when a fact explicitly demonstrates it; map it to that fact in `gaps.md`. Generating a resume never creates the missing skill.

Distinguish personal contributions from team achievements. Record metrics with their unit, scope, and context. Set `estimate: true` whenever a value is approximate, and keep uncertain values labeled as such; never present an estimate as a measurement. A team outcome does not imply sole personal ownership. A certification must state its status: `planned`, `in_progress`, `earned`, or `expired`.

## Sources and privacy

Each source has:

- `kind`: `self_report`, `repository`, `certificate`, `document`, `public_link`, or another descriptive type.
- `supports`: a specific description of the claims it supports.
- `reference`: optional URL, local document path relative to `agent/`, or description locating the source.
- `shareable`: default `false`. Only explicitly shareable references may be copied into artifacts, and only when useful and non-sensitive.

Prefer relevant, specific evidence with visible personal attribution over generic or unrelated material. A self-report of actual work is acceptable when that is the best evidence available. A URL is not independently verified evidence merely because it is present. State source access limitations accurately; a grounded draft can rely on recorded facts without accessing every source.

`visibility: private` on an entry makes it and all its facts and sources private; a fact or skill can also be private on its own. Private items appear in the snapshot marked `[private]` for reasoning, and never in generated artifacts. Gap reports may cite public entry and fact IDs, never private source locations. A private item cannot support a public skill. `shareable` controls source-location disclosure. Neither setting prevents the agent or its model provider from processing content it reads. Change history keeps every past version of a record, including private ones; deleting a record does not erase it from history.

## Changing memory

Every change is a proposal first. `memory_propose` (or the CV Preview editor's Save) validates the operations and returns a diff without changing memory. The change is saved only when the user approves that exact diff: the Approve button in CV Preview, or `memory_commit` in OpenCode followed by the user's **Allow once** at OpenCode's permission prompt. Every commit appends to the history (`memory_history`); undo is a new commit.

Validation rejects malformed records and unknown operations, duplicate IDs, facts, links or sources pointing at missing records, links to themselves, invalid dates, `present` as a start date, end before start, certifications without status, and `demonstrates` links from anything other than a skill or language entry. A commit fails without saving anything if memory changed after the proposal (stale) or the diff does not match; propose again. Warnings (shown in the diff, not blocking) flag skills without evidence, entries without facts, and entries whose `last_confirmed` is older than 12 months. Contradictions with stored facts are resolved with the user in chat before proposing. If memory reports integrity problems, say so rather than guessing; work only from unambiguous records, and note relevant unavailable evidence in gaps without publishing the repair or conflict dialogue.

## Fictional example

This example is documentation only. It is not the user's history or a template to copy into a resume as fact. It shows one proposal that records a service period, a project done during it, and the skill it demonstrates.

```json
[
  { "op": "upsert_entry", "entry": { "id": "experience-example-service", "category": "experience",
    "title": "Operations Assistant", "organization": "Example Service Unit",
    "start_date": "2021", "end_date": "2023", "extra": { "kind": "military" } } },
  { "op": "upsert_fact", "fact": { "entry_id": "experience-example-service", "kind": "contribution",
    "text": "Collected availability information from team members.", "personal": true } },
  { "op": "upsert_entry", "entry": { "id": "project-example-scheduling", "category": "project",
    "title": "Scheduling Tool", "extra": { "tools": ["Python", "spreadsheets"] } } },
  { "op": "upsert_fact", "fact": { "entry_id": "project-example-scheduling", "kind": "contribution",
    "text": "Wrote Python code to combine availability submissions.", "personal": true } },
  { "op": "add_link", "link": { "from_id": "project-example-scheduling",
    "to_id": "experience-example-service", "type": "done_during" } },
  { "op": "upsert_skill", "skill": { "id": "skill-example-python", "name": "Python", "explicit": false } },
  { "op": "add_link", "link": { "from_id": "skill-example-python",
    "to_id": "project-example-scheduling", "type": "demonstrates" } },
  { "op": "upsert_source", "source": { "entry_id": "project-example-scheduling", "kind": "self_report",
    "supports": "Personal contribution and observed workflow outcome." } }
]
```

The `done_during` link gives context. The skill's `demonstrates` link leads to an actual Python contribution. Neither invents a proficiency level, business metric, public repository, or qualification.
