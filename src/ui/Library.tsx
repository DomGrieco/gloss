import { useMemo, useRef, useState, type FormEvent } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  Download,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { isStarter } from '../core/library'
import {
  MAX_FILE,
  PACK_SCHEMA,
  decodePack,
  keyOf,
  type Pack,
  type Profile,
  type Settings,
  type Term,
} from '../core/schema'
import { Modal, PackIcon, Toggle, type Notice, type Save } from './common'

type Props = {
  settings: Settings
  packs: Pack[]
  profile: Profile
  save: Save
  notify: Notice
  example: (text: string) => void
  pack: string
  select: (id: string) => void
  creating: boolean
  onCreate: (yes: boolean) => void
}
type Entry = { pack: Pack; term: Term }
const empty: Term = { term: '', definition: '', example: '' }
function TermFields({ term, set }: { term: Term; set: (v: Term) => void }) {
  return (
    <>
      <label>
        Term
        <input
          value={term.term}
          required
          maxLength={72}
          placeholder="e.g. Progressive disclosure"
          onChange={(e) => set({ ...term, term: e.target.value })}
        />
      </label>
      <label>
        Meaning
        <textarea
          value={term.definition}
          rows={2}
          required
          maxLength={280}
          placeholder="What does this mean, in plain language?"
          onChange={(e) => set({ ...term, definition: e.target.value })}
        />
      </label>
      <label>
        Example in your words
        <textarea
          value={term.example}
          required
          maxLength={360}
          rows={3}
          placeholder="Describe a situation where this term would help."
          onChange={(e) => set({ ...term, example: e.target.value })}
        />
      </label>
    </>
  )
}

