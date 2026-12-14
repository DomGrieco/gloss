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
import { starter } from '../core/library'
import { historyOrigin } from '../core/history'
import { memoryFor, resolveContext, sensitive } from '../core/context'
import { validateSettings, type Settings, type Profile, type Rewrite } from '../core/schema'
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
type StudioRequest = { kind: 'example'; text: string } | { kind: 'dictation'; text: string; app?: string }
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
  const [request, setRequest] = useState<StudioRequest>()
  const [editing, setEditing] = useState(false)
  const notification = useRef<number | undefined>(undefined)
  const workspace = useRef<HTMLElement>(null)
  const [lastAccepted, setLastAccepted] = useState<Rewrite>()
  const selected = settings.profiles.find((p) => p.id === settings.active)!
  const studio = useStudio(selected, revision, settings.microphone)
  const profile = page === 'studio' && studio.busy ? studio.recordingProfile : selected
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
    if (studio.busy) {
      notify('Finish this dictation before changing settings.')
      return false
    }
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
  const changeProfile = (patch: Partial<Profile>, profileId = selected.id) => {
    return save({
      ...settings,
      profiles: settings.profiles.map((p) => (p.id === profileId ? { ...p, ...patch } : p)),
    })
  }
  const loadStudio = (next: StudioRequest) => {
    if (studio.busy || editing) return
    setRequest(undefined)
    navigate('studio')
    studio.change(next.text, next.kind === 'dictation' ? historyOrigin(next.app) : null)
    // A recovered transcript may have been recorded with a different
    // provider or in another app. Only Refine can send it again.
    if (next.kind === 'example') void studio.run(next.text, undefined, null)
  }
  const requestStudio = (next: StudioRequest) => {
    if (studio.text.trim()) setRequest(next)
    else loadStudio(next)
  }
  const example = (text: string) => requestStudio({ kind: 'example', text })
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
  useEffect(() =>
    window.gloss.onNavigate((dest) => {
      if (!editing && !document.querySelector('dialog[open]') && (!studio.busy || dest === 'studio'))
        navigate(dest)
    })
  )
  useEffect(() =>
    window.gloss.onShortcut((app, grant) => {
      const matched = grant ? settings.profiles.find((p) => p.id === grant.profileId) : selected
      const valid = !!matched && (!grant || grant.revision === latest.current)
      if (!valid || document.querySelector('[data-recording-shortcut]') || saveFailed || studio.busy) {
        if (app?.token) window.gloss.releaseTarget(app.token)
        if (grant) window.gloss.endShortcut(grant.id, !valid || saveFailed ? 'settings' : 'cancel')
        if (studio.isRecording) void studio.record()
        return
      }
      void studio.record(app, true, matched, grant, editing || !!document.querySelector('dialog[open]'))
    })
  )
  const dismissRequest = () => setRequest(undefined)
  const protect =
    studio.busy ||
    editing ||
    !!studio.recoveries.length ||
    (!!studio.text.trim() && (!studio.result || studio.result !== lastAccepted))
  useEffect(() => {
    window.gloss.protectDraft(protect)
  }, [protect])
  useEffect(() => {
    if (studio.result?.delivery === 'inserted') setLastAccepted(studio.result)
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
      <main ref={workspace} inert={studio.shortcutActive && page !== 'studio'}>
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
            setProject={async (project) => {
              if (await save({ ...settings, project })) studio.allowProject()
            }}
            accept={accept}
            editProfile={() => navigate('profiles')}
            manageProviders={() => navigate('providers')}
            onExample={example}
          />
        )}
        {page === 'dictations' && (
          <Dictations
            notify={notify}
            busy={studio.busy}
            recoveries={studio.recoveries}
            dismiss={studio.dismissRecovery}
            openOriginal={(text, app) => requestStudio({ kind: 'dictation', text, app })}
          />
        )}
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
          <Providers
            {...providerData}
            {...{ settings, notify }}
            profiles={() => navigate('profiles')}
            useWriter={(id, model) => changeProfile({ model, shareProject: false }, id)}
          />
        )}
        {page === 'projects' && <Projects {...{ settings, save, notify, revision }} />}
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
        <Modal
          title={request.kind === 'example' ? 'Try this example?' : 'Open this transcript in Studio?'}
          onClose={dismissRequest}
        >
          <p>This replaces your current transcript and draft. Copy anything you want to keep first.</p>
          {request.kind === 'dictation' && (
            <p>Review the original and choose a profile before you refine it. Opening it sends nothing.</p>
          )}
          <footer className="actions">
            <button className="secondary" onClick={dismissRequest}>
              Keep working
            </button>
            <button className="primary" disabled={blocked} onClick={() => loadStudio(request)}>
              {request.kind === 'example' ? 'Use example' : 'Replace draft'}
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
