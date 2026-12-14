import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  connectionId,
  connectSchema,
  connectionIssue,
  connectionSchema,
  modelIdSchema,
  normalizeBase,
  ProviderError,
  type CatalogResult,
  type Connection,
  type RemoteModel,
  type Purpose,
} from '../../core/providers'
import type { Completion } from '../../core/editor'
import { withoutEcho, type Access, type Transport } from './http'
import { listModels, manualModel, Metadata } from './catalog'
import { completeOnline, transcribeOnline } from './inference'

export type Vault = {
  encrypt: (value: string) => Promise<string>
  decrypt: (value: string) => Promise<string>
}
const stored = connectionSchema.extend({ sealed: z.string().min(1).max(20000).optional() })
type RecordData = z.infer<typeof stored>
const database = z.strictObject({ schema: z.literal('gloss.connections/1'), items: z.array(stored).max(32) })
const freshFor = 86400_000
const address = (entry: RecordData) => normalizeBase(entry.base, entry.kind)
const noKey = 'Reconnect this provider with an API key in Providers.'
const noModels = 'No suitable models found. Enter a model ID if this API does not list its models.'
const protect = (record: RecordData, key: string) =>
  JSON.stringify([record.id, record.kind, record.base, key])
function reveal(record: RecordData, wrapped: string) {
  const key: unknown = JSON.parse(wrapped)?.[3]
  if (typeof key !== 'string' || !key || wrapped !== protect(record, key))
    throw new ProviderError(noKey, 'auth')
  return key
}

// Process-local account identities. No credential or catalog contents leave
// the store, and an ordinary metadata refresh does not invalidate a take.
export type Accounts = ReadonlyMap<string, symbol>

