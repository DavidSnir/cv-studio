# CV Studio: development workspace

Choose the workflow by the user's task, not just the directory being edited.

- **Develop:** When changing CV Studio's reusable instructions, skills, data conventions, templates, or future code, load `cv-studio-dev`. If it is not registered in this session, read `.opencode/skills/cv-studio-dev/SKILL.md` directly.
- **Run:** When collecting personal career facts, updating the inventory, or generating/revising a resume, read `agent/AGENTS.md` and use its runtime workflow. These tasks are not application development.
- **Export:** When converting an existing Markdown CV to PDF or troubleshooting a CLI export, read `agent/AGENTS.md` and use its export skill.
- Keep runtime files inside `agent/`. Root-level material is for development and the original research.
- Preserve `deep-research-report.md` as the original research input. Its opaque citations and unavailable download links are not independently verified sources.
- Personal inventory and generated resumes are user data. Development examples and checks belong outside the live inventory and output folders.
