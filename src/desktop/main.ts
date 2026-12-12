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
import { MAX_CHARS, MAX_OUTPUT, SAMPLE_RATE } from '../core/schema'
import { starter } from '../core/library'
import { Preferences } from './storage'
import { localModels } from './ollama'
import { Connections, type Vault } from './providers/connections'
import { DictationHistory } from './history'
import { connectionIssue } from '../core/providers'
import { Speech } from './speech'
import { confirmExternalFallback, profileForShortcut } from '../core/profiles'
import { previewEngine } from '../core/languages'
import { canAutoInsert, forInsertion, type ShortcutGrant } from '../core/recording'
import { RecorderWindow } from './recorder-window'
import { RewriteHost } from './rewrite-host'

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
let granting = false
let recordingId: string | undefined
function warmLiveText() {
  if (active || closing) return
  const p = prefs.current.profiles.find((item) => item.id === (grant?.profileId ?? prefs.current.active))
  if (p && p.live !== false) voice.warm(previewEngine(p), p.language)
}
let grant: ShortcutGrant | undefined
let grantTimeout: NodeJS.Timeout | undefined
function reveal() {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}
const recorder = new RecorderWindow(
  (id, action) => win?.webContents.send('recorder-action', id, action),
  reveal
)
function revoke() {
  clearTimeout(grantTimeout)
  grant = undefined
}
async function shortcut(profileId?: string) {
  if (!win || win.isDestroyed() || closing || !listening || recorder.toggle() || granting || grant) return
  granting = true
  try {
    if (!(await pendingSave) || !prefs.current.shortcut) return reveal()
    const expected = revision
    const destination = await foreground(vendor)
    if (!win || win.isDestroyed() || closing || revision !== expected) {
      if (destination?.token) releaseTarget(destination.token)
      return
    }
    const profile = profileForShortcut(prefs.current, destination, profileId)
    if (process.platform === 'darwin' && confirmExternalFallback(prefs.current, destination, profileId)) {
      const answer = await dialog.showMessageBox(win, {
        type: 'question',
        message: 'Use ' + profile.name + ' for this recording?',
        detail:
          'Gloss couldn’t identify the active app. This profile sends audio or text to an external provider.',
        buttons: ['Cancel', 'Use profile'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      if (answer.response !== 1 || revision !== expected || !win || win.isDestroyed() || closing) return
    }
    grant = { id: randomUUID(), profileId: profile.id, revision, destination }
    grantTimeout = setTimeout(revoke, 3 * 60 * 60_000)
    win.webContents.send('shortcut', destination, grant)
  } catch {
    revoke()
    reveal()
  } finally {
    granting = false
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
    done()
  }
}

function register() {
  handle('history', (action) => history.request(action))
  handle('load', () => ({ settings: prefs.current, readable: prefs.readable, revision }))
  handle('save', (raw, next, wikiToken) => {
    pendingSave = pendingSave
      .then(async () => {
        if (!z.uuid().safeParse(next).success || typeof next !== 'string' || next === revision) return false
        const ok = await prefs.save(raw, wiki.rootFor(wikiToken))
        if (ok) revision = next
        if (ok) shortcuts = bindShortcuts(prefs.current, shortcut)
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
      return 'missing'
    const state = await returnTo(id, text, insert === true)
    if (state !== 'inserted') clipboard.writeText(text)
    return state
  })
  handle('shortcut-ready', () => shortcuts.ready)
  handle('unavailable-shortcuts', () => shortcuts.unavailable)
  ipcMain.on('reveal', (e) => {
    if (trusted(e)) reveal()
  })
  ipcMain.on('end-shortcut', (e, id, review) => {
    if (!trusted(e) || !grant || grant.id !== id) return
    revoke()
    if (review === true) reveal()
  })
  ipcMain.on('recorder', (e, state) => {
    if (!trusted(e)) return
    if (state?.id && state.id !== recordingId) warmLiveText()
    recordingId = state?.id
    recorder.update(state)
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
              transcript: await connections.transcribe(profile.speech, audio, signal, profile.language),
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
  handle('refine', (text, id, expected, destination, key) =>
    job(async (signal) => {
      if (!(await pendingSave)) throw new Error('Settings changed')
      const profile = authorizedProfile(id, expected, key)
      if (typeof text !== 'string' || !text.trim() || text.length > MAX_CHARS)
        throw new Error('Invalid request')
      const app = z
        .object({ name: z.string().max(120), bundleId: z.string().max(255) })
        .optional()
        .parse(key ? grant?.destination : destination)
      const context = resolveContext(text, profile, prefs.current.projects, prefs.current.project, app)
      const output = await rewrite.run(
        text,
        profile,
        [...starter, ...prefs.current.installed],
        signal,
        progress,
        context
      )
      signal.throwIfAborted()
      const target = grant?.destination
      if (
        key &&
        grant?.id === key &&
        canAutoInsert(profile, output) &&
        target?.token &&
        target.canInsert &&
        expected === revision &&
        output.text.length <= MAX_OUTPUT
      ) {
        const state = await returnTo(target.token, forInsertion(output, profile), true, true, signal)
        signal.throwIfAborted()
        return { ...output, inserted: state === 'inserted' }
      }
      return output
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
    if (!closing && keepWorking()) e.preventDefault()
  })
  current.on('closed', () => {
    win = undefined
    app.quit()
  })
  current.once('ready-to-show', () => current.show())
  await current.loadFile(html)
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    win?.show()
    win?.focus()
  })
  app.on('before-quit', (e) => {
    if (closing) return
    e.preventDefault()
    if (keepWorking()) return
    closing = true
    releaseAll()
    revoke()
    recorder.close()
    bindShortcuts(undefined, shortcut)
    active?.abort()
    rewrite.stop()
    void Promise.allSettled([
      pendingSave,
      history.waitForWrites(),
      connections.waitForWrites(),
      voice.close(),
    ]).finally(() => app.quit())
  })
  void app.whenReady().then(async () => {
    await prefs.open()
    if (prefs.firstRun) {
      const local = (await localModels()).find((m) => /^qwen[\w.-]*:35b(?:-|$)/i.test(m))
      if (local)
        for (const p of prefs.current.profiles)
          if (p.style === 'prompt' || p.style === 'auto') p.model = local
    }
    warmLiveText()
    await Promise.all([connections.open(), history.open()])
    shortcuts = bindShortcuts(prefs.current, shortcut)
    register()
    if (process.platform === 'darwin')
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
      )
    else Menu.setApplicationMenu(null)
    await open()
  })
}
