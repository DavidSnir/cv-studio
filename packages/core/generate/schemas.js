// Step schemas of the generation pipeline (docs/improvement-plan.md §3.2, steps 2-4).
// Strict objects with bounded strings and arrays; phase 3 extends them.
import { z } from 'zod';

const ID = z.string().min(1).max(80);
const KEBAB = z.string().min(1).max(80).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'kebab-case id');
const short = z.string().min(1).max(200);
const text = z.string().min(1).max(600);

export const REQUIREMENT_PRIORITIES = ['must', 'preferred', 'unspecified'];
export const REQUIREMENT_KINDS = ['skill', 'tool', 'experience', 'education', 'domain', 'other'];
export const EVIDENCE_MATCHES = ['supported', 'partial', 'not_evidenced'];

function uniqueBy(items, key, ctx, pathPrefix) {
  const seen = new Set();
  items.forEach((item, i) => {
    if (seen.has(item[key])) ctx.addIssue({ code: 'custom', path: [...pathPrefix, i, key], message: `duplicate ${key} ${item[key]}` });
    seen.add(item[key]);
  });
}

export const requirementsSchema = z.strictObject({
  company: short,
  role: short,
  requirements: z.array(z.strictObject({
    id: KEBAB,
    text,
    priority: z.enum(REQUIREMENT_PRIORITIES),
    interpretation: z.boolean(),
    kind: z.enum(REQUIREMENT_KINDS),
  })).min(1).max(40),
}).superRefine((value, ctx) => uniqueBy(value.requirements, 'id', ctx, ['requirements']));

export const evidenceSchema = z.strictObject({
  items: z.array(z.strictObject({
    requirement_id: ID,
    match: z.enum(EVIDENCE_MATCHES),
    fact_ids: z.array(ID).max(12),
    rationale: text,
    next_step: short.optional(),
  })).min(1).max(40),
  open_questions: z.array(short).max(15).optional(),
}).superRefine((value, ctx) => {
  uniqueBy(value.items, 'requirement_id', ctx, ['items']);
  value.items.forEach((item, i) => {
    if (item.match === 'not_evidenced' && item.fact_ids.length > 0) {
      ctx.addIssue({ code: 'custom', path: ['items', i, 'fact_ids'], message: 'not_evidenced must have no fact_ids' });
    }
    if (item.match !== 'not_evidenced' && item.fact_ids.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['items', i, 'fact_ids'], message: `${item.match} needs at least one fact id` });
    }
  });
});

export const bulletSchema = z.strictObject({
  text,
  fact_ids: z.array(ID).min(1).max(8),
});

// TODO(phase 3): add "one detailed placement per project" across items.
export const draftSchema = z.strictObject({
  sections: z.array(z.strictObject({
    title: short,
    items: z.array(z.strictObject({
      heading: short.optional(),
      subheading: short.optional(),
      dates: z.string().min(1).max(60).optional(),
      entry_id: ID.optional(),
      bullets: z.array(bulletSchema).min(1).max(8),
    })).max(12),
  })).min(1).max(8),
  skills: z.array(z.strictObject({
    name: z.string().min(1).max(80),
    evidence_ids: z.array(ID).min(1).max(8),
  })).max(30),
});

export const stepSchemas = { requirements: requirementsSchema, evidence: evidenceSchema, draft: draftSchema };
