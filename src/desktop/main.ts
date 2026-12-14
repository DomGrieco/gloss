import {
  app,
  BrowserWindow,
  safeStorage,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  type IpcMainInvokeEvent,
} from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { WikiInbox } from './wiki'
import { bindShortcuts, foreground, releaseAll, releaseTarget, returnTo } from './shortcut'
import { resolveContext } from '../core/context'
import { MAX_CHARS, MAX_OUTPUT, SAMPLE_RATE, type Delivery, type Rewrite } from '../core/schema'
import { starter } from '../core/library'
import { Preferences } from './storage'
import { localModels } from './ollama'
import { Connections, type Vault } from './providers/connections'
import { DictationHistory } from './history'
import { historyAction } from '../core/history'
import { adaptationAction } from '../core/adaptation'
import { Adaptation, recipient, projectReview, suggestFolder } from './adaptation'
import { localExperiment } from './research-host'
import type { Profile } from '../core/schema'
import { connectionIssue } from '../core/providers'
import { Speech } from './speech'
import { confirmExternalFallback, profileForShortcut } from '../core/profiles'
import { previewEngine } from '../core/languages'
import {
  canAutoInsert,
  forInsertion,
  shortcutErrors,
  type ShortcutGrant,
  type RecorderResult,
  type TrayPage,
} from '../core/recording'
import { resultForPill, defaultPillSeconds } from '../core/pill'
import { GlossTray } from './tray'
import { RecorderWindow } from './recorder-window'
import { RewriteHost } from './rewrite-host'
import {
  ScreenTake,
  localText,
  screenTarget,
  takeInfo,
  SelectionError,
  type ScreenInput,
} from './screen-take'
import { pickScreen } from './screen-picker'

