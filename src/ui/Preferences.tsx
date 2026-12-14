import { useState, useEffect, useRef, type FormEvent } from 'react'
import {
  Check,
  ChevronDown,
  Copy,
  Keyboard,
  Pencil,
  FileText,
  FolderOpen,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import { starter } from '../core/library'
import { defaultPillSeconds } from '../core/pill'
import { ModelPicker, Selection, Where } from './Providers'
import { connectionFor, type Connection, type Purpose } from '../core/providers'
import {
  BUNDLED,
  defaults,
  projectSchema,
  styleNames,
  styles,
  keyOf,
  type Profile,
  type Settings,
  type Project,
  type Pack,
  type Memory,
} from '../core/schema'
import { Modal, PackChoices, Toggle, type Save, type Notice } from './common'
import { languagesFor } from '../core/languages'
import { validateProfileBindings } from '../core/profiles'
import { Adaptation } from './Adaptation'
import './profiles.css'

const stock = defaults(starter).profiles
const notes: Record<Profile['style'], string> = {
  auto: 'Adapts to the active app and your words. Only agent prompts use project context and vocabulary.',
  prompt:
    'Turn a request into an agent prompt. Longer ideas get sections for goals, constraints, checks and open questions.',
  message: 'Keep your natural, conversational tone. Leave out project history.',
  social: 'Write in your voice, without adding hashtags or a sales pitch. Leave out project history.',
  polish: 'Remove filler and smooth out the sentences. Keep the original order and tone.',
  verbatim:
    'Keep the transcript exactly as heard. Skip rewriting, vocabulary, projects and screen selection.',
}
type Config = { settings: Settings; save: Save; notify: Notice }
type ProfileProps = Config & {
  connections: Connection[]
  manage: () => void
  profile: Profile
  packs: Pack[]
  choose: (id: string) => void
  keys: string
  shortcut: boolean
  models: string[]
  refresh: () => Promise<void>
}

const mac = window.gloss.platform === 'darwin'
const shortcutLabel = (accelerator: string) => (mac ? '⌃ ⌥ ' : 'Ctrl Alt ') + accelerator.slice(-1)
const external = (profile: Profile) =>
  typeof profile.speech !== 'string' || (profile.style !== 'verbatim' && typeof profile.model !== 'string')

function Bindings({
  settings,
  save,
  profile,
  connections,
  close,
}: Pick<ProfileProps, 'settings' | 'save' | 'profile' | 'connections'> & { close: () => void }) {
  const [apps, setApps] = useState(profile.apps?.join(', ') ?? '')
  const [accelerator, setAccelerator] = useState(profile.accelerator)
  const [recording, setRecording] = useState(false)
  const [error, setError] = useState('')
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const updated = {
      ...profile,
      accelerator,
      apps: mac
        ? apps
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : profile.apps,
    }
    const profiles = settings.profiles.map((p) => (p.id === profile.id ? updated : p))
    try {
      validateProfileBindings(profiles)
    } catch (err) {
      setError((err as Error).message)
      return
    }
    if (await save({ ...settings, profiles })) close()
    else setError('Couldn’t save these bindings. Check the shortcut and app names.')
  }
  return (
    <Modal title={mac ? 'Shortcuts & apps' : 'Profile shortcut'} onClose={close}>
      <form className="stack" onSubmit={submit}>
        <p>
          Use {profile.name} for one recording, even when another profile is active.{' '}
          {mac && 'A profile shortcut takes priority over app matching.'}
        </p>
        <div className="row gap-8 shortcut-capture">
          <kbd aria-live="polite">
            {mac ? '⌃ ⌥' : 'Ctrl Alt'} {accelerator?.slice(-1) ?? '–'}
          </kbd>
          <button
            type="button"
            className="secondary"
            data-recording-shortcut={recording || undefined}
            onClick={() => {
              setRecording(!recording)
              setError('')
            }}
            onBlur={() => setRecording(false)}
            onKeyDown={(e) => {
              if (!recording || e.key === 'Tab') return
              e.preventDefault()
              if (e.key === 'Escape') {
                setRecording(false)
                return
              }
              if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return
              const match = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(e.code)
              if (!match || e.shiftKey || e.metaKey || e.ctrlKey !== e.altKey) {
                setError(
                  e.code === 'Space'
                    ? 'Space is reserved for the global shortcut.'
                    : 'Press a single letter or digit.'
                )
                return
              }
              setAccelerator('Control+Alt+' + (match[1] ?? match[2]))
              setRecording(false)
              setError('')
            }}
          >
            {recording ? 'Press a letter or digit…' : 'Record shortcut'}
          </button>
          {accelerator && (
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setAccelerator(undefined)
                setError('')
              }}
            >
              Clear shortcut
            </button>
          )}
        </div>
        <p className="hint">
          Press just the last key. Gloss adds Control and {mac ? 'Option' : 'Alt'} for you. Escape cancels.
        </p>
        {mac && (
          <>
            <label>
              Associated apps
              <input
                placeholder="Notes, com.apple.mail"
                value={apps}
                onChange={(e) => setApps(e.target.value)}
              />
            </label>
            <p className="hint">
              Separate up to 16 exact app names or bundle IDs with commas. The global shortcut checks the
              bundle ID first, then the app name.
            </p>
          </>
        )}
        {!settings.shortcut && <p>Turn on Global shortcut to use these settings.</p>}
        {external(profile) && (
          <div>
            <p>
              Using this profile can send audio or text to an external provider automatically. Charges may
              apply.
            </p>
            <Where profile={profile} connections={connections} />
          </div>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <footer className="actions">
          <button type="button" className="secondary" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={recording}>
            Save bindings
          </button>
        </footer>
      </form>
    </Modal>
  )
}

