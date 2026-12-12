import {
  modelIdSchema,
  ProviderError,
  type CatalogEntry,
  type Purpose,
  type Kind,
} from '../../core/providers'
import { requestJson, type Access, type Transport } from './http'

export type ObjectMap = Record<string, unknown>
export const obj = (value: unknown): ObjectMap =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as ObjectMap) : {}
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
export const str = (value: unknown) => (typeof value === 'string' ? value : '')
const num = (value: unknown) => {
  if (typeof value !== 'number' && typeof value !== 'string') return
  if (value === '') return
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : undefined
}
const price = (value: unknown, unit = 1) => {
  if (value === 0 || value === '0') return 0
  const n = num(value)
  if (n !== undefined && n < 1e8) return Number((n * unit).toPrecision(8))
}
const cleanName = (name: string) =>
  name
    .replace(/[\p{C}<>]/gu, '')
    .trim()
    .slice(0, 180)
const catalogKey: Partial<Record<Kind, string>> = {
  openrouter: 'openrouter',
  anthropic: 'anthropic',
  gemini: 'google',
  openai: 'openai',
}

// Network metadata is descriptive only. Never use an endpoint, parameter
// template, tokenizer URL or package name from an external catalog.
export function catalogInfo(data: unknown, kind: Kind, id: string, base?: string) {
  const key =
    kind === 'compatible' && base?.startsWith('https://')
      ? Object.keys(obj(data)).find((k) => str(obj(obj(data)[k]).api).replace(/\/+$/, '') === base)
      : catalogKey[kind]
  if (!key) return {}
  const table = obj(obj(obj(data)[key]).models)
  return Object.hasOwn(table, id) ? obj(table[id]) : {}
}
const nonChat =
  /(?:^|[\/:_-])(?:embedding|embed|rerank|moderation|realtime|live|tts|image|imagen|veo|audio|whisper|transcribe|dall-e|search-preview|sora|lyria|nano-banana|deep-research)(?:$|[\/:_-]|\d)/i
