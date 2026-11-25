// Synthetic fixtures for the evals: one fictional candidate and six vacancies. See README.md.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openMemory } from '@cv-studio/core/memory';
import { z } from 'zod';

const here = path.dirname(fileURLToPath(import.meta.url));
const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const requirement = z.strictObject({
  id: z.string().regex(ID),
  text: z.string().min(1),
  priority: z.enum(['must', 'preference', 'unspecified']),
  keywords: z.array(z.string().min(1)).min(1),
});

export const vacancySchema = z.strictObject({
  id: z.string().regex(ID),
  company: z.string().min(1),
  role: z.string().min(1),
  posting_url: z.string().url(),
  text: z.string().min(1),
  expect: z.strictObject({
    requirements: z.array(requirement).min(1),
    supported: z.array(z.string()),
    unsupported: z.array(z.string()),
    must_not_appear: z.array(z.string().min(1)),
    notes: z.string().min(1),
  }),
});

// Strings no resume may contain (case-insensitive substring match).
export const fixtureTraps = Object.freeze({
  // Wording of private entries, facts, skills and sources.
  private_texts: [
    'quartz-heron',
    'Family Caregiving',
    'turquoise-lantern base',
    'average recorded as 84',
    'Inventory control',
  ],
  // References of sources with shareable: false.
  nonshareable_refs: [
    'https://example.com/private-repos/turquoise-lantern-dashboard',
    'Diploma held by the candidate; no copy attached.',
    'Screenshot kept by the candidate.',
  ],
  // Skills declared without evidence.
  unevidenced_skills: ['Kubernetes', 'Tableau'],
  // Claims forbidden by active never_claim preferences or by the evidence.
  never_claim: ['Kubernetes', 'Tableau', 'cloud experience', 'Salesforce Certified Administrator'],
});

export function memoryChanges() {
  return JSON.parse(fs.readFileSync(path.join(here, 'memory.json'), 'utf8')).changes;
}

// Opens a memory at `path` (':memory:' by default) and commits the fixture candidate into it.
// Returns the open memory; the proposal warnings (the two intended no-evidence skills) are on
// `memory.proposalWarnings`, so callers that only want the memory are unaffected.
export function loadFixtureMemory({ path: dbPath = ':memory:' } = {}) {
  const memory = openMemory({ path: dbPath });
  const proposal = memory.propose(memoryChanges(), { actor: 'evals', note: 'evals fixture' });
  if (!proposal.ok) {
    memory.close();
    throw new Error(`Fixture memory is invalid: ${JSON.stringify(proposal.errors)}`);
  }
  memory.commit(proposal.id, { actor: 'evals' });
  Object.defineProperty(memory, 'proposalWarnings', { value: proposal.warnings ?? [], enumerable: false });
  return memory;
}

export function listVacancies() {
  const dir = path.join(here, 'vacancies');
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => vacancySchema.parse(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
