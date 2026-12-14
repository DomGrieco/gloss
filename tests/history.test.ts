import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DictationHistory } from '../src/desktop/history'
import { dictationStats, originalInput, HISTORY_PAGE_SIZE } from '../src/core/history'

const makeEntry = (draft = 'A synthetic dictation.') => ({
  id: crypto.randomUUID(),
  profile: 'Notes',
  created: Date.now(),
  seconds: 3,
  draft,
  transcript: 'One two three four five six.',
})
const directory = () => mkdtemp(join(tmpdir(), 'gloss-history-'))
const vault = {
  encrypt: async (s: string) => Buffer.from(s).toString('base64'),
  decrypt: async (s: string) => Buffer.from(s, 'base64').toString(),
}
test('dictations stay in memory unless enabled, forget removes only the intended entry', async (t) => {
  const dir = await directory()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const h = new DictationHistory(dir, vault)
  await h.open()
  const entry = makeEntry()
  const state = await h.request({ type: 'add', entry })
  assert.deepEqual(dictationStats(state.items), { words: 6, wpm: 120 })
  assert.equal(state.persistent, false)
  assert.deepEqual(await readdir(dir), [])
  const bad = await h.request({ type: 'add', entry: makeEntry('My password is a sample.') })
  assert.equal(bad.items.length, 1)
  assert.equal(h.latest, undefined, 'a skipped take must never copy a previous entry')
  assert.match(bad.warning!, /private/)
  await h.request({ type: 'persist', enabled: true })
  assert.ok(!(await readFile(join(dir, 'recent.bin'), 'utf8')).includes(entry.draft))
  const copy = new DictationHistory(dir, vault)
  await copy.open()
  assert.deepEqual((await copy.request({ type: 'list' })).items, [entry])
  await copy.request({ type: 'add', entry: makeEntry('Another draft.') })
  const kept = await copy.request({ type: 'forget', id: entry.id })
  assert.equal(kept.items.length, 1)
  assert.equal(kept.items[0].draft, 'Another draft.')
  assert.equal(copy.latest?.draft, 'Another draft.')
  await copy.request({ type: 'forget', id: kept.items[0].id })
  assert.equal(copy.latest, undefined)
  await copy.request({ type: 'persist', enabled: false })
  assert.deepEqual(await readdir(dir), [])
  assert.deepEqual((await copy.request({ type: 'clear' })).items, [])
})
test('an unavailable secure store never falls back to saving plain text or overwriting locked history', async (t) => {
  const dir = await directory()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const fail = async () => {
    throw new Error('Secure store unavailable')
  }
  const h = new DictationHistory(dir, { encrypt: fail, decrypt: fail })
  await h.open()
  await h.request({ type: 'add', entry: makeEntry() })
  await assert.rejects(h.request({ type: 'persist', enabled: true }))
  assert.deepEqual(await readdir(dir), [])
  const file = join(dir, 'recent.bin')
  await writeFile(file, 'opaque')
  const next = new DictationHistory(dir, { encrypt: fail, decrypt: fail })
  await next.open()
  assert.match((await next.request({ type: 'list' })).warning!, /unlocked/)
  await next.request({ type: 'add', entry: makeEntry() })
  await next.request({ type: 'clear' })
  assert.equal(await readFile(file, 'utf8'), 'opaque')
})
test('history rejects invalid page offsets, audio and unexpected fields', async (t) => {
  const dir = await directory()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const h = new DictationHistory(dir, vault)
  await h.open()
  for (const offset of [-1, 1.5, '20']) await assert.rejects(h.request({ type: 'list', offset }))
  await assert.rejects(h.request({ type: 'add', entry: { ...makeEntry(), audio: [1, 2] } }))
  await assert.rejects(h.request({ type: 'clear', arbitrary: true }))
})

