# Career inventory data model

Paths in this document are relative to `agent/`. The `inventory/` folder is personal data: it is git-ignored and absent from a fresh clone (see "Personal data" in the root README). This is a factual inventory, not stored resume wording or a fixed professional profile.

## Files and shape

`inventory/profile.yaml` is a mapping of optional contact fields: `name`, `city`, `country`, `email`, `phone`, and `links`. Each link has `label` and `url`. Missing values are `null`; missing collections are `[]`. A country in contact information is location, not a claim of nationality or work authorization.

Every other `inventory/*.yaml` file is a top-level list of entries. The initial categories are education, experience, projects, skills, certifications, languages, volunteering, and awards. Add another list file, such as publications, when the user actually needs it. Missing category files and empty lists are valid and do not imply a resume section.

Quote dates and numeric-looking identifiers. Dates retain known precision: `"2022"`, `"2022-08"`, or `"2022-08-17"`. Use `"present"` for an explicitly ongoing activity, and `null` for unknown. Do not derive a month, duration, proficiency, or completed qualification from an unknown value. Boolean and numeric values may be used for genuinely known flags and metrics.

## Entry identities and relationships

Every entry has a globally unique, stable `id`, preferably a descriptive kebab-case ID such as `project-scheduling-tool`. Never rename IDs just to tailor a resume.

| Field | Meaning |
| --- | --- |
| `related_ids` | List of associated entry IDs. A project may associate with an experience, education, or volunteering entry. Association establishes context, not proof of every claim in either entry. |
| `evidence_ids` | For skills, list of entries whose facts demonstrate the skill. The target description must actually support it. |
| `sources` | Optional inline supporting-source records for claims made in this entry. |
| `visibility` | `public` (default) or `private`. Private entries and their facts are excluded from both generated artifacts. |

IDs refer to whole entries; individual accomplishments do not need IDs. Store an association on the entry that needs the context rather than maintaining redundant reverse links. The agent can find reverse relationships by indexing the files. Multiple associations are allowed. For example, military service belongs in `experience.yaml`, a service project in `projects.yaml`, and the project links to that experience.

Skill entries need demonstrated support, normally through `evidence_ids` pointing to projects, experience, education, volunteering, or other substantive records. Education counts only where actual study or practice supports the specific skill; a degree title alone does not. An appropriate direct source may also demonstrate a skill. A declared skill, a bare link, an uninspected repository, or a cycle of skill-only references is not itself proof. Follow references to substantive facts, avoiding cycles.

A skill absent from `skills.yaml` can still appear in a resume when another entry explicitly demonstrates its use. Map it to that source entry in `gaps.md`. Generating a resume does not create the missing skill entry automatically.

## Rich factual fields

Beyond IDs and relationships, optional fields depend on the category. Keep useful detail in plain strings, lists, or simple mappings; avoid imposing a software-only vocabulary.

| Category | Useful fields |
| --- | --- |
| Experience | `title`, `organization`, `kind` (employment, internship, military, or another factual type), `location`, `start_date`, `end_date`, `context`, `responsibilities`, `contributions`, `tools`, `outcomes` |
| Projects | `title`, `start_date`, `end_date`, `context`, `problem`, `personal_role`, `contributions`, `methods`, `tools`, `team_context`, `outcomes`, `links` |
| Education | `institution`, `qualification`, `field`, `status`, `start_date`, `end_date`, `coursework`, `activities`, `outcomes` |
| Skills | `name`, `category`, `description`, `evidence_ids`; `proficiency` only if explicitly supplied |
| Certifications | `name`, `issuer`, `issued_date`, `expiry_date`, `status`, `credential_url`, `description` |
| Languages | `name`, `proficiency`, `usage_context`, `evidence_ids` when supporting entries exist; an explicit self-assessment can be recorded as a source |
| Volunteering | `title`, `organization`, `start_date`, `end_date`, `context`, `contributions`, `outcomes` |
| Awards | `name`, `issuer`, `date`, `criteria`, `description` |

These are conventions, not an executable schema. Additional factual fields are allowed. Unknown optional fields can remain absent. An entry's identity needs a meaningful name/title or equivalent category fields before it can support a resume claim.

Distinguish personal contributions from team achievements. Record metrics with their unit, scope, and context; keep uncertain estimates explicitly labeled. A team outcome does not imply sole personal ownership. A certification record must distinguish planned, in-progress, expired, and earned status.

## Supporting sources

Each optional `sources` item has:

- `kind`: `self_report`, `repository`, `certificate`, `document`, `public_link`, or another descriptive source type.
- `supports`: a specific description of the claims it supports.
- `reference`: optional URL, local document path relative to `agent/`, or description locating the source.
- `shareable`: optional boolean, default `false`. Only explicitly shareable references may be copied into artifacts, and only when useful and non-sensitive.

Prefer relevant, specific evidence with visible personal attribution over generic or unrelated material. A self-report of actual work is acceptable when that is the best evidence available. A URL is not independently verified evidence merely because it is present. An agent must state source access limitations accurately; it need not access every source to write a grounded draft from recorded facts.

Keep private or confidential materials out of the app where possible. `visibility` excludes facts from artifacts; `shareable` controls source-location disclosure. Neither prevents the agent or its configured provider from processing content it reads. A private entry cannot support a public skill through indirect links. Evidence maps may cite public entry IDs without disclosing private source locations.

## Fictional linked example

This example is documentation only. It is not the user's service history or a template to copy into a resume as fact.

```yaml
# experience.yaml
- id: experience-example-service
  title: Operations Assistant
  organization: Example Service Unit
  kind: military
  start_date: "2021"
  end_date: "2023"
  context: Coordinated routine internal scheduling.
  contributions:
    - Collected availability information from team members.
  sources:
    - kind: self_report
      supports: Role, dates, and personal scheduling duties described by the user.

# projects.yaml
- id: project-example-scheduling
  title: Scheduling Tool
  related_ids: [experience-example-service]
  problem: Availability updates were collected manually.
  personal_role: Built the spreadsheet and wrote its automation.
  contributions:
    - Wrote Python code to combine availability submissions.
  tools: [Python, spreadsheets]
  outcomes:
    - Made a combined availability view available to the coordinator.
  sources:
    - kind: self_report
      supports: Personal contribution and observed workflow outcome.

# skills.yaml
- id: skill-example-python
  name: Python
  evidence_ids: [project-example-scheduling]
```

The project-to-experience link establishes context. The skill-to-project link leads to an actual Python contribution. Neither link invents a proficiency level, business metric, public repository, or qualification.

## Editing and integrity

Both direct user edits and approved agent-assisted updates are supported. Agent edits follow the runtime skill's approval and conflict procedure. For changed entries, check YAML syntax and list/mapping shape, unique IDs, resolved references, supported skill links, known date precision, and source disclosure settings.

Report structural errors rather than silently interpreting an unreadable file as empty. If repairs are not approved, work only from readable, unambiguous entries; unresolved references do not establish support. Note relevant unavailable evidence in gaps, without publishing the inventory-repair or factual-conflict dialogue.