const audioInput = /^(?:whisper-1|gpt-(?:[\w.-]+-)?transcribe(?:-[\w.-]+)?)$/
export function entryFromModel(
  kind: Kind,
  source: unknown,
  metadata: unknown = {},
  base?: string
): CatalogEntry | undefined {
  const m = obj(source)
  const raw =
    kind === 'gemini'
      ? str(m.name).replace(/^models\//, '')
      : kind === 'deepgram'
        ? str(m.canonical_name)
        : str(m.id) || str(m.name)
  const parsed = modelIdSchema.safeParse(raw)
  if (!parsed.success) return
  const id = parsed.data
  if (kind === 'deepgram') {
    if (!m.batch || !list(m.languages).some((l) => /^[a-z]{2,3}(?:-|$)/i.test(str(l)))) return
    return { id, name: id, purpose: 'speech' }
  }
  const meta = catalogInfo(metadata, kind, id, base)
  const name =
    cleanName(
      str(m.displayName) ||
        str(m.display_name) ||
        (str(m.name) !== str(m.id) && kind !== 'gemini' && str(m.name)) ||
        str(meta.name) ||
        id
    ) || id
  if (
    (kind === 'openai' && audioInput.test(id)) ||
    (kind === 'compatible' &&
      (/(?:^|[\/_.-])(?:whisper|transcribe|speech-to-text|asr)(?:$|[\/_.-])/i.test(id) ||
        ['speech-to-text', 'transcription', 'automatic-speech-recognition'].includes(str(m.task ?? m.type)) ||
        (list(obj(meta.modalities).input).includes('audio') &&
          !list(obj(meta.modalities).input).includes('text') &&
          list(obj(meta.modalities).output).includes('text'))))
  )
    return { id, name, purpose: 'speech' }
  const actions = list(m.supportedGenerationMethods ?? m.supported_actions ?? m.supportedActions)
  if (kind === 'gemini' && actions.length && !actions.includes('generateContent')) return
  const arch = obj(m.architecture)
  const inputs = list(
    arch.input_modalities ?? m.input_modalities ?? obj(m.modalities).input ?? obj(meta.modalities).input
  )
  const outputs = list(arch.output_modalities ?? obj(meta.modalities).output)
  if ((outputs.length && !outputs.includes('text')) || (inputs.length && !inputs.includes('text'))) return
  // Text I/O alone is inconclusive. Some embedding and media models
  // publish text metadata even though they cannot return a text completion.
  if (id.endsWith(':batch') || nonChat.test(id)) return
  if (
    (kind === 'openrouter' || kind === 'nous' || kind === 'gemini') &&
    outputs.some((m) => ['image', 'audio', 'video'].includes(str(m))) &&
    !id.startsWith('openrouter/auto')
  )
    return
  const limit = obj(meta.limit)
  const pricing = obj(m.pricing),
    cost = obj(meta.cost)
  const settings = list(m.supported_parameters)
  const capabilities = obj(m.capabilities)
  const schemaCap = obj(capabilities.structured_outputs).supported
  const imageCap = obj(capabilities.image_input).supported
  const imageInput =
    typeof imageCap === 'boolean' ? imageCap : inputs.length ? inputs.includes('image') : undefined
  const format: CatalogEntry['format'] = settings.length
    ? settings.includes('structured_outputs')
      ? 'schema'
      : settings.includes('response_format')
        ? 'json'
        : 'text'
    : schemaCap === false || meta.structured_output === false
      ? 'text'
      : kind === 'gemini' || schemaCap === true || meta.structured_output === true
        ? 'schema'
        : 'text'
  return {
    id,
    name,
    purpose: 'rewrite',
    format,
    ...(imageInput !== undefined ? { imageInput } : {}),
    context:
      num(
        m.inputTokenLimit ??
          m.input_token_limit ??
          m.max_input_tokens ??
          m.context_length ??
          obj(m.top_provider).context_length
      ) ?? num(limit.context),
    output:
      num(
        m.outputTokenLimit ??
          m.output_token_limit ??
          m.max_tokens ??
          obj(m.top_provider).max_completion_tokens
      ) ?? num(limit.output),
    inputPrice: price(pricing.prompt, 1e6) ?? price(cost.input),
    outputPrice: price(pricing.completion, 1e6) ?? price(cost.output),
  }
}

export function manualModel(
  kind: Kind,
  id: string,
  metadata: unknown,
  base?: string,
  role?: Purpose
): CatalogEntry {
  const info = entryFromModel(kind, { id, name: id }, metadata, base)
  const purpose =
    kind === 'deepgram'
      ? 'speech'
      : ((kind === 'compatible' ? role : undefined) ?? info?.purpose ?? 'rewrite')
  if (purpose === 'speech') return { id, name: info?.name || id, purpose, manual: true }
  return { ...info, id, name: info?.name || id, purpose, manual: true }
}

export async function listModels(
  fetcher: Transport,
  access: Access,
  signal: AbortSignal,
  metadata: unknown = {}
) {
  const { kind } = access
  let page = ''
  const seen = new Set<string>()
  const models = new Map<string, CatalogEntry>()
  for (let i = 0; i < 30; i++) {
    if (seen.has(page)) throw new ProviderError('The provider repeated a model page. Try refreshing later.')
    seen.add(page)
    const suffix =
      kind === 'gemini'
        ? '?pageSize=100' + (page ? '&pageToken=' + encodeURIComponent(page) : '')
        : kind === 'anthropic'
          ? '?limit=100' + (page ? '&after_id=' + encodeURIComponent(page) : '')
          : ''
    const result = await requestJson(fetcher, access, '/models' + suffix, signal)
    const body = obj(result)
    const rows = Array.isArray(result)
      ? result
      : list(kind === 'deepgram' ? body.stt : (body.data ?? body.models))
    for (const row of rows) {
      const item = entryFromModel(kind, row, metadata, access.base)
      if (item) models.set(item.id, item)
      if (models.size > 5000)
        throw new ProviderError('This provider lists too many models. Enter a model ID instead.')
    }
    page =
      kind === 'gemini'
        ? str(body.nextPageToken)
        : kind === 'anthropic' && body.has_more
          ? str(body.last_id)
          : ''
    if (!page) break
    if (page.length > 4096 || i === 29)
      throw new ProviderError('Couldn’t finish reading the model list. Add the model by ID.')
  }
  return [...models.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
}

export class Metadata {
  private data: unknown = {}
  private until = 0
  private pending?: Promise<unknown>
  constructor(private fetcher: Transport) {}
  get() {
    if (Date.now() < this.until) return Promise.resolve(this.data)
    if (!this.pending)
      this.pending = requestJson(this.fetcher, null, '', AbortSignal.timeout(8500), {
        maxBytes: 24 * 1024 * 1024,
      })
        .then((raw) => {
          this.data = raw
          this.until = Date.now() + 86400_000
          return raw
        })
        .catch(() => {
          this.until = Date.now() + 300000
          return this.data
        })
        .finally(() => {
          this.pending = undefined
        })
    return this.pending
  }
}
