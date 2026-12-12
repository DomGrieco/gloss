export const headings = {
  goal: 'Objective',
  context: 'Context',
  work: 'What to do',
  constraints: 'Constraints',
  check: 'How to verify',
  questions: 'Open questions',
  later: 'Later ideas',
  correction: 'Corrections to earlier details',
} as const
export type Heading = keyof typeof headings
const indices = { type: 'array', items: { type: 'integer' }, maxItems: 3 } as const
export const formats = {
  choose: {
    type: 'object',
    properties: { selected: indices },
    required: ['selected'],
    additionalProperties: false,
  },
  edit: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false,
  },
  organize: { type: 'object', properties: {}, additionalProperties: false },
} as const

// One required property per source prevents a model from silently omitting a
// trailing clause or fabricating a section for each possible label.
const part = {
  type: 'object',
  properties: { section: { type: 'string', enum: Object.keys(headings) }, text: { type: 'string' } },
  required: ['section', 'text'],
  additionalProperties: false,
} as const
export function formatFor(task: keyof typeof formats, size = 0) {
  if (task !== 'organize') return formats[task]
  const keys = Array.from({ length: size }, (_, i) => 's' + (i + 1))
  const properties: Record<string, typeof part> = {}
  for (const key of keys) properties[key] = part
  return { type: 'object', properties, required: keys, additionalProperties: false } as const
}
