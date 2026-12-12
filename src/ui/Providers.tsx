import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Cloud,
  HardDrive,
  KeyRound,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react'
import { BUNDLED, BUNDLED_NAME, SPEECH, type Profile, type Settings, type SpeechEngine } from '../core/schema'
import {
  connectionFor,
  suggestedWriter,
  kinds,
  labelFor,
  providers,
  normalizeBase,
  modelIdSchema,
  type CatalogEntry,
  type CatalogResult,
  type Connection,
  type Kind,
  type Purpose,
  type RemoteModel,
} from '../core/providers'
import { Modal, Toggle, type Notice } from './common'

export function useCatalog() {
  const [catalog, setCatalog] = useState<CatalogResult>({ connections: [] })
  const update = (reply: CatalogResult) => setCatalog({ connections: reply.connections })
  useEffect(() => {
    let stop = false
    const read = async (due: boolean) => {
      try {
        const reply = await window.gloss.catalog(due)
        if (!stop) setCatalog(reply)
      } catch {
        if (!stop) setCatalog((prev) => ({ ...prev, error: 'Couldn’t load your provider list.' }))
      }
    }
    void read(false).then(() => {
      if (!stop) void read(true)
    })
    const timer = window.setInterval(() => void read(true), 3600_000)
    return () => {
      stop = true
      clearInterval(timer)
    }
  }, [])
  return { catalog, update }
}
type Catalog = ReturnType<typeof useCatalog>
type Props = Catalog & {
  settings: Settings
  notify: Notice
  profiles: () => void
  useWriter: (profileId: string, model: RemoteModel) => Promise<boolean>
}
type Manage = { kind: Kind; existing?: Connection }
function Badge({ kind }: { kind: Kind }) {
  return (
    <span aria-hidden className={'provider-mark ' + kind}>
      {
        {
          gemini: 'G',
          anthropic: 'A',
          openrouter: 'OR',
          nous: 'N',
          openai: 'O',
          deepgram: 'D',
          compatible: '{ }',
        }[kind]
      }
    </span>
  )
}

function ModelPurpose({
  disabled = false,
  value,
  change,
}: {
  disabled?: boolean
  value: Purpose | undefined
  change: (value: Purpose | undefined) => void
}) {
  return (
    <label>
      Use model for
      <select
        disabled={disabled}
        value={value ?? ''}
        onChange={(e) => change((e.target.value as Purpose) || undefined)}
      >
        <option value="">Detect automatically</option>
        <option value="rewrite">Post-processing</option>
        <option value="speech">Transcription</option>
      </select>
    </label>
  )
}

