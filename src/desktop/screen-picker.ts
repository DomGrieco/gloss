import {
  BrowserWindow,
  desktopCapturer,
  ipcMain,
  nativeImage,
  powerMonitor,
  screen,
  systemPreferences,
  type Display,
  type IpcMainEvent,
  type NativeImage,
} from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { SelectionError, type Crop, type ScreenTarget } from './screen-take'

const file = join(import.meta.dirname, '../ui/picker.html')
const pickerUrl = pathToFileURL(file).href
const mac = process.platform === 'darwin'
const wayland = process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland'
const permission = 'Allow Gloss in Privacy & Security → Screen & System Audio Recording.'
const unavailable = 'Screen unavailable. Check screen sharing access and try again.'
const rect = z.strictObject({
  x: z.int().min(0),
  y: z.int().min(0),
  width: z.int().min(4),
  height: z.int().min(4),
})

function fit(image: NativeImage, maximum: number) {
  const { width, height } = image.getSize()
  const scale = Math.min(1, maximum / Math.max(width, height))
  return scale === 1
    ? image
    : image.resize({
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
        quality: 'best',
      })
}

// Crop at the exact preview's 1x pixel coordinates before any downsampling.
// The picker cannot submit arbitrary image data, file paths or display IDs.
function crop(snapshot: Buffer, raw: unknown): Crop {
  const region = rect.parse(raw)
  const frame = nativeImage.createFromBuffer(snapshot, { scaleFactor: 1 })
  const { width, height } = frame.getSize()
  if (region.x + region.width > width || region.y + region.height > height) throw new Error()
  const selected = frame.crop(region)
  const size = selected.getSize()
  if (size.width !== region.width || size.height !== region.height) throw new Error()
  const image = fit(selected, 1536)
  let jpeg = image.toJPEG(88)
  if (jpeg.length > 1_500_000) jpeg = fit(image, 1024).toJPEG(80)
  if (!jpeg.length || jpeg.length > 1_500_000) throw new Error()
  return { jpeg, preview: fit(image, 640).toJPEG(80).toString('base64') }
}

function panelFor(display: Display) {
  const panel = new BrowserWindow({
    ...display.bounds,
    show: false,
    frame: false,
    focusable: false,
    resizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    enableLargerThanScreen: true,
    backgroundColor: '#171923',
    ...(mac ? { type: 'panel' as const, acceptFirstMouse: true, hiddenInMissionControl: true } : {}),
    webPreferences: {
      preload: join(import.meta.dirname, 'picker-preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      webSecurity: true,
      spellcheck: false,
      backgroundThrottling: false,
      partition: 'gloss-picker',
    },
  })
  panel.setAlwaysOnTop(true, 'screen-saver')
  if (mac)
    panel.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  panel.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  panel.webContents.on('will-navigate', (e) => e.preventDefault())
  panel.webContents.on('will-attach-webview', (e) => e.preventDefault())
  return panel
}

export async function pickScreen(target: ScreenTarget, signal: AbortSignal, escape: boolean) {
  if (signal.aborted) return
  return new Promise<Crop | undefined>((resolve, reject) => {
    const panels = new Map<BrowserWindow, Buffer>()
    let done = false
    const cancel = () => finish()
    const metricsChanged = (_event: unknown, _display: Display, changes: string[]) => {
      // The Dock or menu bar can change the work area as Studio hides. Our
      // still uses the full display bounds, so its pixel coordinates still match.
      if (changes.length !== 1 || changes[0] !== 'workArea') cancel()
    }
    const fail = () => finish(undefined, unavailable)
    const timeout = setTimeout(cancel, 60_000)
    function finish(result?: Crop, error?: string) {
      if (done) return
      done = true
      clearTimeout(timeout)
      signal.removeEventListener('abort', cancel)
      powerMonitor.off('suspend', cancel)
      powerMonitor.off('lock-screen', cancel)
      screen.off('display-removed', cancel)
      screen.off('display-added', cancel)
      screen.off('display-metrics-changed', metricsChanged)
      ipcMain.off('picker-choice', choose)
      for (const [panel, snapshot] of panels) {
        snapshot.fill(0)
        if (!panel.isDestroyed()) panel.destroy()
      }
      panels.clear()
      if (error) reject(new SelectionError(error))
      else resolve(result)
    }
    function choose(e: IpcMainEvent, raw: unknown) {
      const panel = BrowserWindow.fromWebContents(e.sender)
      const snapshot = panel && panels.get(panel)
      if (!panel || !snapshot || e.senderFrame !== e.sender.mainFrame || e.senderFrame?.url !== pickerUrl)
        return
      try {
        if (raw === 'ready') {
          if (wayland) panel.show()
          else panel.showInactive()
        } else if (raw === null) cancel()
        else if (panel.isVisible()) finish(crop(snapshot, raw))
      } catch {
        fail()
      }
    }
    signal.addEventListener('abort', cancel, { once: true })
    powerMonitor.on('suspend', cancel)
    powerMonitor.on('lock-screen', cancel)
    screen.on('display-removed', cancel)
    screen.on('display-added', cancel)
    screen.on('display-metrics-changed', metricsChanged)
    ipcMain.on('picker-choice', choose)
    // A system source picker or permission prompt may outlive the take.
    // Start the timeout and subscribe to cancellation before asking the OS.
    async function present() {
      // Let the compositor hide the pill before taking a single still. No stream.
      await new Promise((resolve) => setTimeout(resolve, 65))
      if (done) return
      const displays = screen.getAllDisplays()
      const physical = (side: 'width' | 'height') =>
        Math.min(6144, Math.ceil(Math.max(...displays.map((d) => d.bounds[side] * d.scaleFactor))))
      const sources = await desktopCapturer
        .getSources({
          types: ['screen'],
          thumbnailSize: { width: physical('width'), height: physical('height') },
          fetchWindowIcons: false,
        })
        .catch(() => [])
      if (done) return
      if (mac && systemPreferences.getMediaAccessStatus('screen') !== 'granted')
        return finish(undefined, permission)
      if (!sources.length) return fail()
      // On Wayland the system can present its own source picker. When there is
      // just one unlabelled source, show that still rather than guessing an ID.
      const views = wayland ? [screen.getPrimaryDisplay()] : displays
      for (const display of views) {
        const source =
          sources.find((s) => s.display_id === String(display.id)) ??
          (sources.length === 1 && views.length === 1 ? sources[0] : undefined)
        if (!source || source.thumbnail.isEmpty()) continue
        const png = source.thumbnail.toPNG({
          scaleFactor: Math.max(1, ...source.thumbnail.getScaleFactors()),
        })
        if (!png.length) continue
        const panel = panelFor(display)
        panels.set(panel, png)
        panel.once('closed', cancel)
        panel.webContents.once('render-process-gone', fail)
        void panel
          .loadFile(file)
          .then(() => {
            if (!done && panel.webContents.getURL() === pickerUrl)
              panel.webContents.send('picker-frame', png, target, escape)
          })
          .catch(fail)
      }
      if (!panels.size) fail()
    }
    void present().catch(fail)
  })
}
