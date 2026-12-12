import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  AudioLines,
  BookOpen,
  Cloud,
  FolderClosed,
  LockKeyhole,
  History,
  Cable,
  Plus,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import type { ShortcutGrant } from '../core/recording'
import { starter } from '../core/library'
import { memoryFor, resolveContext, sensitive } from '../core/context'
import { validateSettings, type Settings, type Profile, type Rewrite, type Destination } from '../core/schema'
import { Mark, Modal, PackIcon, type Save } from './common'
import { Providers, useCatalog } from './Providers'
import { Dictations } from './Dictations'
import { Library } from './Library'
import { Studio } from './Studio'
import { Profiles, Projects } from './Preferences'
import { useStudio } from './useStudio'
import '@fontsource-variable/inter'
import '@fontsource-variable/source-serif-4'
import './style.css'
import './providers.css'

const links = [
  { key: 'studio', title: 'Prompt studio', icon: AudioLines },
  { key: 'dictations', title: 'Dictations', icon: History },
  { key: 'library', title: 'Vocabulary', icon: BookOpen },
  { key: 'profiles', title: 'Voice profiles', icon: SlidersHorizontal },
  { key: 'projects', title: 'Projects & memory', icon: FolderClosed },
  { key: 'providers', title: 'Providers', icon: Cable },
] as const
type Page = (typeof links)[number]['key']
const keys = window.gloss.platform === 'darwin' ? '⌃ ⌥ Space' : 'Ctrl Alt Space'