function Connect({
  target,
  save,
  close,
}: {
  target: Manage
  save: (result: CatalogResult) => void
  close: () => void
}) {
  const { existing, kind } = target
  const info = providers[kind]
  const custom = kind === 'compatible'
  const [name, setName] = useState(existing?.name ?? (custom ? '' : info.name))
  const [base, setBase] = useState(existing?.base ?? info.base)
  const [remember, setRemember] = useState(existing?.remember ?? false)
  const [manual, setManual] = useState('')
  const [manualPurpose, setManualPurpose] = useState<Purpose>()
  const key = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    try {
      normalizeBase(base, kind)
      if (manual.trim() && !modelIdSchema.safeParse(manual.trim()).success) {
        setError('Check the model ID.')
        return
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check the provider address.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const reply = await window.gloss.connect({
        id: existing?.id,
        kind,
        name: name.trim(),
        base,
        key: key.current?.value.trim() ?? '',
        remember,
        manualId: manual.trim() || undefined,
        manualPurpose: manual.trim() ? manualPurpose : undefined,
      })
      if (reply.error) {
        setError(reply.error)
        return
      }
      if (key.current) key.current.value = ''
      save(reply)
    } catch {
      setError('Connection failed. Check the address and try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={(existing ? 'Reconnect ' : 'Connect ') + info.name}
      onClose={() => {
        if (!busy) close()
      }}
    >
      <form className="stack connect-form" onSubmit={submit} autoComplete="off">
        {(custom || existing) && (
          <label>
            Connection name
            <input
              value={name}
              disabled={busy}
              required
              maxLength={48}
              placeholder="e.g. My model server"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        )}
        {custom ? (
          <label>
            API base URL
            <input
              value={base}
              disabled={busy || !!existing}
              required
              type="url"
              maxLength={500}
              placeholder="https://example.com/v1"
              onChange={(e) => setBase(e.target.value)}
            />
          </label>
        ) : (
          <p className="provider-address">{info.base}</p>
        )}
        <label>
          API key{custom ? ' (optional)' : ''}
          <input
            type="password"
            ref={key}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            required={!custom}
            maxLength={4096}
            placeholder={custom ? 'Leave empty for a server without authentication' : 'Paste your key'}
          />
        </label>
        <div className="toggle-row">
          <div>
            <h3>Remember key</h3>
            <p>
              {remember
                ? 'Use encrypted storage on this device.'
                : 'Keep the key in memory until you quit Gloss.'}
            </p>
          </div>
          <Toggle
            on={remember}
            label="Remember key"
            disabled={busy}
            onChange={() => setRemember(!remember)}
          />
        </div>
        {(custom || error) && (
          <div className={custom ? 'split' : undefined}>
            <label>
              Model ID (optional)
              <input
                value={manual}
                placeholder={custom ? 'e.g. team/model' : 'For servers without discovery'}
                disabled={busy}
                onChange={(e) => setManual(e.target.value)}
              />
            </label>
            {custom && (
              <ModelPurpose
                disabled={!manual.trim() || busy}
                value={manualPurpose}
                change={setManualPurpose}
              />
            )}
          </div>
        )}
        <p className="hint">
          Connecting fetches model lists and details from models.dev. Choose models in Voice profiles to start
          using them. Charges may apply.
        </p>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <footer className="actions">
          <button className="secondary" type="button" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? (
              <>
                <LoaderCircle className="spin" size={15} />
                Connecting…
              </>
            ) : (
              'Connect'
            )}
          </button>
        </footer>
      </form>
    </Modal>
  )
}

export function Providers({ catalog, update, notify, profiles, settings, useWriter }: Props) {
  const current = settings.profiles.find((p) => p.id === settings.active)!
  const [target, setTarget] = useState<Manage>()
  const [busy, setBusy] = useState('')
  const [remove, setRemove] = useState<Connection>()
  const [add, setAdd] = useState<Connection>()
  const [id, setId] = useState('')
  const [purpose, setPurpose] = useState<Purpose>()
  const [error, setError] = useState('')
  const done = (result: CatalogResult, message: string) => {
    update(result)
    notify(result.warning ?? message)
    setTarget(undefined)
    setAdd(undefined)
    setRemove(undefined)
    setError('')
    setId('')
  }
  const act = async (p: Connection, fn: () => Promise<CatalogResult>, message: string) => {
    setBusy(p.id)
    setError('')
    try {
      const reply = await fn()
      if (reply.error) {
        setError(reply.error)
        return
      }
      done(reply, message)
    } catch {
      setError('Couldn’t update the provider. Please try again.')
    } finally {
      setBusy('')
    }
  }
  const seen = new Set(catalog.connections.map((c) => c.kind))
  const issue = error && (
    <p className="error" role="alert">
      {error}
    </p>
  )
  return (
    <div className="page providers">
      <header className="page-head">
        <h1>Providers</h1>
        <button className="secondary" onClick={profiles}>
          Voice profiles
        </button>
      </header>
      <p className="intro">
        Connect a writing model to refine transcripts while keeping speech recognition on this device. Choose
        separate models for each voice profile.
      </p>
      {catalog.error && (
        <p className="error" role="alert">
          {catalog.error}
        </p>
      )}
      {!remove && !add && issue}
      {catalog.connections.map((p) => {
        const fast =
          current.style !== 'verbatim' && typeof current.model === 'string' ? suggestedWriter(p) : undefined
        const active = settings.profiles.filter((v) =>
          [v.speech, v.model].some((s) => typeof s !== 'string' && s.connection === p.id)
        )
        return (
          <article key={p.id} className="surface pane connected">
            <div className="row between">
              <div className="provider-title">
                <Badge kind={p.kind} />
                <div>
                  <strong>{p.name}</strong>
                  <p>
                    {p.models.length} models ·{' '}
                    {p.ready
                      ? p.remember
                        ? 'Key encrypted'
                        : p.requiresKey
                          ? 'Session key'
                          : 'No key'
                      : 'Key required'}
                  </p>
                </div>
              </div>
              <div className="row gap-8">
                <button
                  disabled={!!busy}
                  className="icon-btn"
                  aria-label={'Refresh ' + p.name}
                  title="Refresh models"
                  onClick={() => void act(p, () => window.gloss.refresh(p.id), 'Models refreshed.')}
                >
                  <RefreshCw size={16} className={busy === p.id ? 'spin' : ''} />
                </button>
                <button
                  className="secondary"
                  disabled={!!busy}
                  onClick={() => setTarget({ kind: p.kind, existing: p })}
                >
                  <KeyRound size={15} />
                  {p.ready ? 'Reconnect' : 'Enter key'}
                </button>
                <button
                  className="icon-btn"
                  disabled={!!busy}
                  title="Disconnect"
                  aria-label={'Disconnect ' + p.name}
                  onClick={() => {
                    setError('')
                    setRemove(p)
                  }}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
            {fast && (
              <div className="quick-writer row between">
                <div>
                  <strong>{fast.name}</strong>
                  <p>
                    {p.name} receives your transcript, relevant terms and any screen areas you select. Project
                    sharing stays off. API charges may apply.
                  </p>
                </div>
                <button
                  className="primary"
                  disabled={!!busy}
                  onClick={async () => {
                    setBusy(p.id)
                    try {
                      if (await useWriter(current.id, { connection: p.id, id: fast.id }))
                        notify(current.name + ' now uses ' + fast.name + '.')
                    } finally {
                      setBusy('')
                    }
                  }}
                >
                  Use for {current.name}
                </button>
              </div>
            )}
            {!!active.length && <p className="hint">Used by {active.map((v) => v.name).join(', ')}</p>}
            {p.problem && <p className="error">{p.problem} Your previous model list is still available.</p>}
            <div className="row between provider-meta">
              <span title={p.base}>
                {p.base} · {new Date(p.updated).toLocaleDateString()}
              </span>
              <button
                className="link"
                onClick={() => {
                  setError('')
                  setId('')
                  setPurpose(undefined)
                  setAdd(p)
                }}
              >
                Add model by ID
              </button>
            </div>
          </article>
        )
      })}
      {catalog.connections.length > 0 && <h2>Add a provider</h2>}
      <div className="provider-grid">
        {kinds
          .filter((k) => !seen.has(k) || k === 'compatible')
          .map((kind) => (
            <button
              className="surface provider-option"
              key={kind}
              onClick={() => {
                setError('')
                setTarget({ kind })
              }}
            >
              <Badge kind={kind} />
              <span>
                <strong>{providers[kind].name}</strong>
                <span>{providers[kind].note}</span>
              </span>
              <Plus size={17} />
            </button>
          ))}
      </div>
      <p className="hint">
        Cohere Transcribe 2, Parakeet v3 and Qwen3 4B are built in. Local Ollama models appear in Voice
        profiles.
      </p>
      {target && (
        <Connect
          target={target}
          close={() => setTarget(undefined)}
          save={(reply) => done(reply, 'Connected. Choose a model in Voice profiles.')}
        />
      )}
      {remove && (
        <Modal title={'Disconnect ' + remove.name + '?'} onClose={() => setRemove(undefined)}>
          <p>
            Remove this connection, the local key and its cached list. Your provider account stays unchanged.
          </p>
          {issue}
          <footer className="actions">
            <button className="secondary" onClick={() => setRemove(undefined)}>
              Cancel
            </button>
            <button
              disabled={!!busy}
              className="danger"
              onClick={() =>
                void act(remove, () => window.gloss.disconnect(remove.id), 'Provider disconnected.')
              }
            >
              Disconnect
            </button>
          </footer>
        </Modal>
      )}
      {add && (
        <Modal title={'Add a model to ' + add.name} onClose={() => setAdd(undefined)}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              void act(add, () => window.gloss.addModel(add.id, id.trim(), purpose), 'Model added.')
            }}
          >
            <label>
              Model ID
              <input
                required
                maxLength={240}
                value={id}
                onChange={(e) => setId(e.target.value)}
                placeholder="Use the exact ID from your provider"
              />
            </label>
            {add.kind === 'compatible' && <ModelPurpose value={purpose} change={setPurpose} />}
            <p className="hint">
              Manual IDs stay in the list after refresh. Availability is checked when you use the model.
            </p>
            {issue}
            <footer className="actions">
              <button className="secondary" type="button" onClick={() => setAdd(undefined)}>
                Cancel
              </button>
              <button className="primary" disabled={!!busy}>
                Add model
              </button>
            </footer>
          </form>
        </Modal>
      )}
    </div>
  )
}

