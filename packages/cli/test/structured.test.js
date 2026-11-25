import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { openMemory } from '@cv-studio/core/memory';
import { renderMapping } from '../src/inventory.js';
import { cvs, dbIn, tempDir } from './_helpers.js';

// Synthetic, invented inventory with structured items that have no text or metric fields.
const EXPERIENCE = `- id: experience-example-unit
  title: Example Unit Service
  organization: Example Org
  start_date: "2020"
  end_date: "2023"
  role_progression:
    - role: Trainee
      timing: First year
    - role: Team lead
      timing: After one year
      responsibilities:
        - Led a team of 5.
        - Ran weekly drills.
      direct_command: false
  contributions:
    - Built a tracking sheet.
`;
const PROJECTS = `- id: project-example-tool
  title: Example Tool
  related_ids: [experience-example-unit]
  team_context:
    size: 3
    contribution_model: Shared work on every part.
  context: Built for a small club.
  outcomes:
    - process: Weekly report
      previous_time: About 2 hours
      improved_time: 10 minutes
      measurement: Self-reported.
    - Fewer mistakes.
`;

function writeInventory(t) {
  const dir = path.join(tempDir(t), 'inventory');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'experience.yaml'), EXPERIENCE);
  fs.writeFileSync(path.join(dir, 'projects.yaml'), PROJECTS);
  return dir;
}

test('renderMapping keeps every field, in order, as readable text', () => {
  assert.equal(
    renderMapping({
      role: 'Team lead',
      timing: 'After one year',
      responsibilities: ['Led a team of 5.', 'Ran weekly drills.'],
      direct_command: false,
      empty: null,
    }),
    'Role: Team lead. Timing: After one year. Responsibilities: Led a team of 5; Ran weekly drills. Direct command: no.',
  );
  assert.equal(renderMapping({ items: [{ a: 1, b: 'x' }] }), 'Items: (A: 1, B: x).');
  assert.equal(renderMapping({}), '');
});

test('structured role_progression, team_context and text-less outcomes import without loss', async (t) => {
  const dir = writeInventory(t);
  const data = tempDir(t);
  const dry = await cvs(data, 'memory', 'import', dir);
  assert.equal(dry.code, 0, dry.out + dry.err);
  assert.doesNotMatch(dry.out, /Not mapped/);

  const r = await cvs(data, 'memory', 'import', dir, '--commit');
  assert.equal(r.code, 0, r.out + r.err);
  const memory = openMemory({ path: dbIn(data), readOnly: true });
  const facts = memory.list().facts;
  memory.close();
  const texts = (entry, kind) =>
    facts.filter((f) => f.entry_id === entry && f.kind === kind).map((f) => f.text);

  assert.deepEqual(texts('experience-example-unit', 'role'), [
    'Role: Trainee. Timing: First year.',
    'Role: Team lead. Timing: After one year. Responsibilities: Led a team of 5; Ran weekly drills. Direct command: no.',
  ]);
  const team = facts.find(
    (f) => f.entry_id === 'project-example-tool' && f.text.startsWith('Size'),
  );
  assert.equal(team.kind, 'context');
  assert.equal(team.personal, false);
  assert.equal(team.text, 'Size: 3. Contribution model: Shared work on every part.');
  assert.deepEqual(texts('project-example-tool', 'outcome'), [
    'Process: Weekly report. Previous time: About 2 hours. Improved time: 10 minutes. Measurement: Self-reported.',
    'Fewer mistakes.',
  ]);
  // Never inferred from wording; listed as a candidate instead.
  assert.ok(facts.every((f) => !f.metric?.estimate));
  assert.match(r.out, /Candidates to mark as estimates/);
});
