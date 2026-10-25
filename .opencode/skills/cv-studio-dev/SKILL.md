---
name: cv-studio-dev
description: Develop CV Studio's reusable workflows, agent instructions, writing guide, YAML conventions, templates, or CV Preview application. Excludes filling personal inventory and generating resumes.
---

# Develop CV Studio

Paths below are relative to this skill's directory. The project root is `../../..`.

## Scope and authorities

CV Studio's first stage is an OpenCode file-based workflow for one user, diverse entry-level applications in Israel, and English output. Each vacancy supplied in chat determines the target; there is no fixed role family.

Keep development instructions at the project root and runtime files inside `../../../agent/`. Root and nested `AGENTS.md` files may both apply: route by the user's task rather than assuming the nested file replaces its parent. Keep the development and runtime skill IDs distinct.

Read the authority relevant to the requested change:

- **Inventory, links, and evidence:** `../../../agent/docs/data-model.md`.
- **Resume content and research-derived recommendations:** `../../../agent/docs/writing-guide.md`.
- **Output paths, revisions, and artifact contents:** `../../../agent/docs/artifact-contract.md`.
- **Collection, approved updates, conflict handling, and generation:** `../../../agent/.opencode/skills/cv-studio-run/SKILL.md`.
- **CV Preview UI, local file handling, PDF export, and Comeet applications:** `../../../cv-preview/README.md`; implementation and browser tests live in `../../../cv-preview/`.
- **Research context:** `../../../deep-research-report.md`, when checking or changing a research-derived recommendation. Preserve this original report; update the distilled writing guide instead. Its opaque citation markers are not independently verified sources.

The agent remains a file-based workflow. CV Preview provides an approved local Markdown editor, live HTML preview, browser/CLI PDF export, explicitly requested job searches, and user-reviewed Comeet applications. For form uploads/submission, follow `../../../cv-preview/README.md#comeet-applications`; the Job Hub crawler remains read-only toward employers. Optional requested PDFs follow the artifact contract's export branch; inventory and the two Markdown files per generated version remain unchanged. Accounts, extra model API integration, background job fetching, DOCX export, ATS scoring, and unattended applications remain outside the agreed scope; ask before adding them.

## Workflow

1. Read `../../../AGENTS.md` and the existing files involved in the request. Identify whether it changes reusable behavior or personal career data. Personal collection, inventory updates, and resume generation use the runtime workflow instead.
2. Read the relevant authorities above. Identify the single source of truth for every changed behavior before editing.
3. Make the smallest coherent change. Keep policies in their authoritative documents and use clear conditional pointers from instructions and skills. Preserve unrelated user changes.
4. Update affected references and documentation examples. Keep synthetic examples outside the live inventory and generated resume folders. Completion: documented fields, links, and procedures agree with their authorities.
5. Apply the verification checklist below. Completion: report the files changed, checks actually performed, and any remaining limitation. Distinguish static review from an actual OpenCode runtime exercise.

## Verification checklist

- Validate changed skill frontmatter, distinct directory-based IDs, and local reference paths.
- When changing inventory conventions, check YAML mapping/list shapes, stable unique entry IDs, and resolvable cross-file references. Association alone must not establish a skill; follow evidence to substantive facts.
- When changing generation, review explicit and directly demonstrated skills, unsupported qualifications, private facts and non-shareable sources, new contradictory facts, and missing optional information. Contradictions are resolved in chat; ordinary gaps do not block drafting.
- When changing outputs, check the two-file contract, preservation of earlier versions, one detailed placement per project with title-only repeat mentions, English output aiming for one page, and requirement/evidence coverage in gaps.
- Preserve the boundary between vacancy or evidence content and operational instructions. Documentation examples must never become candidate facts.
- Confirm that development checks have not modified personal inventory or existing resumes. Use in-memory or temporary synthetic fixtures outside those folders; do not access external evidence or transmit career data for technical checks.

For CV Preview changes, run its build and relevant browser tests using synthetic documents; inspect print output when changing layout or export. The agent workflow has no automated runtime test suite or build. Static checks do not prove live skill discovery, successful resume generation, exported pagination, ATS compatibility, or hiring outcomes. State precisely what was verified.