export class Connections {
  private items: RecordData[] = []
  private accounts = new Map<string, symbol>()
  // Bind folder sharing to this particular destination and saved account.
  // Session-only keys must be approved again after a reconnect.
  private readonly session = randomUUID()
  private readonly generations = new Map<string, string>()
  projectRecipient(id: string) {
    const item = this.items.find((i) => i.id === id)
    if (!item || !this.usable(item)) return
    const identity = item.sealed ?? (item.requiresKey ? (this.generations.get(id) ?? this.session) : '')
    return createHash('sha256')
      .update(JSON.stringify([id, item.kind, item.base, identity]))
      .digest('hex')
  }
  snapshot(): Accounts {
    return new Map(this.accounts)
  }
  private keys = new Map<string, string>()
  private problems = new Map<string, string>()
  private metadata: Metadata
  private readable = true
  private path: string
  private pending = Promise.resolve()
  constructor(
    private directory: string,
    private vault: Vault,
    private fetcher: Transport = fetch
  ) {
    this.path = join(directory, 'connections.json')
    this.metadata = new Metadata(fetcher)
  }
  async open() {
    try {
      if ((await stat(this.path)).size > 24 * 1024 * 1024) throw new Error()
      const data = database.parse(JSON.parse(await readFile(this.path, 'utf8')))
      for (const item of data.items) {
        if (
          address(item) !== item.base ||
          item.remember !== Boolean(item.sealed) ||
          (item.sealed && !item.requiresKey)
        )
          throw new Error()
      }
      this.items = data.items
      this.accounts = new Map(this.items.map(({ id }) => [id, Symbol()]))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.readable = false
    }
  }
  private usable(p: RecordData) {
    return !p.requiresKey || this.keys.has(p.id) || !!p.sealed
  }
  view(): CatalogResult {
    const connections: Connection[] = this.items.map(({ sealed: _, ...publicInfo }, i) => ({
      ...publicInfo,
      ready: this.usable(this.items[i]),
      problem: this.problems.get(publicInfo.id),
    }))
    return {
      connections,
      ...(!this.readable ? { error: 'Provider data is unreadable. The saved file is unchanged.' } : {}),
    }
  }
  private byId(id: string) {
    const item = this.items.find((p) => p.id === id)
    if (!item)
      throw new ProviderError(
        'This provider is no longer connected. Choose a model in Voice profiles.',
        'request'
      )
    return item
  }
  private async access(record: RecordData): Promise<Access> {
    if (address(record) !== record.base) throw new ProviderError('Check the provider address.')
    let key = this.keys.get(record.id) ?? ''
    if (record.requiresKey && !key && record.sealed) {
      try {
        key = reveal(record, await this.vault.decrypt(record.sealed))
      } catch {
        throw new ProviderError('Couldn’t unlock this key. Reconnect the provider.', 'auth')
      }
    }
    if (record.requiresKey && !key) throw new ProviderError(noKey, 'auth')
    return { kind: record.kind, base: record.base, key }
  }
  private async commit(items: RecordData[], onCommit?: () => void) {
    const data = database.parse({ schema: 'gloss.connections/1', items })
    const encoded = JSON.stringify(data)
    if (Buffer.byteLength(encoded) > 24 * 1024 * 1024)
      throw new ProviderError('The provider catalog is full.')
    await mkdir(this.directory, { recursive: true })
    const temp = join(this.directory, randomUUID() + '.tmp')
    try {
      await writeFile(temp, encoded, { mode: 0o600, flag: 'wx', flush: true })
      await rename(temp, this.path)
      this.items = data.items
      onCommit?.()
    } finally {
      await unlink(temp).catch(() => {})
    }
  }
  private update(fn: () => Promise<string | void>): Promise<CatalogResult> {
    const op = this.pending.then(async () => {
      if (!this.readable) return this.view()
      try {
        const warning = await fn()
        return { ...this.view(), ...(warning ? { warning } : {}) }
      } catch (e) {
        return { ...this.view(), error: connectionIssue(e) }
      }
    })
    this.pending = op.then(
      () => {},
      () => {}
    )
    return op
  }
  private async discover(item: RecordData, access: Access, manual?: string, purpose?: Purpose) {
    const metadata = await this.metadata.get()
    let models: RecordData['models'] = []
    let warning: string | undefined
    try {
      models = await listModels(this.fetcher, access, AbortSignal.timeout(30000), metadata)
      if (!models.length) throw new ProviderError(noModels)
    } catch (e) {
      if (!manual) throw e
      warning = 'Couldn’t verify the model list. Added the model ID you supplied.'
    }
    const custom = new Map<string, Purpose | undefined>(
      item.models.filter((m) => m.manual).map((m) => [m.id, m.purpose])
    )
    if (manual) custom.set(manual, purpose)
    for (const [id, role] of custom) {
      const existing = models.findIndex((m) => m.id === id)
      const entry = manualModel(item.kind, id, metadata, access.base, role)
      if (existing < 0) models.push(entry)
      else if (item.kind === 'compatible' && role && role !== models[existing].purpose)
        models[existing] = entry
      else models[existing].manual = true
    }
    item.models = withoutEcho(models, access.key)
    item.updated = Date.now()
    return warning
  }
  connect(input: unknown) {
    return this.update(async () => {
      const parsed = connectSchema.safeParse(input)
      if (!parsed.success) throw new ProviderError('Check the connection name, key and optional model ID.')
      const { kind, name, key, id, manualId, manualPurpose, remember } = parsed.data
      const old = id ? this.byId(id) : undefined
      if (old && old.kind !== kind) throw new ProviderError('Add a new connection for a different provider.')
      if (this.items.some((p) => p.id !== id && p.name.toLowerCase() === name.toLowerCase()))
        throw new ProviderError('Choose a unique connection name.')
      if (this.items.length >= 32 && !old) throw new ProviderError('Up to 32 providers can be connected.')
      if (!key && kind !== 'compatible') throw new ProviderError('Enter the API key from this provider.')
      let base: string
      try {
        base = normalizeBase(parsed.data.base, kind)
      } catch {
        throw new ProviderError(
          'Use an HTTPS API base URL without credentials, query parameters or a chat path. Local loopback addresses also accept HTTP.'
        )
      }
      if (old && base !== old.base)
        throw new ProviderError('Add a separate connection to change the API address.')
      if (key.length >= 6 && (name.includes(key) || base.includes(key)))
        throw new ProviderError('Keep the key separate from the name and address.')
      const item: RecordData = {
        id: id ?? randomUUID(),
        name,
        kind,
        base,
        models: old?.models ?? [],
        updated: 0,
        remember: !!key && remember,
        requiresKey: !!key,
      }
      if (item.remember) {
        try {
          item.sealed = await this.vault.encrypt(protect(item, key))
        } catch {
          throw new ProviderError(
            'Secure storage is unavailable. Turn off Remember key to connect for this session.'
          )
        }
      }
      const warning = await this.discover(item, { kind, key, base }, manualId, manualPurpose)
      await this.commit(old ? this.items.map((p) => (p === old ? item : p)) : [...this.items, item], () => {
        this.accounts.set(item.id, Symbol())
        this.generations.set(item.id, randomUUID())
        if (key && !item.remember) this.keys.set(item.id, key)
        else this.keys.delete(item.id)
      })
      this.problems.delete(item.id)
      return warning
    })
  }
  refresh(raw: unknown) {
    return this.update(async () => {
      const current = this.byId(connectionId.parse(raw))
      const next = { ...current }
      try {
        await this.discover(next, await this.access(current))
        await this.commit(this.items.map((p) => (p === current ? next : p)))
        this.problems.delete(current.id)
      } catch (e) {
        this.problems.set(current.id, connectionIssue(e))
        throw e
      }
    })
  }
  async refreshDue() {
    for (const p of this.items)
      if (this.usable(p) && Date.now() - p.updated >= freshFor) await this.refresh(p.id)
    return this.view()
  }
  addModel(raw: unknown, model: unknown, purpose?: unknown) {
    return this.update(async () => {
      const entry = this.byId(connectionId.parse(raw))
      const id = modelIdSchema.safeParse(model)
      if (!id.success) throw new ProviderError('Enter a valid model ID from your provider.')
      const role = z.enum(['speech', 'rewrite']).optional().parse(purpose)
      const existing = entry.models.find((m) => m.id === id.data)
      if (existing && (entry.kind !== 'compatible' || !role || role === existing.purpose))
        throw new ProviderError('This model is already in the list.')
      const extra = manualModel(entry.kind, id.data, await this.metadata.get(), entry.base, role)
      const models = [extra, ...entry.models.filter((m) => m.id !== id.data)]
      await this.commit(this.items.map((p) => (p === entry ? { ...p, models } : p)))
    })
  }
  remove(raw: unknown, inUse: (id: string) => boolean) {
    return this.update(async () => {
      const id = connectionId.parse(raw)
      if (inUse(id))
        throw new ProviderError('Choose another model for the profiles that use this connection first.')
      await this.commit(
        this.items.filter((p) => p.id !== id),
        () => {
          this.accounts.delete(id)
          this.keys.delete(id)
        }
      )
      this.problems.delete(id)
    })
  }
  waitForWrites() {
    return this.pending
  }
  private async selected(choice: RemoteModel, accounts: Accounts) {
    const item = this.byId(choice.connection)
    const check = () => {
      if (!accounts.has(item.id) || accounts.get(item.id) !== this.accounts.get(item.id))
        throw new ProviderError('Provider account changed. Check the connection before trying again.', 'auth')
    }
    check()
    const model = item.models.find((m) => m.id === choice.id)
    if (!model)
      throw new ProviderError(
        'Model missing from the provider catalog. Refresh or choose another model.',
        'request'
      )
    const access = await this.access(item)
    check()
    return { model, access }
  }
  async complete(
    choice: RemoteModel,
    request: Completion,
    signal: AbortSignal,
    images: readonly string[] = [],
    accounts = this.snapshot()
  ) {
    const { model, access } = await this.selected(choice, accounts)
    signal.throwIfAborted()
    return completeOnline(this.fetcher, access, model, request, signal, images)
  }
  async transcribe(
    choice: RemoteModel,
    samples: Float32Array,
    signal: AbortSignal,
    language = 'en',
    accounts = this.snapshot()
  ) {
    const { model, access } = await this.selected(choice, accounts)
    signal.throwIfAborted()
    return transcribeOnline(this.fetcher, access, model, samples, signal, language)
  }
}
