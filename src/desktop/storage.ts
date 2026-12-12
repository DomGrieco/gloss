import { mkdir, readFile, rename, stat, writeFile, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import { defaults, validateSettings, type Settings } from '../core/schema'
import { starter } from '../core/library'

const MAX_BYTES = 8 * 1024 * 1024

export class Preferences {
  wikiRoot?: string
  current: Settings = defaults(starter)
  readable = true
  firstRun = false
  private file: string
  constructor(private folder: string) {
    this.file = join(folder, 'preferences.json')
  }
  async open() {
    try {
      if ((await stat(this.file)).size > MAX_BYTES) throw new Error('File too large')
      const { wikiRoot, ...raw } = JSON.parse(await readFile(this.file, 'utf8'))
      if (wikiRoot !== undefined && (typeof wikiRoot !== 'string' || !isAbsolute(wikiRoot)))
        throw new Error('Invalid wiki root')
      this.current = validateSettings(raw, starter)
      this.wikiRoot = wikiRoot
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.readable = false
      else this.firstRun = true
    }
    return { settings: this.current, readable: this.readable }
  }
  async save(raw: unknown, wikiRoot = this.wikiRoot) {
    if (!this.readable) return false
    const value = validateSettings(raw, starter)
    // The folder chosen in the native dialog and all filing switches
    // belong to one atomic write. The renderer never passes a path.
    const bytes = JSON.stringify({ ...value, wikiRoot })
    if (Buffer.byteLength(bytes) > MAX_BYTES) return false
    await mkdir(this.folder, { recursive: true })
    const staging = join(this.folder, randomUUID() + '.tmp')
    try {
      await writeFile(staging, bytes, { mode: 0o600, flag: 'wx', flush: true })
      await rename(staging, this.file)
      this.wikiRoot = wikiRoot
      this.current = value
      return true
    } finally {
      await unlink(staging).catch(() => {})
    }
  }
}
