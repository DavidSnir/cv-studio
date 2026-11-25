// File name <-> category naming shared by the importer and the exporter.

export function singular(name) {
  if (name.endsWith('ies') && name.length > 3) return `${name.slice(0, -3)}y`;
  if (name.endsWith('ss')) return name;
  if (name.endsWith('s') && name.length > 1) return name.slice(0, -1);
  return name;
}

// The file base name the importer will read back as `category`, or null when none exists.
export function fileNameFor(category) {
  // Mass nouns keep their name (education.yaml); others take a plural (projects.yaml).
  const mass = category === 'education' || /(ence|ing)$/.test(category);
  const candidates = mass
    ? [category, `${category}s`]
    : [`${category}s`, category, `${category.replace(/y$/, '')}ies`];
  return candidates.find((c) => singular(c) === category) ?? null;
}

// fact kind <-> inventory field. Several fields can map to the same kind on import; the exporter
// writes the first one listed for a kind.
export const FACT_FIELDS = {
  contributions: 'contribution',
  outcomes: 'outcome',
  responsibilities: 'responsibility',
  problem: 'problem',
  context: 'context',
  team_context: 'context',
  personal_role: 'role',
  role_progression: 'role',
  methods: 'method',
  coursework: 'coursework',
  activities: 'activity',
  description: 'description',
};

export const KIND_FIELD = {};
for (const [field, kind] of Object.entries(FACT_FIELDS)) KIND_FIELD[kind] ??= field;

// Keys the importer reads itself; any other key of an entry goes to `extra`.
export const RESERVED_KEYS = new Set([
  'id',
  'category',
  'title',
  'name',
  'institution',
  'organization',
  'issuer',
  'start_date',
  'end_date',
  'issued_date',
  'date',
  'visibility',
  'last_confirmed',
  'related_ids',
  'evidence_ids',
  'typed_links',
  'sources',
  'facts',
  'extra',
  ...Object.keys(FACT_FIELDS),
]);