const vendor = join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'vendor')
const html = join(import.meta.dirname, '../ui/index.html')
const entryURL = pathToFileURL(html).href
const voice = new Speech(vendor)
async function secureStorage() {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('Storage unavailable')
  if (
    process.platform === 'linux' &&
    ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())
  )
    throw new Error('Secure key storage required')
}
const vault: Vault = {
  encrypt: async (value) => {
    await secureStorage()
    return (await safeStorage.encryptStringAsync(value)).toString('base64')
  },
  decrypt: async (blob) => {
    await secureStorage()
    return (await safeStorage.decryptStringAsync(Buffer.from(blob, 'base64'))).result
  },
}
const connections = new Connections(app.getPath('userData'), vault)
const history = new DictationHistory(app.getPath('userData'), vault)
const rewrite = new RewriteHost(vendor, connections)
const prefs = new Preferences(app.getPath('userData'))
const wiki = new WikiInbox(prefs)
let revision: string = randomUUID()
let shortcuts = { ready: false, unavailable: [] as string[] }
let listening = false
let granting: AbortController | undefined
let recordingId: string | undefined
let recordingAccounts: ReturnType<Connections['snapshot']> | undefined
function warmLiveText() {
  if (active || closing) return
  const p = prefs.current.profiles.find((item) => item.id === (grant?.profileId ?? prefs.current.active))
  if (p && p.live !== false) voice.warm(previewEngine(p), p.language)
}
let grant: ShortcutGrant | undefined
let grantTimeout: NodeJS.Timeout | undefined
let tray: GlossTray | undefined
let completed: RecorderResult | undefined
const updateTray = () => tray?.update(prefs.current, recorder.phase, !!history.latest)
function reveal(page?: TrayPage) {
  if (!win || win.isDestroyed()) return
  if (process.platform === 'darwin') app.setActivationPolicy('regular')
  if (win.isMinimized()) win.restore()
  if (page) win.webContents.send('navigate', page)
  win.show()
  win.focus()
}
const recorder = new RecorderWindow(
  (id, action) => win?.webContents.send('recorder-action', id, action),
  () => reveal(),
  () => reveal('dictations'),
  async (id, escape, changed) => {
    // Studio can start recording while its optimistic profile change is saving.
    // Keep recording available, but don't advertise a recipient until it commits.
    if (!(await pendingSave) || closing || recordingId !== id) return
    const profile = prefs.current.profiles.find(
      (item) => item.id === (grant?.profileId ?? prefs.current.active)
    )
    if (!profile) return
    const target = screenTarget(profile, connections.view().connections, process.platform === 'darwin')
    if (!target) return
    return new ScreenTake(
      id,
      profile.id,
      revision,
      target,
      (writer, signal) => pickScreen(writer, signal, escape),
      process.platform === 'darwin' ? localText(vendor) : undefined,
      changed
    )
  }
)
function showNotice(message: string) {
  recorder.finish(
    { id: randomUUID(), message, terms: [], warning: true, text: '', profile: 'Gloss' },
    prefs.current.pillSeconds ?? defaultPillSeconds
  )
  updateTray()
}
function revoke() {
  recorder.clearSelections()
  clearTimeout(grantTimeout)
  grant = undefined
  completed = undefined
}
async function shortcut(profileId?: string, fromTray = false) {
  if (!win || win.isDestroyed() || closing || !listening || recorder.toggle()) return
  if (granting) {
    granting.abort()
    granting = undefined
    return
  }
  if (grant) {
    win.webContents.send('recorder-action', grant.id, 'cancel')
    return
  }
  adapt.interrupt()
  adapt.schedule()
  const ticket = (granting = new AbortController())
  try {
    if (!(await pendingSave)) return showNotice(shortcutErrors.settings)
    if (ticket.signal.aborted || (!fromTray && !prefs.current.shortcut)) return
    const expected = revision
    const destination = await foreground(vendor)
    if (ticket.signal.aborted || !win || win.isDestroyed() || closing || revision !== expected) {
      if (destination?.token) releaseTarget(destination.token)
      return
    }
    const profile = profileForShortcut(prefs.current, destination, profileId)
    if (process.platform === 'darwin' && confirmExternalFallback(prefs.current, destination, profileId)) {
      // An unknown app must never silently use a network profile.
      return showNotice('App unknown. Choose a profile from the Gloss menu.')
    }
    grant = { id: randomUUID(), profileId: profile.id, revision, destination }
    grantTimeout = setTimeout(revoke, 3 * 60 * 60_000)
    win.webContents.send('shortcut', destination, grant)
  } catch {
    if (ticket.signal.aborted) return
    revoke()
    showNotice('Couldn’t start. Check your voice profile.')
  } finally {
    if (granting === ticket) granting = undefined
  }
}
function authorizedProfile(id: unknown, expected: unknown, key: unknown) {
  if (revision !== expected) throw new Error('Settings changed')
  if (key !== undefined) {
    if (!grant || grant.id !== key || grant.revision !== expected || grant.profileId !== id)
      throw new Error('Invalid shortcut')
  } else if (prefs.current.active !== id) throw new Error('Inactive profile')
  const profile = prefs.current.profiles.find((p) => p.id === id)
  if (!profile) throw new Error('Unknown profile')
  return profile
}
let win: BrowserWindow | undefined
let active: AbortController | undefined
let drained = Promise.resolve()
let pendingSave = Promise.resolve(true)
let closing = false
let protectedDraft = false
const adapt = new Adaptation(
  app.getPath('userData'),
  vault,
  async () => (await history.request({ type: 'list' })).items,
  (trial, signal) => localExperiment(vendor, trial, signal),
  () => !!(active || recordingId || grant || closing || granting)
)
function projectRecipient(p: Profile) {
  return recipient(
    p,
    typeof p.model === 'string' ? undefined : connections.projectRecipient(p.model.connection)
  )
}
function keepWorking() {
  if (!protectedDraft || !win || win.isDestroyed()) return false
  const choice = dialog.showMessageBoxSync(win, {
    type: 'question',
    title: 'Close Gloss?',
    message: 'Close this draft?',
    detail:
      'Audio and unfinished prompts aren’t saved when Gloss closes. Copy anything you want to keep first.',
    buttons: ['Keep working', 'Discard and close'],
    cancelId: 0,
    defaultId: 0,
    noLink: true,
  })
  protectedDraft = choice === 0
  return protectedDraft
}

function trusted(e: Electron.IpcMainEvent | IpcMainInvokeEvent) {
  return (
    !!win &&
    !win.isDestroyed() &&
    e.sender === win.webContents &&
    e.senderFrame === win.webContents.mainFrame &&
    e.senderFrame?.url === entryURL
  )
}
function handle(key: string, fn: (...args: unknown[]) => unknown) {
  ipcMain.handle(key, async (e, ...args) => {
    if (!trusted(e)) throw new Error('Request denied')
    try {
      return await fn(...args)
    } catch {
      throw new Error('Gloss could not complete this request.')
    }
  })
}
const progress = (text: string) => win?.webContents.send('progress', text)
async function job<T>(fn: (signal: AbortSignal) => Promise<T>, timeoutMs = 120000) {
  adapt.interrupt()
  if (active?.signal.aborted) await drained
  if (active) throw new Error('Busy')
  let done!: () => void
  drained = new Promise<void>((resolve) => {
    done = resolve
  })
  const controller = (active = new AbortController())
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fn(controller.signal)
  } finally {
    clearTimeout(timer)
    active = undefined
    adapt.schedule()
    done()
  }
}

