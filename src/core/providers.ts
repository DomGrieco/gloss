import { z } from 'zod'

export const kinds = [
  'gemini',
  'anthropic',
  'openrouter',
  'nous',
  'openai',
  'deepgram',
  'compatible',
] as const
export type Kind = (typeof kinds)[number]
export const providers: Record<Kind, { name: string; base: string; note: string }> = {
  gemini: {
    name: 'Google Gemini',
    base: 'https://generativelanguage.googleapis.com/v1beta',
    note: 'Gemini Developer API',
  },
  anthropic: { name: 'Anthropic', base: 'https://api.anthropic.com/v1', note: 'Claude Messages API' },
  openrouter: {
    name: 'OpenRouter',
    base: 'https://openrouter.ai/api/v1',
    note: 'Models from multiple providers',
  },
  nous: {
    name: 'Nous Research',
    base: 'https://inference-api.nousresearch.com/v1',
    note: 'Nous Portal inference',
  },
  openai: { name: 'OpenAI', base: 'https://api.openai.com/v1', note: 'Text and audio transcription' },
  deepgram: { name: 'Deepgram', base: 'https://api.deepgram.com/v1', note: 'Speech to text for recordings' },
  compatible: { name: 'OpenAI-compatible', base: '', note: 'Chat or audio transcription API' },
}

export const modelIdSchema = z
  .string()
  .min(1)
  .max(240)
  .regex(/^[~\w][~\w/.:@+-]*$/u)
  .refine((s) => !s.split('/').some((part) => ['', '.', '..'].includes(part)))
export const connectionId = z.string().uuid()
export const remoteModel = z.strictObject({ connection: connectionId, id: modelIdSchema })
export type RemoteModel = z.infer<typeof remoteModel>
export type Purpose = 'rewrite' | 'speech'
export const catalogEntry = z.strictObject({
  id: modelIdSchema,
  name: z.string().min(1).max(180),
  purpose: z.enum(['speech', 'rewrite']),
  context: z.number().positive().optional(),
  output: z.number().positive().optional(),
  inputPrice: z.number().nonnegative().optional(),
  outputPrice: z.number().nonnegative().optional(),
  format: z.enum(['schema', 'json', 'text']).optional(),
  imageInput: z.boolean().optional(),
  manual: z.boolean().optional(),
})
export type CatalogEntry = z.infer<typeof catalogEntry>
// Older saved catalogs lack modalities. Only infer support on first-party endpoints.
export function supportsImages(kind: Kind, model: CatalogEntry): boolean {
  if (kind === 'deepgram' || model.purpose !== 'rewrite') return false
  if (model.imageInput !== undefined) return model.imageInput
  switch (kind) {
    case 'gemini':
      return /^gemini-(?:4-(?:neon|hydrogen|carbon|argon)|(?:1\.5|2\.0|2\.5|3(?:\.[1568])?)-(?:flash(?:-lite)?|pro))(?:-preview)?(?:-\d{3})?$/.test(
        model.id
      )
    case 'anthropic':
      return /^claude-(?:3(?:-[57])?-(?:opus|sonnet|haiku)|(?:opus|sonnet|haiku)-4(?:-[0-9])?)(?:-latest|-\d{8})?$/.test(
        model.id
      )
    case 'openai':
      return /^(?:gpt-(?:4o|4\.1|5(?:\.\d)?|6\.2-astra)(?:-mini|-nano|-pro)?|o3|o4-mini)(?:-\d{4}-\d{2}-\d{2})?$/.test(
        model.id
      )
    default:
      return false
  }
}

export const connectionSchema = z.strictObject({
  id: connectionId,
  kind: z.enum(kinds),
  name: z
    .string()
    .trim()
    .min(1)
    .max(48)
    .regex(/^[^\p{C}<>]+$/u),
  base: z.string().min(1).max(500),
  models: z.array(catalogEntry).max(5000),
  updated: z.number().int().min(0),
  remember: z.boolean(),
  requiresKey: z.boolean(),
})
export type Connection = z.infer<typeof connectionSchema> & { ready: boolean; problem?: string }
export const connectSchema = z.strictObject({
  id: connectionId.optional(),
  kind: z.enum(kinds),
  name: z
    .string()
    .trim()
    .min(1)
    .max(48)
    .regex(/^[^\p{C}<>]+$/u),
  base: z.string().max(500),
  key: z
    .string()
    .trim()
    .max(4096)
    .regex(/^[!-~]*$/),
  remember: z.boolean(),
  manualId: modelIdSchema.optional(),
  manualPurpose: z.enum(['speech', 'rewrite']).optional(),
})
export type ConnectionInput = z.infer<typeof connectSchema>
export type CatalogResult = { connections: Connection[]; error?: string; warning?: string }
export type CloudResult = { transcript: string; problem?: string }

export const modelTitle = (m: RemoteModel | string) => (typeof m === 'string' ? m : m.id)
export function connectionFor(model: RemoteModel | string, list: Connection[]) {
  if (typeof model !== 'string') return list.find((p) => p.id === model.connection)
}
export function labelFor(model: RemoteModel | string, list: Connection[]) {
  if (typeof model === 'string') return model
  const p = connectionFor(model, list)
  return p
    ? p.name + ' · ' + (p.models.find((m) => m.id === model.id)?.name ?? model.id)
    : 'Unavailable · ' + model.id
}
// Offer only IDs actually returned by the connected catalog. A new model
// never replaces a saved choice, even when the catalog refreshes.
export function suggestedWriter(provider: Connection) {
  if (provider.kind !== 'gemini' || !provider.ready) return
  const writers = provider.models.filter((m) => m.purpose === 'rewrite')
  for (const id of [
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-3.6-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.5-flash',
  ]) {
    const model = writers.find((m) => m.id === id)
    if (model) return model
  }
}

export function normalizeBase(value: string, kind: Kind) {
  if (kind !== 'compatible') return providers[kind].base
  const input = value.trim()
  if (
    !/^https?:\/\/[^/?#\s]+(?:\/[a-zA-Z0-9_/.-]*)?$/i.test(input) ||
    input.includes('@') ||
    input.includes('..')
  )
    throw new Error('Enter an API base URL without keys, query parameters or credentials.')
  let u: URL
  try {
    u = new URL(input)
  } catch {
    throw new Error('Check the API base URL.')
  }
  if (u.username || u.password || u.search || u.hash || !u.hostname)
    throw new Error('Enter the API base URL only.')
  if (u.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
    throw new Error('Use HTTPS, or HTTP with a local loopback address.')
  if (/\/(?:chat\/completions|models)\/?$/i.test(u.pathname))
    throw new Error('Enter the base URL, excluding the models or chat path.')
  return u.href.replace(/\/+$/, '')
}

// Only these categories may accompany a saved dictation. Keep provider
// payloads, request IDs and account details out of history and the pill.
export const rewriteIssue = z.enum([
  'selection',
  'limit',
  'blocked',
  'incomplete',
  'timeout',
  'network',
  'auth',
  'credit',
  'quota',
  'request',
  'provider',
  'unavailable',
  'guarded',
])
export type RewriteIssue = z.infer<typeof rewriteIssue>
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly issue: RewriteIssue = 'provider'
  ) {
    super(message)
  }
}
export const connectionIssue = (error: unknown) =>
  error instanceof ProviderError
    ? error.message
    : 'Connection failed. Check the address, network and provider settings.'
