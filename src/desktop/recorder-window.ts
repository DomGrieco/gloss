import { BrowserWindow, clipboard, globalShortcut, ipcMain, screen, type IpcMainEvent } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  recorderState,
  type RecorderAction,
  type RecorderState,
  type RecorderResult,
} from '../core/recording'
import { nearPill, PillLifetime } from '../core/pill'
import type { ScreenTake } from './screen-take'

const html = join(import.meta.dirname, '../ui/recorder.html')
const url = pathToFileURL(html).href
const width = 450

export class RecorderWindow {
  private panel?: BrowserWindow
  private state?: RecorderState
  private result?: RecorderResult
  private hover = false
  private interval?: ReturnType<typeof setInterval>
  private clock?: PillLifetime
  private ready = false
  private escape = false
  private selections?: ScreenTake
  private selectionSetup?: symbol
  private selectionsChanged = false
  constructor(
    private send: (id: string, action: RecorderAction) => void,
    private fallback: () => void,
    private openHistory: () => void,
    private beginSelections: (
      id: string,
      escape: boolean,
      changed: () => void
    ) => Promise<ScreenTake | undefined>
  ) {
    ipcMain.on('pill-action', (e, id, action) => {
      if (!this.trusted(e, id)) return
      if (this.result) {
        if (action === 'dismiss') this.update(null)
        else if (action === 'history') {
          this.update(null)
          this.openHistory()
        } else if (action === 'copy' && this.result.text) {
          try {
            clipboard.writeText(this.result.text)
            this.panel?.webContents.send('pill-copied', id, true)
          } catch {
            this.panel?.webContents.send('pill-copied', id, false)
          }
        } else if (action === 'enter' || action === 'leave') this.hover = action === 'enter'
        return
      }
      if (this.state?.sealed || !['cancel', 'stop', 'pause'].includes(action)) return
      if (this.state?.recording || action === 'cancel') this.send(id, action)
    })
    ipcMain.on('pill-select', (e, id, remove) => {
      if (!this.trusted(e, id) || !this.state?.recording || this.state.sealed || !this.panel?.isVisible())
        return
      if (remove === undefined) this.selections?.add(this.state.seconds)
      else this.selections?.remove(remove)
    })
    ipcMain.on('pill-height', (e, id, h) => {
      if (!this.trusted(e, id) || !Number.isInteger(h) || h < 80 || h > 480) return
      const panel = this.panel!
      const existing = panel.getBounds()
      if (existing.height === h) return
      const area = screen.getDisplayMatching(existing).workArea
      const y = Math.max(area.y, existing.y + existing.height - h)
      panel.setBounds({ ...existing, height: h, y })
    })
  }
  private trusted(e: IpcMainEvent, id: unknown) {
    return (
      this.panel &&
      !this.panel.isDestroyed() &&
      typeof id === 'string' &&
      id === (this.state ?? this.result)?.id &&
      e.sender === this.panel.webContents &&
      e.senderFrame === e.sender.mainFrame &&
      e.senderFrame.url === url
    )
  }
  private create() {
    this.ready = false
    const mac = process.platform === 'darwin'
    const panel = (this.panel = new BrowserWindow({
      width,
      height: 125,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      fullscreenable: false,
      focusable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      ...(mac ? { type: 'panel' as const, acceptFirstMouse: true } : {}),
      webPreferences: {
        preload: join(import.meta.dirname, 'recorder-preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        webviewTag: false,
        webSecurity: true,
        spellcheck: false,
      },
    }))
    panel.setAlwaysOnTop(true, 'floating')
    if (mac)
      panel.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    panel.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    panel.webContents.on('will-navigate', (e) => e.preventDefault())
    panel.webContents.on('will-attach-webview', (e) => e.preventDefault())
    panel.webContents.once('render-process-gone', () => {
      if (!panel.isDestroyed()) panel.destroy()
    })
    panel.on('closed', () => {
      this.clearSelections()
      this.panel = undefined
      this.ready = false
      this.clearResult()
      if (this.state) this.fallback()
    })
    void panel
      .loadFile(html)
      .then(() => {
        if (panel.isDestroyed()) return
        this.ready = true
        if (this.state || this.result) this.paint()
      })
      .catch(() => {
        if (!panel.isDestroyed()) panel.destroy()
      })
    return panel
  }
  private paint() {
    const panel = this.panel
    if (!this.ready || !panel || panel.isDestroyed()) return
    if (this.selections?.choosing) {
      if (panel.isVisible()) panel.hide()
      return
    }
    if (this.result) panel.webContents.send('pill-result', this.result)
    else if (this.state) panel.webContents.send('pill-state', this.state, this.escape)
    else return
    if (this.state && this.selectionsChanged) {
      this.selectionsChanged = false
      panel.webContents.send(
        'pill-selections',
        this.state.id,
        this.state.recording ? this.selections?.view : undefined
      )
    }
    if (!panel.isVisible()) {
      if (process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland') panel.show()
      else panel.showInactive()
    }
  }
  private place() {
    const panel = this.panel ?? this.create()
    const wayland = process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland'
    const area = (
      wayland ? screen.getPrimaryDisplay() : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    ).workArea
    const w = Math.min(width, area.width)
    panel.setBounds({
      x: area.x + Math.round((area.width - w) / 2),
      y: area.y + area.height - 161,
      width: w,
      height: 125,
    })
  }
  private clearResult() {
    clearInterval(this.interval)
    this.clock = undefined
    this.result = undefined
    this.hover = false
  }
  forget(id?: string) {
    if (this.result && (!id || this.result.id === id)) this.update(null)
  }
  private releaseEscape() {
    if (this.escape) globalShortcut.unregister('Escape')
    this.escape = false
  }
  clearSelections() {
    this.selectionSetup = undefined
    this.selections?.clear()
    this.selections = undefined
    this.selectionsChanged = true
  }
  get screenTake() {
    return this.selections
  }
  finish(result: RecorderResult, seconds: number) {
    this.clearSelections()
    if (!this.panel || (!this.state && !this.result)) this.place()
    this.releaseEscape()
    this.clearResult()
    this.state = undefined
    this.result = result
    this.paint()
    if (seconds === 0) return
    let fading = false
    this.clock = new PillLifetime(seconds, performance.now())
    this.interval = setInterval(() => {
      if (!this.panel || this.panel.isDestroyed() || !this.clock || this.result !== result) return
      let nearby = this.hover
      if (process.platform !== 'linux' || process.env.XDG_SESSION_TYPE !== 'wayland') {
        nearby = nearPill(screen.getCursorScreenPoint(), this.panel.getBounds())
      }
      const phase = this.clock.phase(performance.now(), nearby)
      if (phase === 'hidden') this.update(null)
      else if ((phase === 'fading') !== fading) {
        fading = !fading
        this.panel.webContents.send('pill-fade', result.id, fading)
      }
    }, 75)
  }
  update(raw: unknown) {
    if (raw === null) {
      this.clearSelections()
      this.state = undefined
      this.releaseEscape()
      this.clearResult()
      if (this.panel && !this.panel.isDestroyed()) {
        this.panel.hide()
        if (this.ready) this.panel.webContents.send('pill-state', null, false)
      }
      return
    }
    const parsed = recorderState.safeParse(raw)
    if (!parsed.success) return
    const first = this.state?.id !== parsed.data.id || !this.panel
    if (this.result) this.clearResult()
    const previous = this.state
    if (first) this.clearSelections()
    this.state = parsed.data
    if (parsed.data.sealed) this.releaseEscape()
    if (first) {
      this.place()
      try {
        if (!this.escape && !this.state.sealed)
          this.escape = globalShortcut.register('Escape', () => {
            if (this.state && !this.selections?.cancelPicker()) this.send(this.state.id, 'cancel')
          })
      } catch {
        this.escape = false
      }
    }
    if (this.state.recording && (first || !previous?.recording)) {
      const request = (this.selectionSetup = Symbol())
      const changed = () => {
        this.selectionsChanged = true
        this.paint()
      }
      // A slow settings write must never attach a previous take to a new pill.
      void this.beginSelections(this.state.id, this.escape, changed)
        .then((take) => {
          if (request !== this.selectionSetup || !this.state?.recording) return
          this.selections = take
          changed()
        })
        .catch(() => {
          // Selection is optional. Keep the microphone controls available.
        })
    } else if (!this.state.recording && previous?.recording) {
      this.selectionSetup = undefined
      this.selections?.seal()
      this.selectionsChanged = true
    }
    this.paint()
  }
  get captureId() {
    return this.state?.id
  }
  get phase() {
    return !this.state ? 'idle' : this.state.recording ? 'recording' : 'processing'
  }
  toggle() {
    if (this.result) this.update(null)
    if (!this.state) return false
    if (this.state.starting) this.send(this.state.id, 'cancel')
    else if (this.state.recording) this.send(this.state.id, 'stop')
    return true
  }
  close() {
    this.update(null)
    this.panel?.destroy()
  }
}