function App({
  initial,
  readable,
  initialRevision,
}: {
  initial: Settings
  readable: boolean
  initialRevision: string
}) {
  const providerData = useCatalog()
  const connections = providerData.catalog.connections
  const [settings, setSettings] = useState(initial)
  const [revision, setRevision] = useState(initialRevision)
  const latest = useRef(initialRevision)
  const [saveFailed, setSaveFailed] = useState(false)
  const saved = useRef({ settings: initial, revision: initialRevision })
  const [page, setPage] = useState<Page>('studio')
  const [pack, setPack] = useState('')
  const [creating, setCreating] = useState(false)
  const [notice, setNotice] = useState('')
  const [shortcut, setShortcut] = useState(false)
  const [models, setModels] = useState<string[]>([])
  const [request, setRequest] = useState<{ example?: string; app?: Destination; grant?: ShortcutGrant }>()
  const [editing, setEditing] = useState(false)
  const notification = useRef<number | undefined>(undefined)
  const workspace = useRef<HTMLElement>(null)
  const [lastAccepted, setLastAccepted] = useState<Rewrite>()
  const selected = settings.profiles.find((p) => p.id === settings.active)!
  const studio = useStudio(selected, revision, settings.microphone)
  const profile = studio.busy ? studio.recordingProfile : selected
  const cloud =
    typeof profile.speech !== 'string' || (profile.style !== 'verbatim' && typeof profile.model !== 'string')
  const packs = [...starter, ...settings.installed]
  const notify = (message: string) => {
    clearTimeout(notification.current)
    setNotice(message)
    notification.current = window.setTimeout(() => setNotice(''), 5200)
  }
  const refresh = () =>
    window.gloss
      .models()
      .then(setModels)
      .catch(() => setModels([]))
  useEffect(() => {
    void refresh()
    return () => clearTimeout(notification.current)
  }, [])
  useEffect(() => {
    void window.gloss.shortcutReady().then(setShortcut)
  }, [settings.shortcut])
  useEffect(() => {
    workspace.current?.scrollTo(0, 0)
  }, [page, pack])
  const navigate = (dest: Page, id = '', create = false) => {
    setPage(dest)
    setPack(id)
    setCreating(create)
  }
  const save: Save = async (candidate, wikiToken) => {
    try {
      const valid = validateSettings(candidate, starter)
      // Switch immediately, before the next input or shortcut. The main
      // process serializes writes and waits for them before starting a job.
      const change = (latest.current = crypto.randomUUID())
      setSettings(valid)
      setRevision(change)
      if (!(await window.gloss.save(valid, change, wikiToken).catch(() => false))) {
        if (latest.current === change) {
          latest.current = saved.current.revision
          setRevision(latest.current)
          setSettings(saved.current.settings)
          setSaveFailed(true)
        }
        notify('The change couldn’t be saved. Your previous settings are displayed.')
        return false
      }
      saved.current = { settings: valid, revision: change }
      if (latest.current === change) setSaveFailed(false)
      if (latest.current === change) {
        void window.gloss.shortcutReady().then(setShortcut)
        void window.gloss.unavailableShortcuts().then((keys) => {
          if (keys.length && latest.current === change)
            notify('Shortcut unavailable. Choose a different key for ' + keys.join(', ') + '.')
        })
      }
      return true
    } catch (e) {
      notify(
        e instanceof Error && e.name !== 'ZodError'
          ? e.message
          : 'Check the names, field lengths and number of entries.'
      )
      return false
    }
  }
  const choose = (active: string) => {
    void save({ ...settings, active })
  }
  const changeProfile = (patch: Partial<Profile>) => {
    void save({
      ...settings,
      profiles: settings.profiles.map((p) => (p.id === profile.id ? { ...p, ...patch } : p)),
    })
  }
  const runExample = (text: string) => {
    navigate('studio')
    studio.change(text, true)
    void studio.run(text, undefined, null)
  }
  const example = (text: string) => {
    if (studio.text.trim()) {
      setRequest({ example: text })
      return
    }
    runExample(text)
  }
  const accept = async (result: Rewrite) => {
    if (lastAccepted === result) return
    setLastAccepted(result)
    const project = settings.projects.find((p) => p.id === result.route?.projectId)
    if (!project || (!project.remember && !project.wiki) || result.route?.style !== 'prompt') return
    if (
      result.revision !== latest.current ||
      revision !== latest.current ||
      resolveContext(studio.text, profile, settings.projects, settings.project, studio.destination).route
        .projectId !== project.id
    ) {
      notify('Skipped memory and wiki because settings changed. Refine again to use the current project.')
      return
    }
    const entry = sensitive(studio.text) ? undefined : memoryFor(result.text)
    if (!entry) {
      notify('Skipped memory and wiki because this transcript or draft may contain private information.')
      return
    }
    // Check the original revision before a history save advances it.
    const note = project.wiki
      ? window.gloss.fileNote(project.id, result.text, revision).catch(() => false)
      : undefined
    const status = []
    if (project.remember) {
      const history = [entry, ...project.history.filter((h) => h.excerpt !== entry.excerpt)].slice(0, 32)
      const ok = await save({
        ...settings,
        projects: settings.projects.map((p) => (p === project ? { ...p, history } : p)),
      })
      status.push(ok ? 'Saved to ' + project.name : 'Memory couldn’t be saved')
    }
    if (note) {
      const ok = await note
      status.push(
        ok ? 'Filed in wiki inbox' : 'Couldn’t file in the wiki. Check the folder in Projects & memory.'
      )
    }
    notify(status.join(' · '))
  }
  const beginShortcut = (app?: Destination, grant?: ShortcutGrant) => {
    const matched = grant ? settings.profiles.find((p) => p.id === grant.profileId) : selected
    if (!matched || (grant && grant.revision !== latest.current)) {
      if (grant) window.gloss.endShortcut(grant.id, true)
      if (app?.token) window.gloss.releaseTarget(app.token)
      notify('Your settings changed. Start recording again.')
      return
    }
    void studio.record(app, true, matched, grant)
  }
  useEffect(() =>
    window.gloss.onShortcut((app, grant) => {
      if (
        document.querySelector('dialog[open],[data-recording-shortcut]') ||
        editing ||
        saveFailed ||
        studio.busy
      ) {
        if (app?.token) window.gloss.releaseTarget(app.token)
        if (grant) window.gloss.endShortcut(grant.id, !studio.busy)
        if (studio.isRecording) void studio.record()
        return
      }
      navigate('studio')
      if (studio.text.trim() && (!studio.result || lastAccepted !== studio.result)) {
        setRequest({ app, grant })
        window.gloss.reveal()
        return
      }
      beginShortcut(app, grant)
    })
  )
  const dismissRequest = () => {
    if (request?.app?.token) window.gloss.releaseTarget(request.app.token)
    if (request?.grant) window.gloss.endShortcut(request.grant.id, false)
    setRequest(undefined)
  }
  const protect =
    studio.busy || editing || (!!studio.text.trim() && (!studio.result || studio.result !== lastAccepted))
  useEffect(() => {
    window.gloss.protectDraft(protect)
  }, [protect])
  useEffect(() => {
    if (studio.result?.inserted) setLastAccepted(studio.result)
    else if (lastAccepted && lastAccepted !== studio.result) setLastAccepted(undefined)
  }, [studio.result, lastAccepted])
  const blocked = studio.busy || editing
  const target = studio.result?.route?.projectId
  const filing =
    target && studio.result !== lastAccepted && studio.result?.revision === revision
      ? settings.projects.find((item) => item.id === target && (item.remember || item.wiki))
      : undefined
  return (
    <div className="shell">
      <div className="drag" aria-hidden />
      <aside>
        <div className="brand">
          <Mark />
          Gloss
        </div>
        <nav aria-label="Workspace">
          {links.map(({ key, title, icon: Icon }) => (
            <button
              key={key}
              disabled={blocked && page !== key}
              aria-current={page === key && !pack ? 'page' : undefined}
              onClick={() => navigate(key)}
            >
              <Icon size={18} />
              <span>{title}</span>
            </button>
          ))}
        </nav>
        <div className="pack-nav-head row between">
          <h3>Domain packs</h3>
          <button
            className="icon-btn small"
            disabled={blocked}
            onClick={() => navigate('library', '', true)}
            aria-label="Create a domain pack"
            title="New domain pack"
          >
            <Plus size={16} />
          </button>
        </div>
        <nav className="pack-nav" aria-label="Domain packs">
          {packs.map((p) => (
            <button
              key={p.id}
              title={p.name}
              disabled={blocked}
              aria-current={page === 'library' && pack === p.id ? 'page' : undefined}
              onClick={() => navigate('library', p.id)}
            >
              <PackIcon id={p.id} />
              <span>{p.name}</span>
              <small>{p.vocabulary.length}</small>
            </button>
          ))}
        </nav>
        <div className="device">
          <div className="row gap-8">
            {cloud ? (
              <>
                <Cloud size={15} />
                External provider
              </>
            ) : (
              <>
                <LockKeyhole size={15} />
                On this device
              </>
            )}
          </div>
          <button className="shortcut" disabled={blocked} onClick={() => navigate('profiles')}>
            {shortcut ? (
              <>
                <kbd>{keys}</kbd> to dictate
              </>
            ) : settings.shortcut ? (
              'Shortcut unavailable'
            ) : (
              'Shortcut off'
            )}
          </button>
        </div>
      </aside>
      <main ref={workspace}>
        {!readable && (
          <p role="alert" className="error">
            Settings couldn’t be read. Your saved file is unchanged. Changes here won’t persist.
          </p>
        )}
        {saveFailed && (
          <p role="alert" className="error">
            Dictation and rewriting are paused. Check the displayed settings before resuming.{' '}
            <button className="link" onClick={() => void save(settings)}>
              Save and resume
            </button>
          </p>
        )}
        {page === 'studio' && (
          <Studio
            {...{
              filing,
              editing,
              saveFailed,
              connections,
              studio,
              settings,
              profile,
              packs,
              choose,
              changeProfile,
              setEditing,
            }}
            setMicrophone={(microphone) => void save({ ...settings, microphone })}
            setProject={(project) => void save({ ...settings, project })}
            accept={accept}
            editProfile={() => navigate('profiles')}
            onExample={example}
          />
        )}
        {page === 'dictations' && <Dictations notify={notify} />}
        {page === 'library' && (
          <Library
            key={pack}
            {...{ settings, packs, profile, save, notify, example, pack, creating }}
            select={(id) => navigate('library', id)}
            onCreate={setCreating}
          />
        )}
        {page === 'profiles' && (
          <Profiles
            manage={() => navigate('providers')}
            {...{
              connections,
              settings,
              profile,
              packs,
              save,
              models,
              refresh,
              choose,
              notify,
              shortcut,
              keys,
            }}
          />
        )}
        {page === 'providers' && (
          <Providers {...providerData} {...{ settings, notify }} profiles={() => navigate('profiles')} />
        )}
        {page === 'projects' && <Projects {...{ settings, save, notify }} />}
      </main>
      {notice && (
        <div className="notice" role="status">
          {notice}
          <button className="icon-btn small" onClick={() => setNotice('')} aria-label="Dismiss">
            <X size={15} />
          </button>
        </div>
      )}
      {request && (
        <Modal title="Start a new prompt?" onClose={dismissRequest}>
          <p>This replaces your current transcript and draft. Copy anything you want to keep first.</p>
          <footer className="actions">
            <button className="secondary" onClick={dismissRequest}>
              Keep working
            </button>
            <button
              className="primary"
              onClick={() => {
                setRequest(undefined)
                if (request.example) runExample(request.example)
                else beginShortcut(request.app, request.grant)
              }}
            >
              {request.example ? 'Use example' : 'Start recording'}
            </button>
          </footer>
        </Modal>
      )}
    </div>
  )
}
const root = createRoot(document.getElementById('root')!)
window.gloss
  .load()
  .then(({ settings, readable, revision }) =>
    root.render(<App initial={settings} initialRevision={revision} readable={readable} />)
  )
  .catch(() =>
    root.render(<p className="error">Gloss couldn’t start. Reopen the desktop app to try again.</p>)
  )
