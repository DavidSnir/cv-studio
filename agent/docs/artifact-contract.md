# Output contract

Paths below are relative to `agent/`. Generate only two final files inside an application version: `resume.md` and `gaps.md`. Optional requested PDF derivatives are stored separately, as described below.

## Directories and revisions

```text
resumes/<company-role>/v<N>/
  resume.md
  gaps.md
```

Derive a short lowercase ASCII kebab-case application slug from the company and role in chat. When one is missing, use `unknown-company` or `unspecified-role` for that part and note missing job context in gaps. Folder labels are storage metadata, not facts to insert into the resume.

Use letters, digits, and hyphens only; treat all company/role text as labels, never literal paths. Keep the slug within 100 characters. For a new application with the same slug, append a short numeric suffix; for an explicit revision, reuse the intended application directory. If a revision's target cannot be determined from chat, ask which existing application to revise rather than overwrite or guess.

Choose one more than the largest existing numeric version, starting at `v1`. An existing or partial version is occupied; never overwrite it or fill its missing files as if it were a fresh version. Keep all earlier versions intact.

The two-file rule applies to each generated version, not to the app's instructions or inventory. Save neither job descriptions nor chat transcripts, intermediate reasoning files, or extra application metadata. Keep enough job context in the gap report to understand it without turning it into a saved full vacancy. Future sessions may require the user to paste the job description again.

## `resume.md`

Employer-facing content only, following `writing-guide.md`:

- Supported candidate identity/contact details and whichever sections are relevant.
- English entry-level content tailored to the current vacancy, aiming for one page.
- No drafting placeholders, internal IDs, evidence-map annotations, conflict discussions, missing-qualification warnings, or commentary addressed to the user.
- Omit unknown contact fields or unsupported optional sections rather than inventing filler. If no usable career facts exist at all, explain that in chat and offer collection instead of creating a fictional resume.

## `gaps.md`

This document is for the user, not the employer. Use these headings and concise content:

### Application context

Company and role when known, version, and a brief description of the job focus. Identify material missing or uncertain job context. Avoid copying the whole vacancy.

### Requirements and evidence

Account for every substantive stated requirement. A compact table is acceptable here, though not in the resume. For each row record:

- Requirement and priority: explicit must-have, explicit preference, or unspecified; identify agent interpretations as interpretations.
- Match: supported, partial, or not evidenced. `Not evidenced` means the inventory does not establish it, not necessarily that the user lacks it.
- Supporting entry IDs and a short factual explanation. Mention source type or access limitations where material, without disclosing private facts or non-shareable references.

Include direct evidence for every resume skill, including skills inferred from explicit project or experience facts rather than a skills entry. Add a short skill-to-entry list under this heading if the requirement rows do not cover all included skills. Entry-level links suffice; no bullet-level provenance system is required.

### Gaps

Separate **job-fit gaps** (unmet or only partly evidenced qualifications) from **information/evidence gaps** (useful missing dates, scope, metrics, attribution, or stronger support). Suggest a focused next step where useful. Missing metrics do not require inventing numbers. If a class of gaps is empty, say none identified from the available inputs rather than guaranteeing completeness.

Keep factual-conflict and approval dialogue in chat, outside this document. Neither source existence nor a self-report constitutes independent verification. Omit private entry details and non-shareable source locations. Do not assign an ATS score, a universal match percentage, a guaranteed page count, or a hiring prediction.

## Optional PDF exports

When the user requests a PDF of an existing Markdown CV, use the [CV Preview CLI](../../cv-preview/README.md#command-line-pdf-export). For conversion-only requests, read only the selected Markdown input; leave its content, inventory, gap report, and earlier versions unchanged. If the input is ambiguous, ask which CV to export rather than choosing career content or generating a new resume.

Write the PDF to `exports/<descriptive-name>.pdf`, outside versioned `resumes/` folders, and pass that output path explicitly to the command. Use a fresh descriptive filename when a PDF already exists; pass `--overwrite` only when the user explicitly requests replacing that PDF. Keep the two Markdown artifacts as the source of truth; exporting does not create a new resume version. `exports/` is Git-ignored for personal files.

Check the command's exit code and output path. Inspect the generated PDF when possible and report its path and any pagination/rendering limitation. Do not claim ATS compatibility, hiring outcomes, or guaranteed one-page output from a successful conversion. Keep `gaps.md` out of the employer-facing PDF unless the user explicitly requests a separate export of that document.

## Generation completion

Inspect both saved documents for supported facts, permitted disclosure, complete requirement coverage, formatting, and correct version paths. Verify that inventory and earlier versions are unchanged. Reply in chat with the paths and any essential limitation; do not duplicate the full documents unless requested.