// Only a definite non-attempt should stage a fallback copy. If the helper
// already wrote the clipboard or dispatched an edit, never write or paste twice.
function finishDelivery(
  state: Awaited<ReturnType<typeof returnTo>>,
  draft: string,
  fallback: 'copied' | 'access' | 'noField'
): Delivery {
  if (state !== 'returned' && state !== 'missing') return state
  try {
    clipboard.writeText(draft)
    return fallback
  } catch {
    return 'copyFailed'
  }
}

function register() {
  handle('adapt', async (raw, expected, version) => {
    const action = adaptationAction.parse(raw)
    if (!(await pendingSave) || expected !== revision || !win) throw new Error('Settings changed')
    const p = authorizedProfile(prefs.current.active, expected, undefined)
    const target = projectRecipient(p)
    if (action.type === 'view') return adapt.view(target)
    if (typeof version !== 'string') throw new Error('Settings changed')
    adapt.validate(version)
    if (action.type === 'choose') {
      const wiki = action.kind === 'wiki'
      const answer = await dialog.showOpenDialog(win, {
        title: wiki ? 'Choose a wiki folder' : 'Choose a folder containing projects',
        message: wiki
          ? 'Gloss can read matching Markdown under projects/ in this wiki.'
          : 'Gloss can read matching project READMEs and Markdown in each project’s docs folder.',
        defaultPath: await suggestFolder(
          action.kind,
          app.getPath('home'),
          app.getPath('documents'),
          prefs.wikiRoot
        ),
        properties: ['openDirectory'],
      })
      if (expected !== revision) throw new Error('Settings changed')
      if (!answer.canceled && answer.filePaths[0])
        await adapt.choose(action.kind, answer.filePaths[0], version)
    } else if (action.type === 'share') {
      if (action.enabled) {
        const model = p.model
        if (!target) throw new Error('No recipient')
        const item =
          typeof model === 'string'
            ? undefined
            : connections
                .view()
                .connections.find((c) => typeof model !== 'string' && c.id === model.connection)
        const name =
          typeof model === 'string'
            ? 'Ollama · ' + model
            : item?.name + ' · ' + model.id + ' (' + new URL(item!.base).host + ')'
        const answer = await dialog.showMessageBox(win, {
          type: 'question',
          message: 'Share matching project context with ' + name + '?',
          detail:
            'For ' +
            p.name +
            ', future agent prompts may include text from the selected folders and earlier dictations for the same project. Only choose folders you trust. Filters can miss private information.',
          buttons: ['Cancel', 'Allow sharing'],
          cancelId: 0,
          defaultId: 0,
          noLink: true,
        })
        if (answer.response !== 1) return adapt.view(target)
        if (expected !== revision || projectRecipient(p) !== target) throw new Error('Settings changed')
        adapt.validate(version)
      }
      await adapt.share(action.enabled ? target : undefined, version)
    } else if (action.type === 'learn') await adapt.learn(action.enabled, version)
    else if (action.type === 'remove') await adapt.remove(action.id, version)
    else if (action.type === 'undo') await adapt.undo(version)
    else if (action.type === 'run') void adapt.run(true)
    return adapt.view(projectRecipient(p))
  })
  handle('history', async (action) => {
    try {
      const change = historyAction.parse(action)
      adapt.bind(change)
      if (change.type === 'forget' || change.type === 'clear') adapt.interrupt()
      const view = await history.request(change)
      if ((change.type === 'add' && view.items[0]?.experiment) || change.type === 'forget') adapt.schedule()
      // Only remove an on-screen receipt after the history write succeeded.
      if (change.type === 'forget') recorder.forget(change.id)
      if (change.type === 'clear') recorder.forget()
      return view
    } finally {
      if (completed && completed.id !== history.latest?.id && (action as { type?: string })?.type === 'add') {
        completed = { ...completed, warning: true, message: completed.message + ' · Session only' }
      }
      updateTray()
    }
  })
  handle('load', () => ({ settings: prefs.current, readable: prefs.readable, revision }))
  handle('save', (raw, next, wikiToken) => {
    if (grant || recordingId) return false
    pendingSave = pendingSave
      .then(async () => {
        if (!z.uuid().safeParse(next).success || typeof next !== 'string' || next === revision) return false
        const ok = await prefs.save(raw, wiki.rootFor(wikiToken))
        if (ok) revision = next
        if (ok) {
          shortcuts = bindShortcuts(prefs.current, shortcut)
          updateTray()
        }
        return ok
      })
      .catch(() => false)
    return pendingSave
  })
  ipcMain.on('listen-shortcuts', (e) => {
    if (trusted(e)) listening = true
  })
  ipcMain.on('protect-draft', (e, value) => {
    if (trusted(e) && typeof value === 'boolean') protectedDraft = value
  })
  ipcMain.on('release-target', (e, id) => {
    if (trusted(e) && typeof id === 'string') releaseTarget(id)
  })
  handle('return-draft', async (id, text, insert) => {
    if (
      typeof id !== 'string' ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > MAX_OUTPUT ||
      !win?.isFocused()
    )
      return 'copyFailed'
    const state = await returnTo(id, text, insert === true)
    return finishDelivery(state, text, state === 'missing' || insert ? 'noField' : 'copied')
  })
  handle('shortcut-ready', () => shortcuts.ready)
  handle('unavailable-shortcuts', () => shortcuts.unavailable)
  ipcMain.on('end-shortcut', (e, id, status) => {
    if (!trusted(e) || !grant || grant.id !== id) return
    const result = completed
    revoke()
    recordingId = undefined
    recordingAccounts = undefined
    adapt.schedule()
    if (status === 'complete' && result && result.id === id)
      recorder.finish(result, prefs.current.pillSeconds ?? defaultPillSeconds)
    else if (typeof status === 'string' && Object.hasOwn(shortcutErrors, status))
      showNotice(shortcutErrors[status as keyof typeof shortcutErrors])
    else recorder.update(null)
    updateTray()
  })
  ipcMain.on('recorder', (e, state) => {
    if (!trusted(e)) return
    if (grant && state?.id !== grant.id) return
    if (state?.id && state.id !== recordingId) {
      adapt.interrupt()
      warmLiveText()
    }
    if (!state && recordingId) adapt.schedule()
    const wasRecording = recorder.phase === 'recording'
    recorder.update(state)
    if (recordingId !== recorder.captureId) {
      recordingId = recorder.captureId
      recordingAccounts = recordingId ? connections.snapshot() : undefined
    }
    if (!active && !closing && recorder.phase === 'recording') {
      if (!wasRecording) {
        const profile = prefs.current.profiles.find(
          (p) => p.id === (grant?.profileId ?? prefs.current.active)
        )
        if (profile) rewrite.prepare(profile, [...starter, ...prefs.current.installed])
      } else rewrite.keepWarm()
    }
    updateTray()
  })
  handle('choose-wiki', async () => {
    if (!win) return null
    const answer = await dialog.showOpenDialog(win, {
      title: 'Choose wiki root',
      message: 'Save reviewed prompts to projects/gloss/inbox inside the folder you choose.',
      defaultPath: join(app.getPath('home'), 'wiki'),
      properties: ['openDirectory', 'createDirectory'],
    })
    if (answer.canceled || !answer.filePaths[0]) return null
    return wiki.choose(answer.filePaths[0])
  })
  handle('wiki-path', async () => {
    await pendingSave
    return wiki.destination()
  })
  handle('file-note', async (id, text, expected) => {
    if (!(await pendingSave) || revision !== expected) return false
    const project = prefs.current.projects.find((p) => p.id === id)
    if (!project || !project.wiki || typeof text !== 'string' || text.length > MAX_OUTPUT) return false
    return wiki.write(project, text)
  })
  handle('models', () => localModels())
  handle('catalog', (due) => (due === true ? connections.refreshDue() : connections.view()))
  handle('connect', (input) => connections.connect(input))
  handle('refresh', (id) => connections.refresh(id))
  handle('add-model', (id, model, purpose) => connections.addModel(id, model, purpose))
  handle('disconnect', async (raw) => {
    await pendingSave
    return connections.remove(raw, (id) =>
      prefs.current.profiles.some((p) =>
        [p.model, p.speech].some((s) => typeof s !== 'string' && s.connection === id)
      )
    )
  })
  const speechJob = (preview: boolean) => (audio: unknown, id: unknown, expected: unknown, key: unknown) =>
    job(
      async (signal) => {
        const accounts = recordingAccounts ?? connections.snapshot()
        if (!(audio instanceof Float32Array) || !audio.length || audio.length > 30 * SAMPLE_RATE)
          throw new Error('Invalid recording')
        try {
          if (!(await pendingSave)) throw new Error('Settings changed')
          const profile = authorizedProfile(id, expected, key)
          signal.throwIfAborted()
          if (preview) {
            if (profile.live === false) throw new Error('Live text disabled')
            return await voice.transcribe(audio, previewEngine(profile), signal, () => {}, profile.language)
          }
          if (typeof profile.speech === 'string')
            return {
              transcript: await voice.transcribe(audio, profile.speech, signal, progress, profile.language),
            }
          try {
            return {
              transcript: await connections.transcribe(
                profile.speech,
                audio,
                signal,
                profile.language,
                accounts
              ),
            }
          } catch (e) {
            return { transcript: '', problem: connectionIssue(e) }
          }
        } finally {
          audio.fill(0)
        }
      },
      preview ? 18000 : 135000
    )
  handle('preview', speechJob(true))
  handle('transcribe', speechJob(false))
  handle('refine', (text, id, expected, destination, key, microphone) =>
    job(async (signal) => {
      const accounts = recordingAccounts ?? connections.snapshot()
      if (!(await pendingSave)) throw new Error('Settings changed')
      const profile = authorizedProfile(id, expected, key)
      if (typeof text !== 'string' || !text.trim() || text.length > MAX_CHARS)
        throw new Error('Invalid request')
      const app = z
        .object({
          name: z.string().max(120),
          bundleId: z.string().max(255),
          withoutProject: z.literal(true).optional(),
        })
        .optional()
        .parse(key ? grant?.destination : destination)
      const context = resolveContext(text, profile, prefs.current.projects, prefs.current.project, app)
      let screen: ScreenInput | undefined
      let readFailed = false
      const take = microphone === undefined ? undefined : takeInfo.parse(microphone)
      if (take) {
        if (key !== undefined && key !== take.id) throw new Error('Invalid recording')
        const selections = recorder.screenTake
        if (selections) {
          try {
            screen = await selections.consume(take, profile.id, revision, text.length, signal)
            if (screen.cues.length) context.screen = screen.cues
          } catch (error) {
            if (!(error instanceof SelectionError)) throw error
            readFailed = true
          }
        }
      }
      signal.throwIfAborted()
      const tags = readFailed
        ? undefined
        : await adapt.prepare(text, profile, prefs.current, context, app, projectRecipient(profile))
      signal.throwIfAborted()
      if (expected !== revision) throw new Error('Settings changed')
      const output: Rewrite = readFailed
        ? {
            reason: 'unavailable',
            text,
            used: [],
            engine: '',
            route: context.route,
            issue: 'selection',
            problem: 'Couldn’t read the screen selection. Your transcript is still here.',
          }
        : await rewrite.run(
            text,
            profile,
            [...starter, ...prefs.current.installed],
            signal,
            progress,
            context,
            screen?.images,
            accounts
          )
      signal.throwIfAborted()
      if (tags?.sourceKey && context.route.projectId && output.reason === 'refined') {
        // Untrusted project prose can explain a reference. New facts or
        // commands require review before leaving Gloss.
        if (projectReview(text, output.text)) output.reviewProject = true
      }
      if (take && !take.prefix && take.id === recordingId && expected === revision)
        adapt.observe(take.id, text, output, tags)
      if (!key || grant?.id !== key || expected !== revision) return output
      const target = grant.destination
      let delivery: Delivery | undefined
      if (canAutoInsert(profile, output) && output.text.length <= MAX_OUTPUT) {
        const draft = forInsertion(output, profile)
        const state =
          target?.token && target.canInsert
            ? await returnTo(target.token, draft, true, true, signal)
            : 'missing'
        signal.throwIfAborted()
        if (grant?.id === key && expected === revision) {
          const fallback =
            process.platform !== 'darwin' ? 'copied' : target?.accessDenied ? 'access' : 'noField'
          delivery = finishDelivery(state, draft, fallback)
        }
      }
      const result = { ...output, delivery }
      if (grant?.id === key) completed = resultForPill(grant.id, profile, result)
      return result
    }, 1800000)
  )
  ipcMain.on('cancel', (e) => {
    if (trusted(e)) active?.abort()
  })
  handle('copy', (text) => {
    if (typeof text === 'string' && text.length <= MAX_OUTPUT) clipboard.writeText(text)
  })
  handle('export-pack', async (id) => {
    await pendingSave
    const selected = [...starter, ...prefs.current.installed].find((p) => p.id === id)
    if (!selected || !win) return false
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: selected.id + '.gloss.json',
      title: 'Export domain pack',
      filters: [{ name: 'Gloss pack', extensions: ['json'] }],
    })
    if (canceled || !filePath) return false
    await writeFile(filePath, JSON.stringify(selected, null, 2), { mode: 0o600 })
    return true
  })
}