test('all pages survive the old count and byte limits, opt-in, restart, forget and clear', async (t) => {
  const dir = await directory()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const h = new DictationHistory(dir, vault)
  await h.open()
  // Over 6 MiB of drafts and over 8 MiB after the test vault's base64 encoding.
  const text = 'Synthetic draft text. '.repeat(7000)
  const entries = Array.from({ length: 43 }, (_, i) => makeEntry(text + i))
  await Promise.all(entries.map((entry) => h.request({ type: 'add', entry })))
  entries.reverse()
  const checkPages = async (history: DictationHistory, persistent: boolean) => {
    for (let offset = 0; offset < entries.length; offset += HISTORY_PAGE_SIZE) {
      const page = await history.request({ type: 'list', offset })
      assert.equal(page.offset, offset)
      assert.equal(page.persistent, persistent)
      assert.equal(page.total, entries.length)
      assert.deepEqual(page.stats, dictationStats(entries))
      assert.deepEqual(page.items, entries.slice(offset, offset + HISTORY_PAGE_SIZE))
    }
  }
  await checkPages(h, false)
  assert.deepEqual(await readdir(dir), [])
  await h.request({ type: 'persist', enabled: true })
  const extra = makeEntry('Additional synthetic draft.')
  await h.request({ type: 'add', entry: extra })
  entries.unshift(extra)
  await h.waitForWrites()
  for (const name of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!name.isFile()) continue
    const bytes = await readFile(join(name.parentPath, name.name))
    for (const raw of ['Synthetic draft text.', extra.draft, extra.transcript])
      assert.equal(bytes.includes(raw), false)
  }
  const copy = new DictationHistory(dir, vault)
  await copy.open()
  await checkPages(copy, true)
  assert.deepEqual(await copy.recentExamples(), entries.slice(0, 25))
  const [forgotten] = entries.splice(HISTORY_PAGE_SIZE + 1, 1)
  const kept = await copy.request({ type: 'forget', id: forgotten.id })
  assert.equal(kept.offset, 0)
  assert.equal(kept.total, entries.length)
  const afterForget = new DictationHistory(dir, vault)
  await afterForget.open()
  await checkPages(afterForget, true)
  await afterForget.request({ type: 'clear' })
  const afterClear = new DictationHistory(dir, vault)
  await afterClear.open()
  const empty = await afterClear.request({ type: 'list' })
  assert.equal(empty.persistent, true)
  assert.equal(empty.total, 0)
  assert.deepEqual(empty.items, [])
  assert.deepEqual(empty.stats, { words: 0, wpm: 0 })
})

test('opening after an interrupted write recovers the committed rows and never strands the file', async (t) => {
  const dir = await directory(),
    snapshot = await directory()
  t.after(() =>
    Promise.all([dir, snapshot].map((path) => rm(path, { recursive: true, force: true }))).then(() => {})
  )
  let interrupted = false
  const h = new DictationHistory(dir, {
    ...vault,
    async encrypt(value) {
      if (interrupted) {
        // Take a crash snapshot between deleting the rows and committing
        // the new summary. A large transaction forces dirty pages to disk.
        for (const name of ['recent.bin', 'recent.bin-journal'])
          await copyFile(join(dir, name), join(snapshot, name))
        throw Error('Interrupted')
      }
      return vault.encrypt(value)
    },
  })
  await h.open()
  const draft = 'An example of a synthetic take. '.repeat(6000)
  for (let i = 0; i < 30; i++) await h.request({ type: 'add', entry: makeEntry(draft + i) })
  await h.request({ type: 'persist', enabled: true })
  interrupted = true
  await assert.rejects(h.request({ type: 'clear' }), /Interrupted/)
  const restored = new DictationHistory(snapshot, vault)
  await restored.open()
  const result = await restored.request({ type: 'list', offset: 20 })
  assert.equal(result.warning, undefined)
  assert.equal(result.total, 30)
  assert.equal(result.items.at(-1)?.draft, draft + 0)
  assert.equal(result.persistent, true)
  await restored.request({ type: 'persist', enabled: false })
  assert.equal((await restored.request({ type: 'list', offset: 20 })).items.length, 10)
  assert.deepEqual(await readdir(snapshot), [])
})

