import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { sensitive } from '../core/context'
import { dictationSchema, historyAction, RECENT_LIMIT, type Dictation, type Recent } from '../core/history'
import type { Vault } from './providers/connections'

const onDisk = z.strictObject({
  schema: z.literal('gloss.recents/1'),
  items: z.array(dictationSchema).max(RECENT_LIMIT),
})
const encode = (items: Dictation[]) => JSON.stringify({ schema: 'gloss.recents/1', items })
const maxPlain = 4 * 1024 * 1024
export class DictationHistory {
  private items: Dictation[] = []
  private file: string
  private persistent = false
  private latestId?: string
  get latest() {
    return this.latestId ? this.items.find((item) => item.id === this.latestId) : undefined
  }
  private readable = true
  private pending = Promise.resolve()
  constructor(
    private dir: string,
    private vault: Vault
  ) {
    this.file = join(dir, 'recent.bin')
  }
  async open() {
    try {
      if ((await stat(this.file)).size > 8 * 1024 * 1024) throw new Error()
      const plain = await this.vault.decrypt(await readFile(this.file, 'utf8'))
      if (Buffer.byteLength(plain) > maxPlain) throw new Error()
      this.items = onDisk.parse(JSON.parse(plain)).items
      this.persistent = true
      this.latestId = this.items[0]?.id
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.readable = false
    }
  }
  private async commit(items: Dictation[]) {
    await mkdir(this.dir, { recursive: true })
    const tmp = join(this.dir, randomUUID() + '.tmp')
    const sealed = await this.vault.encrypt(encode(items))
    try {
      await writeFile(tmp, sealed, { mode: 0o600, flag: 'wx', flush: true })
      await rename(tmp, this.file)
    } finally {
      await unlink(tmp).catch(() => {})
    }
  }
  private view(warning?: string): Recent {
    return {
      items: this.items,
      persistent: this.persistent,
      warning: this.readable
        ? warning
        : 'Saved dictations couldn’t be unlocked. This session stays in memory. Your saved file is unchanged.',
    }
  }
  request(raw: unknown) {
    const op = this.pending.then(async () => {
      const action = historyAction.parse(raw)
      let items = this.items
      if (action.type === 'list') return this.view()
      if (action.type === 'persist') {
        if (!this.readable || this.persistent === action.enabled) return this.view()
        if (action.enabled) await this.commit(items)
        else await unlink(this.file)
        this.persistent = action.enabled
        return this.view()
      }
      if (action.type === 'add') {
        this.latestId = undefined
        const e = action.entry
        if (sensitive(e.transcript) || sensitive(e.draft))
          return this.view('Skipped history because the dictation may contain private information.')
        items = [e, ...items.filter((x) => x.id !== e.id)].slice(0, RECENT_LIMIT)
        while (items.length && Buffer.byteLength(encode(items)) > maxPlain) items.pop()
      } else if (action.type === 'forget') items = items.filter((x) => x.id !== action.id)
      else items = []
      if (this.persistent) await this.commit(items)
      this.items = items
      if (action.type === 'add') this.latestId = action.entry.id
      else if (!this.latest) this.latestId = undefined
      return this.view()
    })
    this.pending = op.then(
      () => {},
      () => {}
    )
    return op
  }
  waitForWrites() {
    return this.pending
  }
}
