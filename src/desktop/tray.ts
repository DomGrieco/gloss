import { app, Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron'
import type { Settings } from '../core/schema'
import type { TrayPage } from '../core/recording'

const mac = process.platform === 'darwin'

// A small, pixel-aligned version of the Gloss waveform. Template pixels
// are tinted by the Mac menu bar. Other desktops get a high-contrast tile.
function mark(live: boolean) {
  const size = 36
  const pixels = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4
      const bar = [5, 10, 15, 8, 12, 5].some((height, j) => {
        const dx = x - (5 + j * 5)
        const dy = Math.max(0, Math.abs(y - 17.5) - height + 1)
        return dx * dx + dy * dy <= 2.55
      })
      if (bar) pixels.writeUInt32LE(mac ? 0xff000000 : 0xffffffff, i)
      else if (!mac && (x - 17.5) ** 2 + (y - 17.5) ** 2 < 320)
        pixels.writeUInt32LE(live ? 0xffb73850 : 0xff445adc, i)
    }
  }
  const image = nativeImage.createFromBitmap(pixels, { width: size, height: size, scaleFactor: mac ? 2 : 1 })
  if (mac) image.setTemplateImage(true)
  return image
}
export type TrayPhase = 'idle' | 'recording' | 'processing'
export class GlossTray {
  private tray = new Tray(mark(false))
  private phase?: TrayPhase
  private settings?: Settings
  private canCopy = false
  constructor(
    private record: (id?: string) => void,
    private show: (page: TrayPage) => void,
    private copy: () => void
  ) {
    if (process.platform === 'win32') this.tray.on('click', () => this.tray.popUpContextMenu())
  }
  update(settings: Settings, phase: TrayPhase, canCopy: boolean) {
    if (this.settings === settings && this.phase === phase && this.canCopy === canCopy) return
    this.canCopy = canCopy
    this.settings = settings
    this.phase = phase
    const profile = settings.profiles.find((p) => p.id === settings.active)!
    const recording = phase === 'recording'
    const idle = phase === 'idle'
    this.tray.setImage(mark(recording))
    this.tray.setToolTip(recording ? 'Gloss · Recording' : idle ? 'Gloss' : 'Gloss · Working')
    const separator = { type: 'separator' } as const
    const items: MenuItemConstructorOptions[] = [
      {
        label: recording ? 'Stop recording' : idle ? 'Start dictation' : 'Finishing dictation…',
        enabled: phase !== 'processing',
        click: () => this.record(),
      },
      {
        label: 'Dictate with',
        enabled: idle,
        submenu: settings.profiles.map((p) => ({
          label: p.name.replaceAll('&', '&&') + (p === profile ? '  ·  Default' : ''),
          click: () => this.record(p.id),
        })),
      },
      { label: 'Copy last dictation', enabled: idle && canCopy, click: this.copy },
      separator,
      { label: 'Open Gloss', click: () => this.show('studio') },
      { label: 'Dictations', click: () => this.show('dictations') },
      { label: 'Voice profiles', click: () => this.show('profiles') },
      { label: 'Providers', click: () => this.show('providers') },
      separator,
      { label: 'Quit Gloss', click: () => app.quit() },
    ]
    this.tray.setContextMenu(Menu.buildFromTemplate(items))
  }
  destroy() {
    this.tray.destroy()
  }
}
