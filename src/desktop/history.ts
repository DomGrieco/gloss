import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { sensitive } from '../core/context'
import {
  dictationSchema,
  dictationTotals,
  historyAction,
  HISTORY_PAGE_SIZE,
  summarize,
  type Dictation,
  type Recent,
  type HistoryAction,
} from '../core/history'
import type { Vault } from './providers/connections'

// Keep project recall and learning scoped independently of display pagination.
const sampleWindow = 25
const cacheSize = Math.max(sampleWindow, HISTORY_PAGE_SIZE)
const legacy = z.strictObject({ schema: z.literal('gloss.recents/1'), items: z.array(dictationSchema) })
const header = z.strictObject({
  schema: z.literal('gloss.recents/2'),
  total: z.number().int().nonnegative(),
  seconds: z.number().nonnegative(),
  words: z.number().int().nonnegative(),
})
const totals = (items: Dictation[]) => ({ total: items.length, ...dictationTotals(items) })
const insert = 'INSERT INTO takes(id, sealed) VALUES (?, ?)'
type Edit = Exclude<HistoryAction, { type: 'persist' | 'list' }>

// The database only sees random IDs, insertion order and ciphertext. Keep
// aggregate statistics sealed too, so a page read needn't unlock every take.
export class DictationHistory {
  private file: string
  // Only session-only histories and as-yet unmodified old files live here.
  private memory: Dictation[] | undefined = []
  private first: Dictation[] = []
  private counts = totals([])
  private persistent = false
  private latestId?: string
  get latest() {
    return this.latestId ? this.first.find((item) => item.id === this.latestId) : undefined
  }
  private readable = true
  private pending = Promise.resolve()
  constructor(
    private dir: string,
    private vault: Vault
  ) {
    this.file = join(dir, 'recent.bin')
  }

  private async decode(row: Record<string, unknown>) {
    if (typeof row.sealed !== 'string') throw Error('Invalid history row')
    const entry = dictationSchema.parse(JSON.parse(await this.vault.decrypt(row.sealed)))
    if (row.id !== entry.id) throw Error('History ID mismatch')
    return entry
  }
  private async page(db: DatabaseSync, offset: number, limit = HISTORY_PAGE_SIZE) {
    const rows = db
      .prepare('SELECT id, sealed FROM takes ORDER BY pos DESC LIMIT ? OFFSET ?')
      .all(limit, offset)
    return Promise.all(rows.map((row) => this.decode(row)))
  }
  private async sealCounts(counts: typeof this.counts) {
    return this.vault.encrypt(JSON.stringify({ schema: 'gloss.recents/2', ...counts }))
  }
  async open() {
    try {
      const handle = await open(this.file, 'r').catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
      if (!handle) return
      const prefix = Buffer.alloc(16)
      try {
        await handle.read(prefix, 0, prefix.length, 0)
        if (prefix.toString() !== 'SQLite format 3\0') {
          // Only the legacy format had an aggregate size limit.
          if ((await handle.stat()).size > 8 * 1024 * 1024) throw Error('Invalid legacy file')
          const plain = await this.vault.decrypt(await readFile(this.file, 'utf8'))
          this.memory = legacy.parse(JSON.parse(plain)).items
          this.first = this.memory.slice(0, cacheSize)
          this.counts = totals(this.memory)
        } else {
          // SQLite needs write access on the first read to recover an
          // interrupted transaction from its rollback journal.
          const db = new DatabaseSync(this.file)
          try {
            const blob = db.prepare('SELECT sealed FROM summary WHERE singleton=1').get()?.sealed
            if (typeof blob !== 'string') throw Error('Missing history metadata')
            const { total, seconds, words } = header.parse(JSON.parse(await this.vault.decrypt(blob)))
            if (db.prepare('SELECT COUNT(*) AS n FROM takes').get()?.n !== total)
              throw Error('Incomplete history')
            this.first = await this.page(db, 0, cacheSize)
            this.counts = { total, seconds, words }
            this.memory = undefined
          } finally {
            db.close()
          }
        }
      } finally {
        await handle.close()
      }
      this.persistent = true
      this.latestId = this.first[0]?.id
    } catch {
      this.readable = false
    }
  }

  // Create a complete, closed database beside the original. Failed opt-in
  // or migration leaves the original file and in-memory session untouched.
  private async save(items: Dictation[]) {
    await mkdir(this.dir, { recursive: true })
    const tmp = join(this.dir, randomUUID() + '.tmp')
    await (await open(tmp, 'wx', 0o600)).close()
    try {
      const db = new DatabaseSync(tmp)
      try {
        db.exec(`BEGIN IMMEDIATE;
          CREATE TABLE takes (pos INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, sealed TEXT NOT NULL);
          CREATE TABLE summary (singleton INTEGER PRIMARY KEY CHECK(singleton=1), sealed TEXT NOT NULL);`)
        const add = db.prepare(insert)
        for (let i = items.length - 1; i >= 0; i--) {
          const entry = items[i]
          add.run(entry.id, await this.vault.encrypt(JSON.stringify(entry)))
        }
        db.prepare('INSERT INTO summary VALUES (1, ?)').run(await this.sealCounts(totals(items)))
        db.exec('COMMIT')
      } finally {
        db.close()
      }
      await rename(tmp, this.file)
    } finally {
      await unlink(tmp).catch(() => {})
    }
  }

