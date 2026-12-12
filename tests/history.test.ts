import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DictationHistory } from '../src/desktop/history'
import { dictationStats, originalInput, RECENT_LIMIT } from '../src/core/history'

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
test('history is bounded and rejects audio or unexpected fields', async (t) => {
  const dir = await directory()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const h = new DictationHistory(dir, vault)
  await h.open()
  await Promise.all(
    Array.from({ length: RECENT_LIMIT + 2 }, (_, i) =>
      h.request({ type: 'add', entry: makeEntry('Item ' + i) })
    )
  )
  const entries = await h.request({ type: 'list' })
  assert.equal(entries.items.length, RECENT_LIMIT)
  assert.equal(entries.items.at(-1)?.draft, 'Item 2')
  await assert.rejects(h.request({ type: 'add', entry: { ...makeEntry(), audio: [1, 2] } }))
  await assert.rejects(h.request({ type: 'clear', arbitrary: true }))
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
