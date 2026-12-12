import { BrowserWindow, globalShortcut, ipcMain, screen, type IpcMainEvent } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { recorderState, type RecorderAction, type RecorderState } from '../core/recording'

const html = join(import.meta.dirname, '../ui/recorder.html')
const url = pathToFileURL(html).href
const width = 450

export class RecorderWindow {
  private panel?: BrowserWindow
  private state?: RecorderState
  private ready = false
  private escape = false
  constructor(
    private send: (id: string, action: RecorderAction) => void,
    private fallback: () => void
  ) {
    ipcMain.on('pill-action', (e, id, action) => {
      if (!this.trusted(e, id) || !['cancel', 'stop', 'pause'].includes(action)) return
      if (this.state?.recording || action === 'cancel') this.send(id, action)
    })
    ipcMain.on('pill-height', (e, id, h) => {
      if (!this.trusted(e, id) || !Number.isInteger(h) || h < 80 || h > 320) return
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
      this.state &&
      id === this.state.id &&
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
      this.panel = undefined
      this.ready = false
      if (this.state) this.fallback()
    })
    void panel
      .loadFile(html)
      .then(() => {
        if (panel.isDestroyed()) return
        this.ready = true
        if (this.state) this.paint()
      })
      .catch(() => {
        if (!panel.isDestroyed()) panel.destroy()
      })
    return panel
  }
  private paint() {
    const panel = this.panel
    if (!this.ready || !panel || panel.isDestroyed() || !this.state) return
    panel.webContents.send('pill-state', this.state, this.escape)
    if (!panel.isVisible()) {
      if (process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland') panel.show()
      else panel.showInactive()
    }
  }
  update(raw: unknown) {
    if (raw === null) {
      this.state = undefined
      if (this.escape) globalShortcut.unregister('Escape')
      this.escape = false
      if (this.panel && !this.panel.isDestroyed()) {
        this.panel.hide()
        if (this.ready) this.panel.webContents.send('pill-state', null, false)
      }
      return
    }
    const parsed = recorderState.safeParse(raw)
    if (!parsed.success) return
    const first = this.state?.id !== parsed.data.id || !this.panel
    this.state = parsed.data
    if (first) {
      const panel = this.panel ?? this.create()
      const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
      const w = Math.min(width, area.width)
      panel.setBounds({
        x: area.x + Math.round((area.width - w) / 2),
        y: area.y + area.height - 161,
        width: w,
        height: 125,
      })
      try {
        if (!this.escape)
          this.escape = globalShortcut.register('Escape', () => {
            if (this.state) this.send(this.state.id, 'cancel')
          })
      } catch {
        this.escape = false
      }
    }
    this.paint()
  }
  toggle() {
    if (!this.state) return false
    if (this.state.recording) this.send(this.state.id, 'stop')
    return true
  }
  close() {
    this.update(null)
    this.panel?.destroy()
  }
}