async function open() {
  const mac = process.platform === 'darwin'
  const current = (win = new BrowserWindow({
    title: 'Gloss',
    width: 1140,
    height: 800,
    minWidth: 860,
    minHeight: 620,
    show: false,
    ...(mac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 20, y: 18 } } : {}),
    backgroundColor: '#fbfaf7',
    webPreferences: {
      backgroundThrottling: false,
      preload: join(import.meta.dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webSecurity: true,
      webviewTag: false,
    },
  }))
  const contents = current.webContents
  const session = contents.session
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (e) => e.preventDefault())
  contents.on('will-attach-webview', (e) => e.preventDefault())
  session.setPermissionCheckHandler(
    (wc, permission, _origin, details) =>
      wc === contents && wc.getURL() === entryURL && permission === 'media' && details.mediaType === 'audio'
  )
  session.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(
      wc === contents &&
        wc.getURL() === entryURL &&
        permission === 'media' &&
        'mediaTypes' in details &&
        details.mediaTypes?.length === 1 &&
        details.mediaTypes[0] === 'audio'
    )
  })
  contents.on('render-process-gone', () => {
    listening = false
    active?.abort()
    recorder.close()
    revoke()
    releaseAll()
  })
  current.on('close', (e) => {
    if (closing) return
    if (tray && !current.webContents.isCrashed()) {
      e.preventDefault()
      current.hide()
      if (mac) app.setActivationPolicy('accessory')
    } else if (keepWorking()) e.preventDefault()
  })
  current.on('closed', () => {
    win = undefined
    app.quit()
  })
  const compact =
    tray && !prefs.firstRun && prefs.readable && (prefs.current.startInTray ?? process.platform !== 'linux')
  if (compact && mac) app.setActivationPolicy('accessory')
  current.once('ready-to-show', () => {
    if (!compact) current.show()
  })
  await current.loadFile(html)
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => reveal())
  app.on('before-quit', (e) => {
    if (closing) return
    e.preventDefault()
    if (keepWorking()) return
    closing = true
    tray?.destroy()
    tray = undefined
    releaseAll()
    revoke()
    recorder.close()
    bindShortcuts(undefined, shortcut)
    active?.abort()
    adapt.interrupt()
    rewrite.stop()
    void Promise.allSettled([
      pendingSave,
      history.waitForWrites(),
      adapt.waitForWrites(),
      connections.waitForWrites(),
      voice.close(),
    ]).finally(() => app.quit())
  })
  void app.whenReady().then(async () => {
    await prefs.open()
    // A newly installed Ollama model should never change the selected
    // writer or make first launch wait on a separate service.
    if (prefs.firstRun) await prefs.save(prefs.current).catch(() => false)
    warmLiveText()
    await Promise.all([connections.open(), history.open(), adapt.open()])
    adapt.schedule()
    shortcuts = bindShortcuts(prefs.current, shortcut)
    register()
    try {
      tray = new GlossTray(
        (id) => void shortcut(id, true),
        reveal,
        () =>
          void history
            .waitForWrites()
            .then(() => {
              if (history.latest) clipboard.writeText(history.latest.draft)
            })
            .catch(() => reveal('dictations'))
      )
      updateTray()
    } catch {
      tray?.destroy()
      tray = undefined
    }
    if (process.platform === 'darwin')
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
      )
    else Menu.setApplicationMenu(null)
    await open()
    app.on('activate', () => {
      if (!win?.isVisible()) reveal()
    })
  })
}