const price = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 6 })
function details(item: CatalogEntry) {
  const bits: string[] = []
  if (item.context) bits.push(item.context.toLocaleString() + ' context')
  if (item.output) bits.push(item.output.toLocaleString() + ' output')
  if (item.format === 'schema') bits.push('Structured output')
  if (item.inputPrice !== undefined && item.outputPrice !== undefined)
    bits.push('$' + price(item.inputPrice) + ' in / $' + price(item.outputPrice) + ' out per 1M tokens')
  if (item.manual) bits.push('Added by ID')
  return bits.join(' · ')
}

export function ModelPicker({
  purpose,
  profile,
  connections,
  local,
  patch,
  close,
  manage,
}: {
  purpose: Purpose
  profile: Profile
  connections: Connection[]
  local: string[]
  patch: (changes: Partial<Profile>) => void
  close: () => void
  manage?: () => void
}) {
  const speech = purpose === 'speech'
  const current = speech ? profile.speech : profile.model
  const [filter, setFilter] = useState('')
  const [search, setSearch] = useState('')
  const [selection, setSelection] = useState<{ choice: RemoteModel; provider: Connection }>()
  const match = (s: string) => s.toLowerCase().includes(search.toLowerCase().trim())
  const sources = connections.filter((p) => p.models.some((m) => m.purpose === purpose))
  const locals = speech ? Object.entries(SPEECH) : [[BUNDLED, BUNDLED_NAME], ...local.map((m) => [m, m])]
  function apply(model: RemoteModel | string) {
    if (speech) patch({ speech: model as SpeechEngine | RemoteModel })
    else patch({ model, shareProject: false })
    close()
  }
  const choices = []
  if (!filter || filter === 'local')
    for (const [id, name] of locals) {
      if (!match(id + ' ' + name + ' local Ollama')) continue
      choices.push(
        <button key={id} className="model-row" onClick={() => apply(id)}>
          <HardDrive size={17} />
          <div>
            <strong>{name}</strong>
            <p>On this device · {id === BUNDLED || speech ? 'Built in' : 'Ollama'}</p>
          </div>
          {current === id && <Check size={16} />}
        </button>
      )
    }
  for (const p of sources) {
    if (filter && filter !== p.id) continue
    for (const model of p.models) {
      if (model.purpose !== purpose || !match(p.name + ' ' + model.id + ' ' + model.name)) continue
      const selected = typeof current !== 'string' && current.connection === p.id && current.id === model.id
      const meta = details(model)
      choices.push(
        <button
          key={p.id + model.id}
          className="model-row"
          disabled={!p.ready}
          onClick={() => setSelection({ choice: { connection: p.id, id: model.id }, provider: p })}
        >
          <Badge kind={p.kind} />
          <div>
            <strong>{model.name}</strong>
            <p>
              {p.name}
              {!p.ready ? ' · Reconnect to use' : ''} · {model.id}
            </p>
            {meta && <p>{meta}</p>}
          </div>
          {selected && <Check size={16} />}
        </button>
      )
    }
  }
  if (selection)
    return (
      <Modal title={'Use ' + selection.provider.name + '?'} onClose={close}>
        <p className="meaning">{selection.choice.id}</p>
        <p>
          {speech
            ? 'Gloss will send your audio to this provider in short segments as you record or import.'
            : 'This provider receives your transcript, relevant terms and any screen selections you attach. Project sharing starts off. Long transcripts use multiple requests.'}
        </p>
        <p className="hint">This applies to {profile.name}. Provider charges may apply.</p>
        <footer className="actions">
          <button className="secondary" onClick={() => setSelection(undefined)}>
            <ArrowLeft size={14} />
            Back
          </button>
          <button className="primary" onClick={() => apply(selection.choice)}>
            Use model
          </button>
        </footer>
      </Modal>
    )
  return (
    <Modal title={speech ? 'Transcription model' : 'Post-processing model'} onClose={close} roomy>
      <div className="search-row">
        <label className="search">
          <Search size={16} />
          <input
            type="search"
            autoFocus
            aria-label="Search models"
            placeholder="Search models or IDs"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <label className="profile-picker pack-filter">
          <select value={filter} aria-label="Filter provider" onChange={(e) => setFilter(e.target.value)}>
            <option value="">All providers</option>
            <option value="local">On this device</option>
            {sources.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <ChevronDown size={14} />
        </label>
      </div>
      <div className="model-list">
        {choices.length ? (
          choices
        ) : (
          <p className="empty">No models match. Check your spelling or add a provider.</p>
        )}
      </div>
      <footer className="row between">
        <span className="hint">
          {choices.length} {choices.length === 1 ? 'model' : 'models'}
        </span>
        {manage && (
          <button className="link" onClick={manage}>
            Manage providers
          </button>
        )}
      </footer>
    </Modal>
  )
}

export function Selection({
  model,
  connections,
  speech = false,
  open,
}: {
  model: Profile['model']
  connections: Connection[]
  speech?: boolean
  open: () => void
}) {
  const remote = typeof model !== 'string'
  const title = remote
    ? labelFor(model, connections)
    : speech
      ? SPEECH[model as SpeechEngine]
      : model === BUNDLED
        ? BUNDLED_NAME + ' · Built in'
        : model + ' · Ollama'
  return (
    <button
      className="selection"
      type="button"
      aria-label={speech ? 'Transcription model' : 'Post-processing model'}
      title={title}
      onClick={open}
    >
      {remote ? <Cloud size={15} /> : <HardDrive size={15} />}
      <span>{title}</span>
      <ChevronDown size={14} />
    </button>
  )
}

export function Where({ profile, connections }: { profile: Profile; connections: Connection[] }) {
  const speech = connectionFor(profile.speech, connections)
  const writer = profile.style === 'verbatim' ? undefined : connectionFor(profile.model, connections)
  if (!speech && !writer) return null
  return (
    <div className="where">
      <Cloud size={15} />
      <span>
        {[
          speech ? 'Audio to ' + speech.name : 'Local audio',
          writer
            ? 'Text and any selections to ' +
              writer.name +
              (profile.shareProject ? ' with project context' : '')
            : 'Local text',
        ].join(' · ')}
      </span>
    </div>
  )
}