test('a full legacy file retains its oldest takes after new dictations and restart', async (t) => {
  const dir = await directory()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const items = Array.from({ length: 25 }, (_, i) => makeEntry('Legacy draft ' + i))
  const legacy = JSON.stringify({ schema: 'gloss.recents/1', items })
  await writeFile(join(dir, 'recent.bin'), await vault.encrypt(legacy))
  const h = new DictationHistory(dir, vault)
  await h.open()
  assert.equal(h.latest?.id, items[0].id)
  const entry = makeEntry()
  const added = await h.request({ type: 'add', entry })
  assert.equal(added.persistent, true)
  assert.equal(added.total, items.length + 1)
  const copy = new DictationHistory(dir, vault)
  await copy.open()
  const first = await copy.request({ type: 'list' })
  const second = await copy.request({ type: 'list', offset: HISTORY_PAGE_SIZE })
  assert.deepEqual([...first.items, ...second.items], [entry, ...items])
})

test('invalid legacy entries leave the original file intact and the session in memory', async (t) => {
  const dir = await directory()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'recent.bin')
  const contents = await vault.encrypt(
    JSON.stringify({ schema: 'gloss.recents/1', items: [makeEntry(), {}] })
  )
  await writeFile(file, contents)
  const h = new DictationHistory(dir, vault)
  await h.open()
  const state = await h.request({ type: 'list' })
  assert.ok(state.warning)
  assert.equal(state.total, 0)
  await h.request({ type: 'add', entry: makeEntry() })
  assert.equal((await h.request({ type: 'persist', enabled: true })).persistent, false)
  await h.request({ type: 'clear' })
  assert.equal(await readFile(file, 'utf8'), contents)
})

test('a failed encryption leaves the last saved dictation intact', async (t) => {
  const dir = await directory()
  t.after(() => rm(dir, { recursive: true, force: true }))
  let locked = false
  const h = new DictationHistory(dir, {
    ...vault,
    encrypt: async (text) => {
      if (locked) throw new Error('Secure store unavailable')
      return vault.encrypt(text)
    },
  })
  await h.open()
  const entry = makeEntry()
  await h.request({ type: 'add', entry })
  await h.request({ type: 'persist', enabled: true })
  locked = true
  await assert.rejects(h.request({ type: 'add', entry: makeEntry('Unsaved synthetic draft.') }))
  assert.deepEqual((await h.request({ type: 'list' })).items, [entry])
  const copy = new DictationHistory(dir, vault)
  await copy.open()
  assert.deepEqual((await copy.request({ type: 'list' })).items, [entry])
})

test('saved originals retain only a known failure category alongside older unlabelled takes', async (t) => {
  const dir = await directory()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const history = new DictationHistory(dir, vault)
  const prior = makeEntry()
  const original = 'Review all the routes on the map. '.repeat(55).trim()
  const entry = { ...makeEntry(original), transcript: original, seconds: 165, issue: 'limit' }
  await history.request({ type: 'add', entry: prior })
  await history.request({ type: 'persist', enabled: true })
  await history.request({ type: 'add', entry })
  for (const data of [{ issue: 'server-supplied text' }, { problem: 'server-supplied text' }]) {
    await assert.rejects(history.request({ type: 'add', entry: { ...entry, ...data } }))
  }
  const after = new DictationHistory(dir, vault)
  await after.open()
  assert.deepEqual((await after.request({ type: 'list' })).items, [entry, prior])
  assert.equal(after.latest?.draft, original)
})

test('retry includes the typed prefix on a failed recording without counting it as speech', () => {
  const input = 'Limit the change to the dashboard. Adjust the panel.'
  const entry = { ...makeEntry(input), transcript: 'Adjust the panel.' }
  assert.equal(originalInput({ ...entry, issue: 'limit' }), input)
  assert.equal(originalInput(entry), entry.transcript)
  assert.deepEqual(dictationStats([entry]), { words: 3, wpm: 60 })
})