export function Profiles({
  connections,
  manage,
  settings,
  profile,
  packs,
  save,
  notify,
  models,
  refresh,
  choose,
  keys,
  shortcut,
}: ProfileProps) {
  const [picker, setPicker] = useState<Purpose>()
  const [draft, setDraft] = useState<Profile>()
  const [bindings, setBindings] = useState(false)
  const activeButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    activeButton.current?.scrollIntoView({ block: 'nearest' })
  }, [profile.id])
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const current = draft ?? profile
  const editing = draft !== undefined && settings.profiles.some((p) => p.id === draft.id)
  const raw = current.style === 'verbatim'
  const custom = !stock.some((p) => p.id === current.id)
  const languages = languagesFor(current.speech)
  const patch = (changes: Partial<Profile>) => {
    if (changes.speech && !Object.hasOwn(languagesFor(changes.speech), current.language ?? 'en'))
      changes = { ...changes, language: 'en' }
    if (draft) {
      setDraft({ ...draft, ...changes })
      return
    }
    void save({
      ...settings,
      profiles: settings.profiles.map((p) => (p.id === profile.id ? { ...p, ...changes } : p)),
    })
  }
  function newProfile(duplicate = false) {
    setError('')
    setDraft({
      ...profile,
      id: crypto.randomUUID(),
      name: duplicate ? profile.name.slice(0, 43) + ' copy' : '',
      apps: undefined,
      accelerator: undefined,
      autoInsert: false,
      shareProject: false,
      ...(raw ? { style: 'prompt', vocabulary: true, packIds: packs.map((p) => p.id) } : {}),
    })
  }
  const create = async (e: FormEvent) => {
    e.preventDefault()
    if (!draft) return
    if (settings.profiles.some((p) => p.id !== draft.id && keyOf(p.name) === keyOf(draft.name))) {
      setError('Choose a different name.')
      return
    }
    if (
      await save({
        ...settings,
        active: draft.id,
        profiles: editing
          ? settings.profiles.map((p) => (p.id === draft.id ? draft : p))
          : [...settings.profiles, draft],
      })
    ) {
      setDraft(undefined)
      notify('Using ' + draft.name + '.')
    } else setError('Couldn’t save this profile. Check your name and profile limit.')
  }
  const fallback =
    settings.profiles.find((p) => p.id === 'automatic') ?? settings.profiles.find((p) => p.id !== profile.id)
  const remove = async () => {
    if (!fallback) return
    if (
      await save({
        ...settings,
        active: fallback.id,
        profiles: settings.profiles.filter((p) => p.id !== profile.id),
      })
    )
      setRemoving(false)
  }
  const fields = (
    <>
      <div className="split">
        <div className="selection-field">
          <span>Transcription model</span>
          <Selection
            model={current.speech}
            speech
            connections={connections}
            open={() => setPicker('speech')}
          />
        </div>
        {!raw && (
          <div className="model-control">
            <div className="selection-field">
              <span>Post-processing model</span>
              <Selection model={current.model} connections={connections} open={() => setPicker('rewrite')} />
            </div>
            <button
              type="button"
              title="Refresh local models"
              aria-label="Refresh local models"
              disabled={loading}
              className="icon-btn"
              onClick={async () => {
                setLoading(true)
                await refresh()
                setLoading(false)
              }}
            >
              <RefreshCw size={15} className={loading ? 'spin' : ''} />
            </button>
          </div>
        )}
      </div>
      <div className="split">
        <label>
          Spoken language
          <select value={current.language ?? 'en'} onChange={(e) => patch({ language: e.target.value })}>
            {Object.entries(languages).map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!raw &&
        typeof current.model === 'string' &&
        current.model !== BUNDLED &&
        !models.includes(current.model) && <p className="hint">Start Ollama or choose a different model.</p>}
      {[current.speech, ...(raw ? [] : [current.model])].some(
        (m) => typeof m !== 'string' && !connectionFor(m, connections)?.ready
      ) && <p className="error">Reconnect in Providers or choose a different model before dictating.</p>}
      <Where profile={current} connections={connections} />
      {!raw && typeof current.model !== 'string' && ['prompt', 'auto'].includes(current.style) && (
        <div className="toggle-row share-notes">
          <div>
            <h3>Share project context with the writing model</h3>
            <p>
              Include the matched project brief and up to two relevant saved excerpts. This applies to agent
              prompts only.
            </p>
          </div>
          <Toggle
            label="Share project context"
            on={!!current.shareProject}
            onChange={() => patch({ shareProject: !current.shareProject })}
          />
        </div>
      )}
      {!draft && (
        <div className="hint">
          Use local models or{' '}
          <button className="link" onClick={manage}>
            connect a provider
          </button>
          .
        </div>
      )}
    </>
  )
  return (
    <div className="page preferences">
      <header className="page-head">
        <h1>Voice profiles</h1>
        <button className="primary" disabled={settings.profiles.length >= 32} onClick={() => newProfile()}>
          <Plus size={16} />
          New profile
        </button>
      </header>
      <div className="profile-list" role="group" aria-label="Voice profiles">
        {settings.profiles.map((p) => (
          <button
            key={p.id}
            aria-label={p.name}
            ref={profile.id === p.id ? activeButton : undefined}
            aria-pressed={profile.id === p.id}
            onClick={() => choose(p.id)}
          >
            <span>{p.name}</span>
            {external(p) && <small>Cloud</small>}
            {p.accelerator && <kbd>{shortcutLabel(p.accelerator)}</kbd>}
            {profile.id === p.id && <Check size={16} aria-hidden />}
          </button>
        ))}
      </div>
      <div className="surface pane">
        <div className="row between profile-title">
          <h2>{profile.name}</h2>
          <div className="row gap-8">
            {custom && (
              <button
                className="ghost small"
                onClick={() => {
                  setError('')
                  setDraft(profile)
                }}
              >
                <Pencil size={15} />
                Edit profile
              </button>
            )}
            {profile.style !== 'verbatim' && (
              <button
                className="ghost small"
                disabled={settings.profiles.length >= 32}
                onClick={() => newProfile(true)}
              >
                <Copy size={15} />
                Duplicate
              </button>
            )}
            {custom && (
              <button
                className="ghost small"
                disabled={settings.profiles.length === 1}
                onClick={() => setRemoving(true)}
              >
                <Trash2 size={15} />
                Remove profile
              </button>
            )}
          </div>
        </div>
        <p className="profile-notes">{notes[profile.style]}</p>
        {!draft && fields}
      </div>
      {!draft && (
        <section className="surface pane profile-options">
          <div className="toggle-row">
            <div>
              <h3>Use this profile from other apps</h3>
              <p>
                {!settings.shortcut
                  ? 'Global shortcuts are off.'
                  : [
                      profile.accelerator && shortcutLabel(profile.accelerator),
                      ...(mac ? (profile.apps ?? []) : []),
                    ]
                      .filter(Boolean)
                      .join(' · ') || 'Uses the global shortcut when active.'}
              </p>
              {external(profile) && (profile.accelerator || !!profile.apps?.length) && (
                <p>Using this profile can send audio or text to external providers automatically.</p>
              )}
            </div>
            <button className="secondary" onClick={() => setBindings(true)}>
              <Keyboard size={16} />
              {mac ? 'Set shortcuts & apps' : 'Set shortcut'}
            </button>
          </div>
          <div className="toggle-row">
            <div>
              <h3>Live text</h3>
              <p>Preview words on this device while you speak. The final transcript may change.</p>
            </div>
            <Toggle
              label="Live text"
              on={profile.live !== false}
              onChange={() => patch({ live: profile.live === false })}
            />
          </div>
          {!raw && (
            <div className="toggle-row">
              <div>
                <h3>Auto-capitalize</h3>
                <p>Capitalize the opening word when copying or inserting a draft.</p>
              </div>
              <Toggle
                label="Auto-capitalize"
                on={!!profile.capitalize}
                onChange={() => patch({ capitalize: !profile.capitalize })}
              />
            </div>
          )}
          <div className="toggle-row">
            <div>
              <h3>{mac ? 'Automatic insertion' : 'Copy automatically'}</h3>
              <p>
                {mac
                  ? 'Allow Gloss in Accessibility and keep the same text field focused. Web editors use the clipboard. If the field changes, Gloss only copies the draft.'
                  : 'Copy finished shortcut dictations to the clipboard. Paste when you’re ready.'}
              </p>
            </div>
            <Toggle
              label={mac ? 'Automatic insertion' : 'Copy automatically'}
              on={!!profile.autoInsert}
              onChange={() => patch({ autoInsert: !profile.autoInsert })}
            />
          </div>
        </section>
      )}
      {bindings && (
        <Bindings {...{ settings, save, profile, connections }} close={() => setBindings(false)} />
      )}
      {!raw && !draft && (
        <div className="surface pane">
          <PackChoices profile={profile} packs={packs} change={patch} />
        </div>
      )}
      <section className="surface pane profile-options" aria-label="Desktop settings">
        <div className="toggle-row">
          <div>
            <h3>{mac ? 'Start in the menu bar' : 'Start in the system tray'}</h3>
            <p>Keep Studio hidden on launch. Open it from the Gloss menu at any time.</p>
          </div>
          <Toggle
            label={mac ? 'Start in the menu bar' : 'Start in the system tray'}
            on={settings.startInTray ?? window.gloss.platform !== 'linux'}
            onChange={() =>
              void save({
                ...settings,
                startInTray: !(settings.startInTray ?? window.gloss.platform !== 'linux'),
              })
            }
          />
        </div>
        <div className="toggle-row">
          <div>
            <h3>Hide the finished pill</h3>
            <p>The timer pauses while your pointer is on or near the pill.</p>
          </div>
          <select
            className="pill-delay"
            aria-label="Hide the finished pill"
            value={settings.pillSeconds ?? defaultPillSeconds}
            onChange={(e) => void save({ ...settings, pillSeconds: Number(e.target.value) })}
          >
            {[3, 5, 10, 15, 30, 60, 0].map((value) => (
              <option key={value} value={value}>
                {value ? value + ' seconds' : 'Manually'}
              </option>
            ))}
          </select>
        </div>
        <div className="toggle-row">
          <div>
            <h3>
              Dictate from other apps <kbd>{keys}</kbd>
            </h3>
            <p>
              {settings.shortcut && !shortcut
                ? 'The shortcut is in use or unavailable. You can still record in Prompt studio.'
                : 'Press once to start and again to finish. ' +
                  (mac
                    ? 'Gloss checks the app name and bundle ID when you start. Turn this off to disable all dictation shortcuts.'
                    : 'Turn this off to disable all dictation shortcuts.')}
            </p>
          </div>
          <Toggle
            label="Global shortcut"
            on={settings.shortcut}
            onChange={() => void save({ ...settings, shortcut: !settings.shortcut })}
          />
        </div>
      </section>
      {draft && (
        <Modal
          title={editing ? 'Edit voice profile' : 'New voice profile'}
          onClose={() => setDraft(undefined)}
          roomy
        >
          <form className="stack" onSubmit={create}>
            <div className="split">
              <label>
                Profile name
                <input
                  required
                  maxLength={48}
                  placeholder="e.g. Work notes"
                  value={draft.name}
                  onChange={(e) => patch({ name: e.target.value })}
                />
              </label>
              <label>
                Output style
                <select
                  value={draft.style}
                  onChange={(e) => patch({ style: e.target.value as Profile['style'], shareProject: false })}
                >
                  {styles
                    .filter((s) => s !== 'verbatim')
                    .map((s) => (
                      <option key={s} value={s}>
                        {styleNames[s]}
                      </option>
                    ))}
                </select>
              </label>
            </div>
            <p className="hint">{notes[draft.style]}</p>
            {fields}
            <PackChoices profile={draft} packs={packs} change={patch} />
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <footer className="actions">
              <button type="button" className="secondary" onClick={() => setDraft(undefined)}>
                Cancel
              </button>
              <button className="primary">{editing ? 'Save profile' : 'Create & use'}</button>
            </footer>
          </form>
        </Modal>
      )}
      {picker && (
        <ModelPicker
          profile={current}
          patch={patch}
          connections={connections}
          local={models}
          purpose={picker}
          close={() => setPicker(undefined)}
          manage={draft ? undefined : manage}
        />
      )}
      {removing && (
        <Modal title={'Remove ' + profile.name + '?'} onClose={() => setRemoving(false)}>
          <p>
            Gloss will switch to {fallback?.name} and clear this profile’s shortcuts and apps. Your packs and
            projects will stay in place.
          </p>
          <footer className="actions">
            <button className="secondary" onClick={() => setRemoving(false)}>
              Cancel
            </button>
            <button className="danger" onClick={() => void remove()}>
              Remove profile
            </button>
          </footer>
        </Modal>
      )}
    </div>
  )
}

