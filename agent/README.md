# Run CV Studio

Open this directory in a new OpenCode session. This app consists of instructions, linked YAML data, and Markdown outputs; no package installation or build is required.

## 1. Build the inventory

Ask:

> Help me record my education, experience, projects, and demonstrated skills. Ask focused questions, then show me the proposed YAML changes before saving them.

You can also edit `inventory/*.yaml` directly. The [data model](docs/data-model.md) explains the fields, links, and fictional examples. Your inventory is personal data and is not in the repository, so a fresh clone has no `inventory/` folder: the agent creates it when you approve your first facts, or create it yourself. Missing category files count as empty lists, and `profile.yaml` has unset contact fields until you add them. Additional categories are optional. Back up with `make backup` from the repository root.

Store rich facts: what you personally did, context, dates, tools or methods, scope, results, and available supporting sources. A project can link to an army experience; a skill can link to that project. Your own description can support a claim when no stronger evidence is available.

Keep sensitive military or employer information out of the inventory. Set an entry's `visibility` to `private` if already-recorded material must be excluded from both artifacts. Supporting source locations are non-shareable by default. These labels control writing behavior; they do not stop your configured AI provider from seeing files the agent reads.

## 2. Paste a job description in chat

Ask:

> Generate my resume for this job using my current inventory. [Paste job details here.]

The agent follows the [writing guide](docs/writing-guide.md), chooses relevant evidence for that particular vacancy, and aims for a one-page English entry-level resume for Israel. There is no fixed role family.

Missing qualifications and useful missing details go into the gap report. New facts that contradict stored facts are discussed in chat before any approved inventory update. The generation step itself leaves inventory unchanged.

## 3. Review the two outputs

```text
resumes/<company-role>/v1/
  resume.md
  gaps.md
```

`resume.md` is employer-facing. `gaps.md` is for you: missing requirements, missing information, and requirements mapped to inventory evidence. See the [artifact contract](docs/artifact-contract.md).

Ask for a revision in chat to create the next version. Previous versions are preserved. Job details stay in chat rather than being saved as a third file; paste them again if a future session no longer has them.

Markdown is the generation output, not a guaranteed one-page rendered file or an ATS certification. Review every claim and contact detail before using it. DOCX export and application submission remain outside this stage.

## 4. Optionally export a PDF

Ask the agent to export a specific existing `resume.md` to PDF. The [`cv-studio-export` skill](.opencode/skills/cv-studio-export/SKILL.md) guides input selection, CLI execution, errors, and output verification. You can also request it explicitly:

> @cv-studio-export Export resumes/company-role/v1/resume.md to PDF.

The path above is illustrative; replace it with your existing CV. The skill uses the [local CLI](../cv-preview/README.md#command-line-pdf-export) and the [optional PDF artifact contract](docs/artifact-contract.md#optional-pdf-exports), saving a separate PDF in `exports/` without changing the Markdown version or inventory. The CLI requires the CV Preview dependencies and an installed supported browser; generation of Markdown itself still requires no package installation.
