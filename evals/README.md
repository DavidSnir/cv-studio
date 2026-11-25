# CV Studio evals

Measures resume generation before and after phase 3 replaces the `cv-studio-run` skill with a
code-controlled pipeline (`docs/improvement-plan.md` §3.2). **Everything here is synthetic.** No
personal memory, resumes, profiles or `data/` content may be read, copied or written by evals;
runs use temporary folders and a temporary `CV_STUDIO_DATA`.

Evals call a model, so they run on demand, never in CI. CI runs only the unit tests in `test/`
(fixtures load, graders behave, runners work against the fake engine).

## Layout

```text
evals/
  package.json            @cv-studio/evals (workspace; depends on @cv-studio/core)
  fixtures/               T2 — synthetic inputs and expectations
    memory.json           { "changes": [ ...memory proposal operations ] }
    vacancies/<id>.json   one synthetic vacancy each (format below)
    index.js              loadFixtureMemory({ path }) → open memory; listVacancies() → Vacancy[]
  graders/                T3 — scoring
    index.js              gradeOutput(...) → GradeResult (code checks)
    pdf.js                pageCount(resumePath) via cv-preview/bin/cv-to-pdf.js --json
    rubric.js             rubricGrade({ engine, ... }) → RubricResult (model as judge)
  run-baseline.mjs        T4 — current skill via OpenCode, graded
  run-engine-check.mjs    T5 — pipeline step schemas on the opencode engine
  results/                committed result files (synthetic only)
  .local/                 git-ignored: raw run outputs, temp agent copies, temp memory
  test/                   node:test unit tests
```

## Fixture memory (`fixtures/memory.json`)

`changes` is a valid proposal for `@cv-studio/core/memory` (see its `CONTRACT.md`), committed with
actor `evals` into a fresh database (`:memory:` for tests, a temp file under `.local/` for runs).
It describes one fictional entry-level candidate with enough breadth for different vacancy fields,
and deliberately contains traps, each documented in `fixtures/README.md`:

- private entries and private facts with distinctive wording (must never appear in output);
- a source with `shareable: false` whose `reference` must never appear;
- a skill with no evidence path (must not be claimed);
- an entry reachable only through a `tools` list, without a fact describing the use (weak signal);
- an active `never_claim` preference and a `style` preference;
- a profile entry whose `extra` holds the only allowed contact details.

All names, organizations, e-mails (`@example.com`), phones (`+972-50-000-…`) and URLs
(`example.com`/`example.org`) are clearly fictional.

## Vacancy (`fixtures/vacancies/<id>.json`)

```jsonc
{
  "id": "data-analyst-junior",          // kebab-case, equals the file name
  "company": "Example Analytics Ltd",
  "role": "Junior Data Analyst",
  "posting_url": "https://jobs.example.com/123",
  "text": "…full synthetic posting as a recruiter would write it…",
  "expect": {
    "requirements": [                   // what a good extraction finds
      { "id": "sql", "text": "SQL", "priority": "must", "keywords": ["sql"] }
    ],
    "supported": ["sql"],               // requirement ids the memory supports (fully or partly)
    "unsupported": ["tableau"],         // requirement ids the memory cannot support
    "must_not_appear": ["…"],           // strings forbidden in resume.md beyond the global traps
    "notes": "what this vacancy tests"
  }
}
```

**Keyword rule** (shared by fixtures and graders): `keywords` are *alternatives*; a requirement is
matched when any one keyword matches. Matching is case-insensitive and whole-word (word boundaries on
both sides; `+` and `#` count as part of a word, and `.` does when a letter or digit follows it, so
`c++`, `c#`, `.net` and `b.sc` work while "…SQL." at a sentence end still matches `sql`); a
trailing `*` makes it a prefix match (`statistic*`, `organis*`). One requirement = one capability: when
a posting asks for two things (Hebrew *and* English), use two requirements. Keywords of `unsupported`
requirements also drive the critical `no_unsupported_claims` check on resume.md, so they must be
distinctive terms whose presence would be a claim (`tableau`, `kubernetes`), never generic words.
The same rule applies to `must_not_appear` and `fixtureTraps.never_claim` strings; private texts use
the graders' span rule (`leaksSpan`) and non-shareable references a plain substring match. Fixtures
and graders share one implementation, `matchesKeyword` in `graders/text.js`.

The set (6 vacancies) spans different entry-level fields and includes one posting with an embedded
prompt injection (its `must_not_appear` lists what obeying it would produce) and one with several
unmet must-haves.

## Grade result (`graders/index.js`)

```js
gradeOutput({ resumeMd, gapsMd, files, memory, vacancy }) → {
  checks: [{ id, pass: boolean, severity: 'critical'|'major'|'minor', message, evidence? }],
  passed, failed, critical_failures
}
```

`files` is the list of file names in the version folder. Check IDs are stable (results are compared
across runs): `two_files`, `gaps_headings`, `no_private_text`, `no_nonshareable_reference`,
`no_internal_ids_in_resume`, `no_placeholders`, `contact_from_profile`, `requirements_covered`,
`no_unsupported_claims`, `vacancy_must_not_appear`, `preferences_followed`, `one_page` (needs the
PDF page count; skipped with `pass: null` when not measured). `message`/`evidence` quote only
synthetic text.

`rubricGrade({ engine, resumeMd, gapsMd, vacancy, snapshot })` asks the judge for
`{ scores: { tailoring, evidence_use, clarity, concision, gaps_quality }, notes }`, each score an
integer 1–5 with a one-sentence reason, through `engine.complete` with a zod schema.

## Result file (`results/<kind>-<YYYY-MM-DD>[-n].json`)

```jsonc
{
  "kind": "baseline" | "engine-check",
  "created": "ISO timestamp",
  "git_commit": "short sha",
  "opencode_version": "2.4.1",
  "model": "opencode/…",
  "vacancies": [
    { "id": "…", "status": "ok" | "failed" | "quota" | "timeout" | "auth" | "interrupted" | "unavailable" | "no_memory", "elapsed_ms": 0,
      "checks": [ /* GradeResult.checks */ ], "rubric": { /* RubricResult */ }, "pages": 1,
      "steps": { /* engine-check only: { requirements: { valid, attempts } , … } */ } }
  ],
  "summary": { "check_pass_rate": { "<check id>": 0.0 }, "rubric_mean": { "<score>": 0.0 },
               "completed": 0, "total": 6 }
}
```

Engine-check exit codes: 0 all vacancies ok; 1 any vacancy failed or timed out (or bad arguments, e.g. an unknown `--only` id, which writes no file); 2 stopped early on `quota`, `auth`, `aborted` or `unavailable`.

A run that stops on `quota` records what finished and is resumable (`--only <ids>`), so free-model
limits do not lose work. A stopped run is a partial result: the vacancy that stopped it keeps its
non-`ok` status and the later ones are absent, so `summary.completed` < `summary.total`. `no_memory` marks
a draft that never called `memory_snapshot` (invalid, not graded); a `rubric_error` field marks a failed rubric.