export function ProjectPicker({
  settings,
  select,
  disabled,
}: {
  settings: Settings
  select: (v: string) => void
  disabled?: boolean
}) {
  return (
    <label className="project-picker">
      <FolderOpen size={15} />
      <select
        aria-label="Project context"
        value={settings.project}
        disabled={disabled}
        onChange={(e) => select(e.target.value)}
      >
        <option value="auto">Auto-detect project</option>
        <option value="none">No project</option>
        {settings.projects.map((p) => (
          <option value={p.id} key={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <ChevronDown size={14} />
    </label>
  )
}

function ProjectForm({
  settings,
  save,
  initial,
  close,
  notify,
}: { initial: Project; close: () => void } & Config) {
  const [value, set] = useState(initial)
  const [aliases, setAliases] = useState(initial.aliases.join(', '))
  const [error, setError] = useState('')
  const [current, setCurrent] = useState<string | null>(null)
  const [selection, setSelection] = useState<{ path: string; token: string }>()
  const wiki = selection?.path ?? current
  const file = useRef<HTMLInputElement>(null)
  const existing = settings.projects.some((p) => p.id === initial.id)
  useEffect(() => {
    void window.gloss
      .wikiPath()
      .then(setCurrent)
      .catch(() => {})
  }, [])
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const valid = projectSchema.safeParse({
      ...value,
      aliases: aliases
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    })
    if (!valid.success) {
      setError('Enter a name and up to 10 short aliases in plain text.')
      return
    }
    const project = valid.data
    if (settings.projects.some((p) => p.id !== project.id && keyOf(p.name) === keyOf(project.name))) {
      setError('Choose another project name.')
      return
    }
    if (project.wiki && !wiki) {
      setError('Choose a wiki folder or turn off filing.')
      return
    }
    if (
      await save(
        {
          ...settings,
          projects: existing
            ? settings.projects.map((p) => (p.id === project.id ? project : p))
            : [...settings.projects, project],
        },
        project.wiki ? selection?.token : undefined
      )
    ) {
      close()
      notify(project.name + ' saved.')
    } else setError('Couldn’t save this project. Check your settings.')
  }
  const chooseWiki = async () => {
    try {
      const choice = await window.gloss.chooseWiki()
      if (choice) setSelection(choice)
    } catch {
      setError('Couldn’t connect the wiki. Choose a folder you can write to.')
    }
  }
  return (
    <Modal title={existing ? 'Edit project' : 'New project'} onClose={close} roomy>
      <form className="stack" onSubmit={submit}>
        <div className="split">
          <label>
            Project name
            <input
              required
              maxLength={64}
              placeholder="e.g. Atlas"
              value={value.name}
              onChange={(e) => set({ ...value, name: e.target.value })}
            />
          </label>
          <label>
            Other names
            <input
              placeholder="Separate names with commas"
              value={aliases}
              onChange={(e) => setAliases(e.target.value)}
            />
          </label>
        </div>
        <label>
          Project context
          <textarea
            rows={5}
            maxLength={6000}
            value={value.brief}
            onChange={(e) => set({ ...value, brief: e.target.value })}
            placeholder="Add key facts, names and terms the model should know. Leave out passwords and personal details."
          />
        </label>
        <div className="row between hint">
          <button className="ghost small" type="button" onClick={() => file.current?.click()}>
            <FileText size={14} />
            Add text from a file
          </button>
          <input
            type="file"
            hidden
            accept=".txt,.md"
            ref={file}
            onChange={async (e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (!f) return
              if (f.size > 24000) {
                setError('Choose a smaller note or paste the important parts.')
                return
              }
              try {
                const brief = [value.brief, (await f.text()).trim()].filter(Boolean).join('\n\n')
                if (brief.length > 6000 || brief.includes('\0')) {
                  setError('Use a plain text note that fits within 6,000 characters.')
                  return
                }
                set({ ...value, brief })
                setError('')
              } catch {
                setError('Couldn’t read that file. Paste a short note instead.')
              }
            }}
          />
          <span>{value.brief.length.toLocaleString()} / 6,000</span>
        </div>
        <div className="toggle-row">
          <div>
            <h3>Remember copied prompts</h3>
            <p>
              Keep the last 32 excerpts locally in plain text. Gloss can recall up to two relevant excerpts
              when you dictate about this project.
            </p>
          </div>
          <Toggle
            label="Remember copied prompts"
            on={value.remember}
            onChange={() => set({ ...value, remember: !value.remember })}
          />
        </div>
        <div className="toggle-row">
          <div>
            <h3>File copied prompts in my wiki</h3>
            <p>
              Create a Markdown note per copied draft under projects/gloss/inbox. Synced folders may share
              these notes.
            </p>
          </div>
          <Toggle
            label="File copied prompts in my wiki"
            on={value.wiki}
            onChange={() => set({ ...value, wiki: !value.wiki })}
          />
        </div>
        {value.wiki && (
          <div className="folder">
            <p>{wiki ?? 'Choose a wiki root. All projects with filing enabled share this location.'}</p>
            {selection && (
              <p>Saving this project changes the folder for all projects with wiki filing enabled.</p>
            )}
            <button type="button" className="secondary" onClick={() => void chooseWiki()}>
              <FolderOpen size={16} />
              {wiki ? 'Change folder for all projects' : 'Choose wiki folder'}
            </button>
          </div>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <footer className="actions">
          <button className="secondary" type="button" onClick={close}>
            Cancel
          </button>
          <button className="primary">
            <Check size={15} />
            Save project
          </button>
        </footer>
      </form>
    </Modal>
  )
}

export function Projects({ settings, save, notify, revision }: Config & { revision: string }) {
  const [draft, setDraft] = useState<Project>()
  const [review, setReview] = useState<string>()
  const [remove, setRemove] = useState<{ project: Project; memory?: Memory }>()
  const selected = settings.projects.find((p) => p.id === review)
  const newProject = () =>
    setDraft({
      id: crypto.randomUUID(),
      name: '',
      aliases: [],
      brief: '',
      remember: false,
      wiki: false,
      history: [],
    })
  const discard = async () => {
    if (!remove) return
    const { project: p, memory: m } = remove
    const projects = m
      ? settings.projects.map((v) =>
          v.id === p.id ? { ...v, history: v.history.filter((h) => h.id !== m.id) } : v
        )
      : settings.projects.filter((v) => v.id !== p.id)
    if (
      await save({
        ...settings,
        projects,
        project: !m && settings.project === p.id ? 'auto' : settings.project,
      })
    )
      setRemove(undefined)
  }
  return (
    <div className="page preferences">
      <header className="page-head">
        <h1>Projects & memory</h1>
        <button className="primary" disabled={settings.projects.length >= 24} onClick={newProject}>
          <Plus size={16} />
          New project
        </button>
      </header>
      <section className="surface pane">
        <div className="row between">
          <h2>Project context</h2>
          <ProjectPicker settings={settings} select={(project) => void save({ ...settings, project })} />
        </div>
        <p className="profile-notes">
          Automatic matching looks for a single project name or alias of at least three characters in your
          words. Select a project to keep using it across prompts. Messages and social posts stay separate.
        </p>
      </section>
      <Adaptation
        revision={revision}
        profile={settings.profiles.find((p) => p.id === settings.active)!}
        automatic={settings.project === 'auto'}
      />
      {!settings.projects.length && (
        <section className="empty-project">
          <FolderOpen size={34} strokeWidth={1.45} />
          <h2>Add a project brief</h2>
          <p>Set your own aliases and terminology, save prompts you copy, or file them in your wiki.</p>
          <button className="secondary" onClick={newProject}>
            Add your first project
            <Plus size={15} />
          </button>
        </section>
      )}
      {settings.projects.map((p) => (
        <section key={p.id} className="surface pane">
          <header className="row between">
            <h2>{p.name}</h2>
            <div className="row gap-8">
              <button className="secondary" onClick={() => setDraft(p)}>
                Edit project
              </button>
              <button
                className="icon-btn"
                title="Remove project"
                aria-label={'Remove ' + p.name}
                onClick={() => setRemove({ project: p })}
              >
                <Trash2 size={16} />
              </button>
            </div>
          </header>
          {p.brief && <p className="brief">{p.brief}</p>}
          <div className="row between project-status">
            <span>
              {p.remember ? 'Memory on' : 'Memory off'} · {p.wiki ? 'Wiki filing on' : 'Wiki filing off'}
            </span>
            <button className="link" disabled={!p.history.length} onClick={() => setReview(p.id)}>
              {p.history.length} saved {p.history.length === 1 ? 'excerpt' : 'excerpts'}
            </button>
          </div>
        </section>
      ))}
      {draft && (
        <ProjectForm initial={draft} {...{ settings, save, notify }} close={() => setDraft(undefined)} />
      )}
      {selected && (
        <Modal title={selected.name + ' memory'} onClose={() => setReview(undefined)} roomy>
          {!selected.history.length && <p>No excerpts left.</p>}
          {selected.history.map((m) => (
            <section className="memory" key={m.id}>
              <div className="row between">
                <small>{new Date(m.created).toLocaleString()}</small>
                <button className="ghost small" onClick={() => setRemove({ project: selected, memory: m })}>
                  <Trash2 size={15} />
                  Forget
                </button>
              </div>
              <p>{m.excerpt}</p>
            </section>
          ))}
        </Modal>
      )}
      {remove && (
        <Modal
          title={remove.memory ? 'Forget this excerpt?' : 'Remove ' + remove.project.name + '?'}
          onClose={() => setRemove(undefined)}
        >
          <p>
            {remove.memory
              ? 'Gloss will forget this excerpt.'
              : 'Gloss will forget the project brief and all its saved excerpts.'}{' '}
            Existing wiki notes stay in place.
          </p>
          <footer className="actions">
            <button className="secondary" onClick={() => setRemove(undefined)}>
              Cancel
            </button>
            <button className="danger" onClick={() => void discard()}>
              {remove.memory ? 'Forget' : 'Remove project'}
            </button>
          </footer>
        </Modal>
      )}
    </div>
  )
}