export function Library({
  settings,
  packs,
  profile,
  save,
  notify,
  example,
  pack,
  select,
  creating,
  onCreate,
}: Props) {
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<Pack>()
  const [assign, setAssign] = useState(profile.style !== 'verbatim' && profile.vocabulary)
  const [inspect, setInspect] = useState<Entry>()
  const [edit, setEdit] = useState<Entry>()
  const [term, setTerm] = useState<Term>(empty)
  const [remove, setRemove] = useState<{ pack: Pack; term?: Term }>()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [adding, setAdding] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const current = packs.find((p) => p.id === pack)
  const owned = current && !isStarter(current.id)
  const query = keyOf(search)
  const entries = useMemo(
    () =>
      (current ? [current] : packs)
        .flatMap((p) => p.vocabulary.map((term) => ({ pack: p, term })))
        .filter(
          ({ pack, term }) =>
            !query ||
            keyOf(
              [pack.name, term.term, term.definition, term.example, ...(term.forms ?? [])].join(' ')
            ).includes(query)
        )
        .sort((a, b) => a.term.term.localeCompare(b.term.term)),
    [current, packs, query]
  )
  const close = () => {
    onCreate(false)
    setAdding(false)
    setEdit(undefined)
    setPreview(undefined)
    setName('')
    setDescription('')
    setTerm(empty)
    setError('')
  }
  const load = async (f: File) => {
    try {
      if (f.size > MAX_FILE) throw new Error('Choose a pack up to 256 KB.')
      const pack = decodePack(await f.text())
      if (packs.some((p) => p.id === pack.id || keyOf(p.name) === keyOf(pack.name)))
        throw new Error('A pack with this ID or name is already installed.')
      setError('')
      setPreview(pack)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t read the selected file.')
    }
  }
  const install = async (p: Pack) => {
    if (packs.some((existing) => existing.id === p.id || keyOf(existing.name) === keyOf(p.name))) {
      setError('Choose a different pack name.')
      return
    }
    const profiles = settings.profiles.map((v) =>
      v.id === profile.id && assign && v.style !== 'verbatim'
        ? { ...v, vocabulary: true, packIds: [...v.packIds, p.id] }
        : v
    )
    if (await save({ ...settings, installed: [...settings.installed, p], profiles })) {
      close()
      select(p.id)
      notify(p.name + ' is ready.')
    } else setError('Couldn’t install this pack. Check your library limits.')
  }
  const update = async (p: Pack, ts: Term[]) => {
    const version = p.version.split('.')
    version[2] = String(Number(version[2]) + 1)
    const next = decodePack(JSON.stringify({ ...p, version: version.join('.'), vocabulary: ts }))
    return save({ ...settings, installed: settings.installed.map((old) => (old.id === p.id ? next : old)) })
  }
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError('')
    try {
      if (creating)
        return await install(
          decodePack(
            JSON.stringify({
              schema: PACK_SCHEMA,
              id: crypto.randomUUID(),
              name,
              description,
              version: '1.0.0',
              vocabulary: [term],
            })
          )
        )
      const parent = edit?.pack ?? current
      if (!parent) return
      const terms = edit
        ? parent.vocabulary.map((t) => (t === edit.term ? term : t))
        : [...parent.vocabulary, term]
      if (await update(parent, terms)) {
        close()
        notify('Vocabulary updated.')
      } else setError('Couldn’t save this term. Check the library size.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check the new term.')
    }
  }
  const discard = async () => {
    if (!remove) return
    const { pack: p, term: t } = remove
    if (t && p.vocabulary.length > 1) {
      if (
        await update(
          p,
          p.vocabulary.filter((item) => item !== t)
        )
      )
        setRemove(undefined)
    } else if (
      await save({
        ...settings,
        installed: settings.installed.filter((item) => item.id !== p.id),
        profiles: settings.profiles.map((profile) => ({
          ...profile,
          packIds: profile.packIds.filter((id) => id !== p.id),
        })),
      })
    ) {
      setRemove(undefined)
      select('')
    }
  }
  const share = async (p: Pack) => {
    try {
      if (await window.gloss.exportPack(p.id)) notify('Exported ' + p.name + '.')
    } catch {
      notify('Couldn’t export the pack. Try a different folder.')
    }
  }
  const assignRow = profile.style !== 'verbatim' && (
    <div className="toggle-row">
      <span>Use with {profile.name}</span>
      <Toggle on={assign} label="Use with active profile" onChange={() => setAssign(!assign)} />
    </div>
  )
  const editing = adding || creating || edit
  const alert = error && (
    <p role="alert" className="error">
      {error}
    </p>
  )
  return (
    <div className="page library">
      <header className="page-head">
        <h1>Vocabulary</h1>
        <div className="row gap-8">
          <button className="secondary" onClick={() => file.current?.click()}>
            <Upload size={16} />
            Import pack
          </button>
          <input
            ref={file}
            type="file"
            hidden
            accept=".json,application/json"
            aria-label="Import pack file"
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) void load(f)
            }}
          />
          <button
            className="primary"
            onClick={() => {
              setError('')
              if (owned) setAdding(true)
              else onCreate(true)
            }}
          >
            <Plus size={16} />
            {owned ? 'Add term' : 'New pack'}
          </button>
        </div>
      </header>
      <div className="search-row">
        <label className="search">
          <Search size={17} />
          <input
            type="search"
            aria-label="Search vocabulary"
            placeholder="Search terms, meanings and examples"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button className="icon-btn small" aria-label="Clear search" onClick={() => setSearch('')}>
              <X size={14} />
            </button>
          )}
        </label>
        <label className="profile-picker pack-filter">
          <select aria-label="Filter domain pack" value={pack} onChange={(e) => select(e.target.value)}>
            <option value="">All domain packs</option>
            {packs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <ChevronDown size={15} />
        </label>
      </div>
      {!editing && !preview && alert}
      {current && (
        <div className="pack-info row between">
          <div>
            <h2 className="row gap-8">
              <PackIcon id={current.id} size={21} />
              {current.name}
            </h2>
            <p>{current.description}</p>
          </div>
          <div className="row gap-8">
            <button className="secondary" onClick={() => void share(current)}>
              <Download size={15} />
              Export
            </button>
            {owned && (
              <button
                className="icon-btn"
                title="Remove pack"
                aria-label="Remove pack"
                onClick={() => setRemove({ pack: current })}
              >
                <Trash2 size={16} />
              </button>
            )}
          </div>
        </div>
      )}
      <div className="choices-head">
        <span>
          {entries.length} {entries.length === 1 ? 'term' : 'terms'}
          {!current && !query ? ' in ' + packs.length + ' packs' : ''}
        </span>
        <span>{current ? 'Version ' + current.version : 'A–Z'}</span>
      </div>
      <div className="entries surface">
        {entries.map(({ pack: p, term: t }) => (
          <button className="entry" key={p.id + t.term} onClick={() => setInspect({ pack: p, term: t })}>
            <span className="entry-term">
              <strong>{t.term}</strong>
              <span className="category">
                <PackIcon id={p.id} size={14} />
                {p.name}
              </span>
            </span>
            <span className="definition">{t.definition}</span>
            <ArrowUpRight size={16} />
          </button>
        ))}
        {!entries.length && <p className="empty">No matching terms. Try fewer words or a different pack.</p>}
      </div>
      {inspect && (
        <Modal title={inspect.term.term} onClose={() => setInspect(undefined)}>
          <button
            className="category link"
            onClick={() => {
              select(inspect.pack.id)
              setInspect(undefined)
            }}
          >
            <PackIcon id={inspect.pack.id} />
            {inspect.pack.name}
          </button>
          <p className="meaning">{inspect.term.definition}</p>
          <h3>In your words</h3>
          <blockquote>{inspect.term.example}</blockquote>
          <footer className="actions">
            {!isStarter(inspect.pack.id) && (
              <>
                <button
                  className="icon-btn"
                  aria-label="Remove term"
                  title="Remove term"
                  onClick={() => {
                    setRemove(inspect)
                    setInspect(undefined)
                  }}
                >
                  <Trash2 size={16} />
                </button>
                <button
                  className="secondary"
                  onClick={() => {
                    setTerm(inspect.term)
                    setEdit(inspect)
                    setInspect(undefined)
                  }}
                >
                  <Pencil size={15} />
                  Edit
                </button>
              </>
            )}
            <button
              className="primary"
              onClick={() => {
                setInspect(undefined)
                example(inspect.term.example)
              }}
            >
              Try in studio
              <ArrowRight size={16} />
            </button>
          </footer>
        </Modal>
      )}
      {editing && (
        <Modal title={creating ? 'New domain pack' : edit ? 'Edit term' : 'Add term'} onClose={close}>
          <form className="stack" onSubmit={submit}>
            {creating && (
              <>
                <label>
                  Pack name
                  <input
                    required
                    value={name}
                    maxLength={48}
                    placeholder="e.g. Data science"
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <label>
                  Description
                  <input
                    required
                    value={description}
                    maxLength={180}
                    placeholder="When should these terms be used?"
                    onChange={(e) => setDescription(e.target.value)}
                  />
                </label>
                <h3>First term</h3>
              </>
            )}
            <TermFields term={term} set={setTerm} />
            {creating && assignRow}
            {alert}
            <footer className="actions">
              <button type="button" className="secondary" onClick={close}>
                Cancel
              </button>
              <button className="primary">{creating ? 'Create pack' : 'Save term'}</button>
            </footer>
          </form>
        </Modal>
      )}
      {preview && (
        <Modal title={'Import ' + preview.name + '?'} onClose={close} roomy>
          <p>{preview.description}</p>
          <div className="choices-head">
            {preview.vocabulary.length} terms · Version {preview.version}
          </div>
          <div className="review-list">
            {preview.vocabulary.map((t) => (
              <div key={t.term}>
                <strong>{t.term}</strong>
                <p>{t.definition}</p>
                <q>{t.example}</q>
              </div>
            ))}
          </div>
          {assignRow}
          {alert}
          <footer className="actions">
            <button className="secondary" onClick={close}>
              Cancel
            </button>
            <button className="primary" onClick={() => void install(preview)}>
              Install pack
            </button>
          </footer>
        </Modal>
      )}
      {remove && (
        <Modal
          title={'Remove ' + (remove.term?.term ?? remove.pack.name) + '?'}
          onClose={() => setRemove(undefined)}
        >
          <p>
            {remove.term && remove.pack.vocabulary.length > 1
              ? 'This term will be removed from ' + remove.pack.name + '.'
              : (remove.term ? 'This is the last term. ' : '') +
                'The pack will be removed from your library and voice profiles.'}
          </p>
          <footer className="actions">
            <button className="secondary" onClick={() => setRemove(undefined)}>
              Cancel
            </button>
            <button className="danger" onClick={() => void discard()}>
              Remove
            </button>
          </footer>
        </Modal>
      )}
    </div>
  )
}