  private async edit(action: Edit) {
    const db = new DatabaseSync(this.file)
    try {
      db.exec('PRAGMA secure_delete=ON; BEGIN IMMEDIATE')
      let counts = { ...this.counts }
      if (action.type === 'clear') {
        db.exec('DELETE FROM takes')
        counts = totals([])
      } else {
        const id = action.type === 'add' ? action.entry.id : action.id
        const existing = db.prepare('SELECT id, sealed FROM takes WHERE id=?').get(id)
        if (existing) {
          const removed = dictationTotals([await this.decode(existing)])
          db.prepare('DELETE FROM takes WHERE id=?').run(id)
          counts.total--
          counts.words -= removed.words
          counts.seconds = counts.total ? Math.max(0, counts.seconds - removed.seconds) : 0
        }
        if (action.type === 'add') {
          const added = dictationTotals([action.entry])
          db.prepare(insert).run(id, await this.vault.encrypt(JSON.stringify(action.entry)))
          counts.total++
          counts.words += added.words
          counts.seconds += added.seconds
        }
      }
      db.prepare('UPDATE summary SET sealed=? WHERE singleton=1').run(await this.sealCounts(counts))
      // The common case adds a single row. Reuse the previously unlocked
      // window so each new recording doesn't trigger dozens of keychain calls.
      const first =
        action.type === 'clear'
          ? []
          : action.type === 'add'
            ? [action.entry, ...this.first.filter((e) => e.id !== action.entry.id)].slice(0, cacheSize)
            : await this.page(db, 0, cacheSize)
      db.exec('COMMIT')
      this.first = first
      this.counts = counts
    } finally {
      // Closing also rolls back any uncommitted mutation on a failed unlock.
      db.close()
    }
  }
  private async changePersistence(enabled: boolean) {
    if (!this.readable || this.persistent === enabled) return
    if (enabled) {
      await this.save(this.memory!)
      this.memory = undefined
    } else {
      const items = this.memory ?? []
      if (!this.memory) {
        const db = new DatabaseSync(this.file, { readOnly: true })
        try {
          for (let offset = 0; offset < this.counts.total; offset += HISTORY_PAGE_SIZE)
            items.push(...(await this.page(db, offset)))
        } finally {
          db.close()
        }
      }
      if (items.length !== this.counts.total) throw Error('Incomplete history')
      await unlink(this.file)
      this.memory = items
    }
    this.persistent = enabled
  }
  private async view(offset = 0, warning?: string): Promise<Recent> {
    let items = this.first.slice(0, HISTORY_PAGE_SIZE)
    if (offset) {
      if (this.memory) items = this.memory.slice(offset, offset + HISTORY_PAGE_SIZE)
      else {
        const db = new DatabaseSync(this.file, { readOnly: true })
        try {
          items = await this.page(db, offset)
        } finally {
          db.close()
        }
      }
    }
    return {
      items,
      offset,
      total: this.counts.total,
      stats: summarize(this.counts),
      persistent: this.persistent,
      warning: this.readable
        ? warning
        : 'Saved dictations couldn’t be unlocked. This session stays in memory. Your saved file is unchanged.',
    }
  }
  request(raw: unknown) {
    const op = this.pending.then(async () => {
      const action = historyAction.parse(raw)
      if (action.type === 'list') return this.view(action.offset)
      if (action.type === 'persist') {
        await this.changePersistence(action.enabled)
        return this.view()
      }
      if (action.type === 'add') {
        this.latestId = undefined
        if (sensitive(action.entry.transcript) || sensitive(action.entry.draft))
          return this.view(0, 'Skipped history because the dictation may contain private information.')
      }
      if (this.memory) {
        const items =
          action.type === 'clear'
            ? []
            : this.memory.filter((e) => e.id !== (action.type === 'add' ? action.entry.id : action.id))
        if (action.type === 'add') items.unshift(action.entry)
        if (this.persistent) await this.save(items)
        this.memory = this.persistent ? undefined : items
        this.first = items.slice(0, cacheSize)
        this.counts = totals(items)
      } else await this.edit(action)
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
  async recentExamples() {
    await this.pending
    return this.first.slice(0, sampleWindow)
  }
  waitForWrites() {
    return this.pending
  }
}
