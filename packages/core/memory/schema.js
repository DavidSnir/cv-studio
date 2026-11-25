import { z } from 'zod';

export const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const DATE_RE = /^\d{4}(-\d\d){0,2}$/;
export const FACT_ID_RE = /^([a-z0-9]+(?:-[a-z0-9]+)*)\.f(\d+)$/;
export const SOURCE_ID_RE = /^((?:[a-z0-9]+(?:-[a-z0-9]+)*)(?:\.f\d+)?)\.s(\d+)$/;

export const VISIBILITY = ['public', 'private'];
export const FACT_KINDS = [
  'contribution',
  'outcome',
  'responsibility',
  'problem',
  'context',
  'role',
  'method',
  'coursework',
  'activity',
  'description',
  'other',
];
export const LINK_TYPES = ['done_during', 'part_of', 'demonstrates', 'follow_up_of', 'related'];
export const PREFERENCE_SCOPES = ['style', 'never_claim', 'ordering', 'wording'];
export const CERT_STATUSES = ['planned', 'in_progress', 'earned', 'expired'];
export const CATEGORY_ORDER = [
  'profile',
  'experience',
  'project',
  'education',
  'certification',
  'language',
  'volunteering',
  'award',
];

const id = z.string().regex(ID_RE);
const text = z.string().min(1);
const optText = z.string().nullish();
const visibility = z.enum(VISIBILITY).default('public');
const extra = z.record(z.string(), z.unknown()).default({});

// Short fields appear inline in the snapshot, so they may not contain line breaks or control
// characters (free text is flattened when rendered).
export const CONTROL_RE = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const short = z
  .string()
  .refine((s) => !CONTROL_RE.test(s), 'must not contain newlines or control characters');
const shortText = short.min(1);
const optShort = short.nullish();

const metric = z.strictObject({
  value: z.union([z.number(), short]),
  unit: optShort,
  scope: optShort,
  baseline: z.union([z.number(), short]).nullish(),
  estimate: z.boolean(),
  details: z.record(z.string(), z.unknown()).nullish(),
});

function entryShape(idSchema) {
  return z
    .strictObject({
      id: idSchema,
      category: id,
      title: optText,
      organization: optText,
      start_date: optText,
      end_date: optText,
      visibility,
      last_confirmed: optText,
      extra,
    })
    .superRefine((e, ctx) => {
      if (e.category !== 'profile' && !e.title) {
        ctx.addIssue({ code: 'custom', path: ['title'], message: 'title is required' });
      }
    });
}

function factShape(idSchema, positionSchema) {
  return z.strictObject({
    id: idSchema,
    entry_id: id,
    kind: z.enum(FACT_KINDS),
    text,
    personal: z.boolean().nullish(),
    metric: metric.nullish(),
    visibility,
    position: positionSchema,
  });
}

const link = z.strictObject({
  from_id: z.string().min(1),
  to_id: z.string().min(1),
  type: z.enum(LINK_TYPES),
});

function sourceShape(idSchema) {
  return z.strictObject({
    id: idSchema,
    entry_id: optText,
    fact_id: optText,
    kind: shortText,
    supports: text,
    reference: optText,
    shareable: z.boolean().default(false),
  });
}

function skillShape(idSchema) {
  return z.strictObject({
    id: idSchema,
    name: text,
    category: optShort,
    explicit: z.boolean(),
    proficiency: optShort,
    description: optText,
    visibility,
  });
}

function preferenceShape(idSchema) {
  return z.strictObject({
    id: idSchema,
    rule: text,
    scope: z.enum(PREFERENCE_SCOPES),
    active: z.boolean().default(true),
  });
}

const position = z.number().int().min(0);

// Record schemas. "input" lets a proposal omit IDs (and a fact's position); "final" is what is stored.
export const input = {
  entry: entryShape(id.optional()),
  fact: factShape(z.string().min(1).optional(), position.optional()),
  source: sourceShape(z.string().min(1).optional()),
  skill: skillShape(id.optional()),
  preference: preferenceShape(id.optional()),
  link,
};
export const final = {
  entry: entryShape(id),
  fact: factShape(z.string().min(1), position),
  source: sourceShape(z.string().min(1)),
  skill: skillShape(id),
  preference: preferenceShape(id),
  link,
};

const idParam = z.string().min(1);
const OPS = {
  upsert_entry: z.strictObject({ op: z.literal('upsert_entry'), entry: input.entry }),
  delete_entry: z.strictObject({ op: z.literal('delete_entry'), id: idParam }),
  upsert_fact: z.strictObject({ op: z.literal('upsert_fact'), fact: input.fact }),
  delete_fact: z.strictObject({ op: z.literal('delete_fact'), id: idParam }),
  add_link: z.strictObject({ op: z.literal('add_link'), link }),
  remove_link: z.strictObject({ op: z.literal('remove_link'), link }),
  upsert_source: z.strictObject({ op: z.literal('upsert_source'), source: input.source }),
  delete_source: z.strictObject({ op: z.literal('delete_source'), id: idParam }),
  upsert_skill: z.strictObject({ op: z.literal('upsert_skill'), skill: input.skill }),
  delete_skill: z.strictObject({ op: z.literal('delete_skill'), id: idParam }),
  upsert_preference: z.strictObject({
    op: z.literal('upsert_preference'),
    preference: input.preference,
  }),
  delete_preference: z.strictObject({ op: z.literal('delete_preference'), id: idParam }),
};
export const OP_NAMES = Object.keys(OPS);

export function zodIssues(error) {
  return error.issues.map((i) => ({
    path: i.path.join('.'),
    message: i.message,
  }));
}

// Parses one operation. Returns { ok: true, op } or { ok: false, issues }.
export function parseOp(raw, index) {
  const name = raw && typeof raw === 'object' ? raw.op : undefined;
  if (typeof name !== 'string' || !Object.hasOwn(OPS, name)) {
    return {
      ok: false,
      issues: [
        {
          code: 'unknown_op',
          message: `Operation ${index + 1}: unknown op ${JSON.stringify(name ?? null)}.`,
          op_index: index,
        },
      ],
    };
  }
  const res = OPS[name].safeParse(raw);
  if (res.success) return { ok: true, op: res.data };
  return {
    ok: false,
    issues: zodIssues(res.error).map((i) => ({
      code: 'invalid_shape',
      message: `Operation ${index + 1} (${name}): ${i.path ? `${i.path}: ` : ''}${i.message}`,
      op_index: index,
    })),
  };
}
